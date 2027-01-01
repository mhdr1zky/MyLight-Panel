package com.mylightpanel.app.updater

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.mylightpanel.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

data class UpdateInfo(
    val tagName: String,
    val version: String,
    val title: String,
    val notes: String,
    val apkUrl: String,
    val sha256Url: String?,
    val apkSizeBytes: Long,
    val publishedAt: String,
    val htmlUrl: String
)

data class UpdateCheckResult(
    val currentVersion: String,
    val hasUpdate: Boolean,
    val latest: UpdateInfo? = null,
    val error: String? = null
)

object AppUpdater {
    private const val REPO = "mhdr1zky/MyLight-Panel"
    private const val RELEASES_API =
        "https://api.github.com/repos/$REPO/releases?per_page=20"
    private const val RELEASES_ATOM =
        "https://github.com/$REPO/releases.atom"
    private const val TAG_PREFIX = "android-v"
    private const val APK_ASSET_NAME = "mylight-panel-android.apk"
    private const val SHA_ASSET_NAME = "mylight-panel-android.apk.sha256"

    /**
     * Checks GitHub Releases strictly filtered by `android-v*` tags.
     * Falls back automatically to the rate-limit-free `releases.atom` feed when
     * `api.github.com` returns HTTP 403/429 on shared mobile IPs.
     */
    suspend fun checkForUpdate(): UpdateCheckResult = withContext(Dispatchers.IO) {
        val current = BuildConfig.VERSION_NAME
        val apiResult = checkViaApi(current)
        if (apiResult.error == null) {
            return@withContext apiResult
        }
        // Fallback to Atom feed (no GitHub REST API rate limit)
        val atomResult = checkViaAtom(current)
        if (atomResult.error == null) {
            return@withContext atomResult
        }
        apiResult
    }

    private fun checkViaApi(current: String): UpdateCheckResult {
        return try {
            val conn = (URL(RELEASES_API).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 12_000
                setRequestProperty("Accept", "application/vnd.github+json")
                setRequestProperty("User-Agent", "MyLightPanelAndroid/$current")
            }
            val code = conn.responseCode
            if (code !in 200..299) {
                conn.disconnect()
                return UpdateCheckResult(current, false, null, "GitHub API HTTP $code")
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            conn.disconnect()

            val arr = JSONArray(body)
            var best: UpdateInfo? = null
            for (i in 0 until arr.length()) {
                val rel = arr.getJSONObject(i)
                if (rel.optBoolean("draft", false)) continue
                val tag = rel.optString("tag_name", "")
                if (!tag.startsWith(TAG_PREFIX)) continue

                val version = tag.removePrefix(TAG_PREFIX)
                val assets = rel.optJSONArray("assets") ?: continue
                var apkUrl = ""
                var apkSize = 0L
                var shaUrl: String? = null

                for (j in 0 until assets.length()) {
                    val a = assets.getJSONObject(j)
                    when (a.optString("name")) {
                        APK_ASSET_NAME -> {
                            apkUrl = a.optString("browser_download_url", "")
                            apkSize = a.optLong("size", 0L)
                        }
                        SHA_ASSET_NAME -> {
                            shaUrl = a.optString("browser_download_url", "")
                        }
                    }
                }
                if (apkUrl.isEmpty()) continue

                val candidate = UpdateInfo(
                    tagName = tag,
                    version = version,
                    title = rel.optString("name", tag),
                    notes = rel.optString("body", ""),
                    apkUrl = apkUrl,
                    sha256Url = shaUrl,
                    apkSizeBytes = apkSize,
                    publishedAt = rel.optString("published_at", ""),
                    htmlUrl = rel.optString("html_url", "")
                )
                if (best == null || compareVersions(candidate.version, best.version) > 0) {
                    best = candidate
                }
            }
            if (best == null) {
                UpdateCheckResult(current, false, null)
            } else {
                UpdateCheckResult(current, compareVersions(best.version, current) > 0, best)
            }
        } catch (e: Exception) {
            UpdateCheckResult(current, false, null, e.message ?: "Gagal cek update")
        }
    }

    private fun checkViaAtom(current: String): UpdateCheckResult {
        return try {
            val conn = (URL(RELEASES_ATOM).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 12_000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "MyLightPanelAndroid/$current")
            }
            val code = conn.responseCode
            if (code !in 200..299) {
                conn.disconnect()
                return UpdateCheckResult(current, false, null, "Atom HTTP $code")
            }
            val xml = conn.inputStream.bufferedReader().use { it.readText() }
            conn.disconnect()

            val tagRegex = Regex("""/releases/tag/(android-v[0-9]+\.[0-9]+\.[0-9]+[a-zA-Z0-9._-]*)""")
            val tags = tagRegex.findAll(xml)
                .map { it.groupValues[1] }
                .distinct()
                .toList()

            var bestTag: String? = null
            var bestVer = ""
            for (tag in tags) {
                val ver = tag.removePrefix(TAG_PREFIX)
                if (bestTag == null || compareVersions(ver, bestVer) > 0) {
                    bestTag = tag
                    bestVer = ver
                }
            }
            if (bestTag == null) {
                return UpdateCheckResult(current, false, null)
            }
            val info = UpdateInfo(
                tagName = bestTag,
                version = bestVer,
                title = "MyLight Panel Android v$bestVer",
                notes = "Rilis terbaru $bestTag tersedia di GitHub Releases.",
                apkUrl = "https://github.com/$REPO/releases/download/$bestTag/$APK_ASSET_NAME",
                sha256Url = "https://github.com/$REPO/releases/download/$bestTag/$SHA_ASSET_NAME",
                apkSizeBytes = 0L,
                publishedAt = "",
                htmlUrl = "https://github.com/$REPO/releases/tag/$bestTag"
            )
            UpdateCheckResult(current, compareVersions(bestVer, current) > 0, info)
        } catch (e: Exception) {
            UpdateCheckResult(current, false, null, e.message ?: "Gagal cek feed rilis")
        }
    }

