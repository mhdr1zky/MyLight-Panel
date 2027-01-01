package com.mylightpanel.app.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray
import java.io.File

/**
 * Persists SSH server profiles safely across Android app updates.
 *
 * Uses EncryptedSharedPreferences (AES-256) when Android Keystore is healthy,
 * AND mirrors the profile list to an app-private fallback store (both standard
 * private SharedPreferences and `filesDir/profiles_store.json`) so a Keystore
 * quirk after an OS/APK update can NEVER make saved servers disappear.
 */
class ProfileRepository(context: Context) {
    private val appCtx = context.applicationContext
    private val encPrefs: SharedPreferences? = createEncryptedPrefs(appCtx)
    private val fallbackPrefs: SharedPreferences =
        appCtx.getSharedPreferences(PREFS_NAME_FALLBACK, Context.MODE_PRIVATE)
    private val backupFile: File = File(appCtx.filesDir, BACKUP_FILE_NAME)

    private fun createEncryptedPrefs(ctx: Context): SharedPreferences? {
        return try {
            val masterKey = MasterKey.Builder(ctx)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            EncryptedSharedPreferences.create(
                ctx,
                PREFS_NAME,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun parseProfiles(raw: String?): List<ServerProfile> {
        if (raw.isNullOrBlank() || raw == "[]") return emptyList()
        return try {
            val arr = JSONArray(raw)
            buildList(arr.length()) {
                for (i in 0 until arr.length()) {
                    add(ServerProfile.fromJson(arr.getJSONObject(i)))
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun getAll(): List<ServerProfile> {
        // 1) Primary: EncryptedSharedPreferences
        val fromEnc = try {
            parseProfiles(encPrefs?.getString(KEY_PROFILES, null))
        } catch (_: Exception) {
            emptyList()
        }
        if (fromEnc.isNotEmpty()) {
            // Keep mirror fresh for older installs upgrading to this build
            ensureMirror(fromEnc)
            return fromEnc
        }

        // 2) Secondary: App-private SharedPreferences
        val fromFallback = parseProfiles(fallbackPrefs.getString(KEY_PROFILES, null))
        if (fromFallback.isNotEmpty()) {
            persist(fromFallback)
            return fromFallback
        }

        // 3) Tertiary: App-private JSON file inside filesDir
        val fromFile = try {
            if (backupFile.exists()) parseProfiles(backupFile.readText(Charsets.UTF_8)) else emptyList()
        } catch (_: Exception) {
            emptyList()
        }
        if (fromFile.isNotEmpty()) {
            persist(fromFile)
            return fromFile
        }

        return emptyList()
    }

    fun save(profile: ServerProfile) {
        val list = getAll().toMutableList()
        val idx = list.indexOfFirst { it.id == profile.id }
        if (idx >= 0) {
            list[idx] = profile
        } else {
            list.add(0, profile)
        }
        persist(list)
    }

    fun delete(id: String) {
        persist(getAll().filterNot { it.id == id })
    }

    fun getById(id: String): ServerProfile? = getAll().firstOrNull { it.id == id }

    private fun ensureMirror(list: List<ServerProfile>) {
        if (!backupFile.exists() || fallbackPrefs.getString(KEY_PROFILES, null).isNullOrBlank()) {
            persist(list)
        }
    }

    private fun persist(list: List<ServerProfile>) {
        val arr = JSONArray()
        list.forEach { arr.put(it.toJson()) }
        val json = arr.toString()

        try {
            encPrefs?.edit()?.putString(KEY_PROFILES, json)?.commit()
        } catch (_: Exception) {
            // Continue writing fallback mirrors
        }
        try {
            fallbackPrefs.edit().putString(KEY_PROFILES, json).commit()
        } catch (_: Exception) {
            // Continue writing file mirror
        }
        try {
            val tmp = File(appCtx.filesDir, "$BACKUP_FILE_NAME.tmp")
            tmp.writeText(json, Charsets.UTF_8)
            tmp.renameTo(backupFile)
        } catch (_: Exception) {
            // Best effort
        }
    }

    companion object {
        private const val PREFS_NAME = "mylight_profiles_enc"
        private const val PREFS_NAME_FALLBACK = "mylight_profiles_store"
        private const val BACKUP_FILE_NAME = "profiles_store.json"
        private const val KEY_PROFILES = "profiles_json"
    }
}
