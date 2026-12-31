package com.mylightpanel.app.ui

import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.mylightpanel.app.databinding.ActivitySettingsBinding
import com.mylightpanel.app.tailscale.TailscaleBridge
import com.mylightpanel.app.tailscale.TunnelService
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

class SettingsActivity : AppCompatActivity() {
    private lateinit var b: ActivitySettingsBinding

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivitySettingsBinding.inflate(layoutInflater)
        setContentView(b.root)

        b.btnBack.setOnClickListener { finish() }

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
            Toast.makeText(this, "Cache & cookie WebView dibersihkan.", Toast.LENGTH_SHORT).show()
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
}