    /**
     * Downloads the APK to cacheDir/updates/, verifies SHA-256 when provided,
     * and returns the local APK File.
     */
    suspend fun downloadApk(
        context: Context,
        info: UpdateInfo,
        onProgress: (percent: Int) -> Unit
    ): File = withContext(Dispatchers.IO) {
        val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
        updatesDir.listFiles()?.forEach { if (it.isFile) it.delete() }
        val targetFile = File(updatesDir, APK_ASSET_NAME)

        val expectedSha = info.sha256Url?.let { urlStr ->
            try {
                val c = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 8_000
                    readTimeout = 8_000
                    instanceFollowRedirects = true
                }
                val text = c.inputStream.bufferedReader().use { it.readText() }.trim()
                c.disconnect()
                text.split(Regex("\\s+")).firstOrNull()?.lowercase()?.takeIf { it.length == 64 }
            } catch (_: Exception) {
                null
            }
        }

        val conn = (URL(info.apkUrl).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 60_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "MyLightPanelAndroid/${BuildConfig.VERSION_NAME}")
        }
        val total = if (info.apkSizeBytes > 0) info.apkSizeBytes else conn.contentLengthLong
        var downloaded = 0L
        var lastPct = -1
        val digest = MessageDigest.getInstance("SHA-256")

        conn.inputStream.use { input ->
            targetFile.outputStream().use { output ->
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    output.write(buf, 0, n)
                    digest.update(buf, 0, n)
                    downloaded += n
                    if (total > 0) {
                        val pct = ((downloaded * 100) / total).toInt().coerceIn(0, 100)
                        if (pct != lastPct) {
                            lastPct = pct
                            withContext(Dispatchers.Main) { onProgress(pct) }
                        }
                    }
                }
            }
        }
        conn.disconnect()

        if (expectedSha != null) {
            val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
            if (!actualSha.equals(expectedSha, ignoreCase = true)) {
                targetFile.delete()
                throw IllegalStateException("Verifikasi SHA-256 gagal! File update mungkin rusak.")
            }
        }
        targetFile
    }

    /**
     * Opens Android's package installer for the downloaded APK.
     * Returns false if the user still needs to allow "Install unknown apps".
     */
    fun launchInstaller(context: Context, apkFile: File): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()
        ) {
            val permIntent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}")
            ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            context.startActivity(permIntent)
            return false
        }

        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        return true
    }

    fun compareVersions(a: String, b: String): Int {
        val pa = a.trim().removePrefix("v").split(".", "-").map { it.toIntOrNull() ?: 0 }
        val pb = b.trim().removePrefix("v").split(".", "-").map { it.toIntOrNull() ?: 0 }
        val len = maxOf(pa.size, pb.size)
        for (i in 0 until len) {
            val va = pa.getOrElse(i) { 0 }
            val vb = pb.getOrElse(i) { 0 }
            if (va != vb) return va.compareTo(vb)
        }
        return 0
    }
}
