package com.mylightpanel.app.ui

import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.widget.ProgressBar
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.mylightpanel.app.BuildConfig
import com.mylightpanel.app.databinding.ActivitySettingsBinding
import com.mylightpanel.app.tailscale.TailscaleBridge
import com.mylightpanel.app.tailscale.TunnelService
import com.mylightpanel.app.updater.AppUpdater
import com.mylightpanel.app.updater.UpdateInfo
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

class SettingsActivity : AppCompatActivity() {
    private lateinit var b: ActivitySettingsBinding

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivitySettingsBinding.inflate(layoutInflater)
        setContentView(b.root)
        b.root.applySystemBarInsets()

        b.btnBack.setOnClickListener { finish() }

        b.tvUpdateInfo.text = "Versi terpasang: v${BuildConfig.VERSION_NAME} (build ${BuildConfig.VERSION_CODE})\nSumber rilis: tag android-v* (terpisah dari web panel)"
        b.btnCheckUpdate.setOnClickListener { checkForUpdates(manual = true) }

        b.btnResetTailscale.setOnClickListener {
            AlertDialog.Builder(this)
                .setTitle("Reset Login Tailscale?")
                .setMessage("Identitas node Tailscale internal di HP ini akan dihapus. Anda perlu login ulang atau memasukkan Auth Key saat konek berikutnya.")
                .setPositiveButton("Reset") { _, _ ->
                    TunnelService.reset(this)
                    Toast.makeText(this, "Login Tailscale direset.", Toast.LENGTH_SHORT).show()
                }
                .setNegativeButton("Batal", null)
                .show()
        }

        b.btnClearCache.setOnClickListener {
            CookieManager.getInstance().removeAllCookies(null)
            CookieManager.getInstance().flush()
            WebStorage.getInstance().deleteAllData()
            Toast.makeText(this, "Cache & cookie dibersihkan.", Toast.LENGTH_SHORT).show()
        }

        lifecycleScope.launch {
            combine(TunnelService.state, TunnelService.logs) { snap, logs ->
                snap to logs
            }.collect { (snap, logs) ->
                val bridgeText = if (TailscaleBridge.isAvailable()) {
                    "TERBUNDEL (tsnetbridge.aar)"
                } else {
                    "BELUM TERBUNDEL"
                }
                b.tvNodeInfo.text = buildString {
                    appendLine("Modul tsnet : $bridgeText")
                    appendLine("Status      : ${snap.state}")
                    appendLine("Tailscale IP: ${snap.tailscaleIp.ifEmpty { "-" }}")
                    appendLine("Local Proxy : ${snap.localUrl.ifEmpty { "-" }}")
                    appendLine("Server Aktif: ${snap.activeProfileName.ifEmpty { "-" }}")
                }
                b.tvLogs.text = if (logs.isEmpty()) "Belum ada log." else logs.joinToString("\n")
            }
        }
    }

    private fun checkForUpdates(manual: Boolean) {
        b.btnCheckUpdate.isEnabled = false
        b.tvUpdateInfo.text = "Mengecek rilis terbaru (android-v*)..."
        lifecycleScope.launch {
            val res = AppUpdater.checkForUpdate()
            b.btnCheckUpdate.isEnabled = true
            when {
                res.error != null -> {
                    b.tvUpdateInfo.text = "Versi: v${res.currentVersion}\nGagal cek update: ${res.error}"
                    if (manual) Toast.makeText(this@SettingsActivity, res.error, Toast.LENGTH_SHORT).show()
                }
                res.hasUpdate && res.latest != null -> {
                    val latest = res.latest
                    b.tvUpdateInfo.text = "Update tersedia: v${latest.version} (terpasang v${res.currentVersion})"
                    promptInstallUpdate(latest)
                }
                else -> {
                    val latestVer = res.latest?.version ?: res.currentVersion
                    b.tvUpdateInfo.text = "Sudah versi terbaru: v${res.currentVersion} (rilis android-v$latestVer)"
                    if (manual) Toast.makeText(this@SettingsActivity, "Aplikasi sudah paling baru.", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun promptInstallUpdate(info: UpdateInfo) {
        AlertDialog.Builder(this)
            .setTitle("Update Tersedia: v${info.version}")
            .setMessage(info.notes.ifBlank { "Versi baru MyLight Panel Android siap diunduh dan dipasang." })
            .setPositiveButton("Unduh & Pasang") { _, _ -> startDownloadAndInstall(info) }
            .setNegativeButton("Nanti", null)
            .show()
    }

    private fun startDownloadAndInstall(info: UpdateInfo) {
        val pb = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = false
            max = 100
            setPadding(48, 32, 48, 16)
        }
        val dlg = AlertDialog.Builder(this)
            .setTitle("Mengunduh v${info.version}...")
            .setView(pb)
            .setCancelable(false)
            .create()
        dlg.show()

        lifecycleScope.launch {
            try {
                val apkFile = AppUpdater.downloadApk(this@SettingsActivity, info) { pct ->
                    pb.progress = pct
                }
                dlg.dismiss()
                val launched = AppUpdater.launchInstaller(this@SettingsActivity, apkFile)
                if (!launched) {
                    Toast.makeText(
                        this@SettingsActivity,
                        "Izinkan 'Install dari sumber tidak dikenal' lalu ulangi.",
                        Toast.LENGTH_LONG
                    ).show()
                }
            } catch (e: Exception) {
                dlg.dismiss()
                AlertDialog.Builder(this@SettingsActivity)
                    .setTitle("Gagal mengunduh update")
                    .setMessage(e.message ?: "Error tidak diketahui")
                    .setPositiveButton("OK", null)
                    .show()
            }
        }
    }
}
