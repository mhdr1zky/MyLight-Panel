package com.mylightpanel.app.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import com.mylightpanel.app.R
import com.mylightpanel.app.data.ProfileRepository
import com.mylightpanel.app.data.ServerProfile
import com.mylightpanel.app.databinding.ActivityMainBinding
import com.mylightpanel.app.databinding.DialogServerProfileBinding
import com.mylightpanel.app.ssh.SshManager
import com.mylightpanel.app.tailscale.TailscaleBridge
import com.mylightpanel.app.tailscale.TunnelService
import com.mylightpanel.app.tailscale.TunnelSnapshot
import com.mylightpanel.app.updater.AppUpdater
import com.mylightpanel.app.updater.UpdateInfo
import kotlinx.coroutines.launch
import java.util.UUID

class MainActivity : AppCompatActivity() {
    private lateinit var b: ActivityMainBinding
    private lateinit var repo: ProfileRepository
    private lateinit var adapter: ServerProfileAdapter

    private var testingProfileId: String = ""
    private var pendingAction: PendingAction? = null
    private var lastAutoOpenedAuthUrl: String = ""

    private enum class PendingMode { OPEN, TEST }
    private data class PendingAction(val profile: ServerProfile, val mode: PendingMode)

    private val notifPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* optional */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivityMainBinding.inflate(layoutInflater)
        setContentView(b.root)
        b.root.applySystemBarInsets()

        repo = ProfileRepository(this)
        requestNotificationPermissionIfNeeded()

        adapter = ServerProfileAdapter(
            onOpen = { handleOpen(it) },
            onTest = { handleTest(it) },
            onEdit = { showProfileDialog(it) },
            onDelete = { confirmDelete(it) }
        )

        b.rvProfiles.layoutManager = LinearLayoutManager(this)
        b.rvProfiles.adapter = adapter

        b.fabAddServer.setOnClickListener { showProfileDialog(null) }
        b.btnSettings.setOnClickListener {
            startActivity(Intent(this, SettingsActivity::class.java))
        }
        b.btnConnectTailscale.setOnClickListener {
            if (!ensureBridgeAvailable()) return@setOnClickListener
            lastAutoOpenedAuthUrl = ""
            TunnelService.startNode(this)
        }
        b.btnDisconnect.setOnClickListener {
            pendingAction = null
            lastAutoOpenedAuthUrl = ""
            TunnelService.stop(this)
        }
        b.btnAuthLogin.setOnClickListener {
            val url = TunnelService.state.value.authUrl
            if (url.isNotEmpty()) {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            }
        }
        b.btnOpenActive.setOnClickListener {
            showPeerPickerDialog()
        }

        b.tvBridgeBadge.text = if (TailscaleBridge.isAvailable()) "tsnet aktif" else "Direct SSH"

        checkAutoUpdateOnce()

        lifecycleScope.launch {
            TunnelService.state.collect { snap ->
                renderStatus(snap)
                if (snap.authUrl.isNotEmpty() && snap.authUrl != lastAutoOpenedAuthUrl) {
                    lastAutoOpenedAuthUrl = snap.authUrl
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(snap.authUrl)))
                    } catch (_: Exception) { /* user can still tap Login Tailscale */ }
                }
                val pending = pendingAction
                if (snap.state == "connected" && pending != null) {
                    pendingAction = null
                    val endpoint = TunnelService.forwardTcp(pending.profile.host, pending.profile.port)
                    if (endpoint != null) {
                        when (pending.mode) {
                            PendingMode.OPEN -> launchDetail(pending.profile, endpoint.first, endpoint.second)
                            PendingMode.TEST -> runTestOnProfile(pending.profile, endpoint.first, endpoint.second)
                        }
                    } else {
                        Toast.makeText(
                            this@MainActivity,
                            "Gagal membuat tunnel ke ${pending.profile.host}:${pending.profile.port}",
                            Toast.LENGTH_LONG
                        ).show()
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        refreshList()
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.POST_NOTIFICATIONS
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun refreshList() {
        val list = repo.getAll()
        adapter.submit(list, testingProfileId)
        b.tvEmpty.visibility = if (list.isEmpty()) View.VISIBLE else View.GONE
    }

    private fun renderStatus(snap: TunnelSnapshot) {
        val dotColor = when (snap.state) {
            "connected" -> R.color.green_400
            "starting", "connecting", "needs_login" -> R.color.amber_400
            "error" -> R.color.red_400
            else -> R.color.text_muted
        }
        b.viewStatusDot.backgroundTintList =
            ColorStateList.valueOf(ContextCompat.getColor(this, dotColor))

        b.tvStatusTitle.text = when (snap.state) {
            "connected" -> "Tailscale Internal: Terhubung"
            "starting" -> "Tailscale Internal: Menyalakan..."
            "connecting" -> "Tailscale Internal: Menghubungkan..."
            "needs_login" -> "Tailscale Internal: Perlu Login"
            "error" -> "Tailscale Internal: Gagal"
            else -> "Mode Offline SSH · Siap"
        }
        b.tvStatusDetail.text = when (snap.state) {
            "stopped" -> "Tekan Hubungkan Tailscale untuk langsung masuk ke jaringan 100.x.x.x tanpa aplikasi Tailscale terpisah."
            else -> snap.message
        }

        b.btnConnectTailscale.visibility =
            if (snap.state == "stopped" || snap.state == "error") View.VISIBLE else View.GONE
        b.btnAuthLogin.visibility = if (snap.authUrl.isNotEmpty()) View.VISIBLE else View.GONE
        b.btnOpenActive.visibility = if (snap.state == "connected") View.VISIBLE else View.GONE
        b.btnDisconnect.visibility = if (snap.state != "stopped") View.VISIBLE else View.GONE
    }

    private fun showPeerPickerDialog() {
        val peers = TunnelService.listPeers()
        if (peers.isEmpty()) {
            AlertDialog.Builder(this)
                .setTitle("Perangkat Tailscale")
                .setMessage("Belum ada peer lain yang terdeteksi di jaringan Tailscale Anda.")
                .setPositiveButton("OK", null)
                .show()
            return
        }
        val labels = peers.map { p ->
            val dot = if (p.online) "●" else "○"
            "$dot ${p.hostName} (${p.ipv4})${if (p.os.isNotEmpty()) " · ${p.os}" else ""}"
        }.toTypedArray()

        AlertDialog.Builder(this)
            .setTitle("Pilih Server dari Tailscale")
            .setItems(labels) { _, which ->
                val chosen = peers[which]
                showProfileDialog(
                    ServerProfile(
                        name = chosen.hostName,
                        host = chosen.ipv4,
                        port = 22,
                        username = "root",
                        useTailscale = true
                    )
                )
            }
            .setNegativeButton("Tutup", null)
            .show()
    }

    private fun shouldUseTailscale(profile: ServerProfile): Boolean =
        profile.useTailscale || profile.host.trim().startsWith("100.")

    private fun handleOpen(profile: ServerProfile) {
        if (!shouldUseTailscale(profile)) {
            launchDetail(profile, null, null)
            return
        }
        if (!ensureBridgeAvailable()) return

        if (TunnelService.isConnected()) {
            val endpoint = TunnelService.forwardTcp(profile.host, profile.port)
            if (endpoint != null) {
                launchDetail(profile, endpoint.first, endpoint.second)
                return
            }
        }
        pendingAction = PendingAction(profile, PendingMode.OPEN)
        TunnelService.start(this, profile)
    }

    private fun handleTest(profile: ServerProfile) {
        if (!shouldUseTailscale(profile)) {
            runTestOnProfile(profile, null, null)
            return
        }
        if (!ensureBridgeAvailable()) return

        if (TunnelService.isConnected()) {
            val endpoint = TunnelService.forwardTcp(profile.host, profile.port)
            if (endpoint != null) {
                runTestOnProfile(profile, endpoint.first, endpoint.second)
                return
            }
        }
        pendingAction = PendingAction(profile, PendingMode.TEST)
        TunnelService.start(this, profile)
    }

    private fun runTestOnProfile(profile: ServerProfile, overrideHost: String?, overridePort: Int?) {
        testingProfileId = profile.id
        refreshList()
        lifecycleScope.launch {
            val res = SshManager.testConnection(profile, overrideHost, overridePort)
            testingProfileId = ""
            if (res.ok) {
                repo.save(
                    profile.copy(
                        lastConnectedAt = System.currentTimeMillis(),
                        lastLatencyMs = res.latencyMs,
                        lastOsInfo = res.osName
                    )
                )
                refreshList()
                AlertDialog.Builder(this@MainActivity)
                    .setTitle("Koneksi SSH Berhasil ✓")
                    .setMessage(
                        buildString {
                            appendLine("Server  : ${res.hostname}")
                            appendLine("OS      : ${res.osName}")
                            appendLine("Kernel  : ${res.kernel}")
                            appendLine("Uptime  : ${res.uptime}")
                            appendLine("Latency : ${res.latencyMs} ms")
                        }
                    )
                    .setPositiveButton("Buka Panel") { _, _ ->
                        launchDetail(profile, overrideHost, overridePort)
                    }
                    .setNegativeButton("Tutup", null)
                    .show()
            } else {
                refreshList()
                val lastTsLog = if (shouldUseTailscale(profile)) {
                    val tail = TunnelService.logs.value.takeLast(3).joinToString("\n")
                    if (tail.isNotEmpty()) "\n\nLog Tailscale:\n$tail" else ""
                } else ""
                AlertDialog.Builder(this@MainActivity)
                    .setTitle("Koneksi SSH Gagal")
                    .setMessage(res.error + lastTsLog)
                    .setPositiveButton("OK", null)
                    .show()
            }
        }
    }

    private fun ensureBridgeAvailable(): Boolean {
        if (!TailscaleBridge.isAvailable()) {
            AlertDialog.Builder(this)
                .setTitle(R.string.bridge_missing_title)
                .setMessage(R.string.bridge_missing_msg)
                .setPositiveButton("Mengerti", null)
                .show()
            return false
        }
        return true
    }

    private fun launchDetail(profile: ServerProfile, overrideHost: String?, overridePort: Int?) {
        val intent = Intent(this, ServerDetailActivity::class.java).apply {
            putExtra(ServerDetailActivity.EXTRA_PROFILE_ID, profile.id)
            if (overrideHost != null && overridePort != null) {
                putExtra(ServerDetailActivity.EXTRA_OVERRIDE_HOST, overrideHost)
                putExtra(ServerDetailActivity.EXTRA_OVERRIDE_PORT, overridePort)
            }
        }
        startActivity(intent)
    }

    private fun confirmDelete(profile: ServerProfile) {
        AlertDialog.Builder(this)
            .setTitle("Hapus server?")
            .setMessage("Hapus profil \"${profile.name}\" (${profile.username}@${profile.host}:${profile.port})?")
            .setPositiveButton(R.string.delete_server) { _, _ ->
                if (TunnelService.state.value.activeProfileId == profile.id) {
                    TunnelService.stop(this)
                }
                repo.delete(profile.id)
                refreshList()
            }
            .setNegativeButton("Batal", null)
            .show()
    }

    private fun showProfileDialog(existing: ServerProfile?) {
        val d = DialogServerProfileBinding.inflate(LayoutInflater.from(this))
        if (existing != null) {
            d.etName.setText(existing.name)
            d.etHost.setText(existing.host)
            d.etPort.setText(existing.port.toString())
            d.etUsername.setText(existing.username)
            if (existing.authType == ServerProfile.AUTH_KEY) {
                d.rbKey.isChecked = true
            } else {
                d.rbPassword.isChecked = true
            }
            d.etPassword.setText(existing.password)
            d.etPrivateKey.setText(existing.privateKey)
            d.etPassphrase.setText(existing.passphrase)
            d.switchTailscale.isChecked = existing.useTailscale
            d.etAuthKey.setText(existing.authKey)
            d.etHostname.setText(existing.hostname)
            d.etControlUrl.setText(existing.controlUrl)
        } else {
            d.etPort.setText("22")
            d.etUsername.setText("root")
            d.etHostname.setText("mylight-android")
        }

        fun updateAuthVisibility() {
            val isKey = d.rbKey.isChecked
            d.layoutKey.visibility = if (isKey) View.VISIBLE else View.GONE
            d.layoutPassword.visibility = if (isKey) View.GONE else View.VISIBLE
        }
        fun updateTsVisibility() {
            d.layoutTailscaleOptions.visibility = if (d.switchTailscale.isChecked) View.VISIBLE else View.GONE
        }
        updateAuthVisibility()
        updateTsVisibility()
        d.rgAuthType.setOnCheckedChangeListener { _, _ -> updateAuthVisibility() }
        d.switchTailscale.setOnCheckedChangeListener { _, _ -> updateTsVisibility() }

        fun buildProfileFromForm(): ServerProfile? {
            val name = d.etName.text?.toString()?.trim().orEmpty()
            val host = d.etHost.text?.toString()?.trim().orEmpty()
            val port = d.etPort.text?.toString()?.trim()?.toIntOrNull() ?: 22
            val username = d.etUsername.text?.toString()?.trim().orEmpty().ifEmpty { "root" }
            if (host.isEmpty()) {
                Toast.makeText(this, "Host / IP SSH wajib diisi.", Toast.LENGTH_SHORT).show()
                return null
            }
            return ServerProfile(
                id = existing?.id ?: UUID.randomUUID().toString(),
                name = name.ifEmpty { host },
                host = host,
                port = if (port in 1..65535) port else 22,
                username = username,
                authType = if (d.rbKey.isChecked) ServerProfile.AUTH_KEY else ServerProfile.AUTH_PASSWORD,
                password = d.etPassword.text?.toString().orEmpty(),
                privateKey = d.etPrivateKey.text?.toString().orEmpty(),
                passphrase = d.etPassphrase.text?.toString().orEmpty(),
                useTailscale = d.switchTailscale.isChecked,
                authKey = d.etAuthKey.text?.toString()?.trim().orEmpty(),
                hostname = d.etHostname.text?.toString()?.trim().orEmpty().ifEmpty { "mylight-android" },
                controlUrl = d.etControlUrl.text?.toString()?.trim().orEmpty(),
                lastConnectedAt = existing?.lastConnectedAt ?: 0L,
                lastLatencyMs = existing?.lastLatencyMs ?: -1L,
                lastOsInfo = existing?.lastOsInfo.orEmpty()
            )
        }

        d.btnDialogTest.setOnClickListener {
            val draft = buildProfileFromForm() ?: return@setOnClickListener
            if (draft.useTailscale) {
                d.tvDialogTestResult.visibility = View.VISIBLE
                d.tvDialogTestResult.setTextColor(ContextCompat.getColor(this, R.color.amber_400))
                d.tvDialogTestResult.text = "Simpan dulu lalu tekan tombol Test di daftar server untuk menguji lewat Tailscale Internal."
                return@setOnClickListener
            }
            d.btnDialogTest.isEnabled = false
            d.pbDialogTest.visibility = View.VISIBLE
            d.tvDialogTestResult.visibility = View.GONE
            lifecycleScope.launch {
                val res = SshManager.testConnection(draft)
                d.btnDialogTest.isEnabled = true
                d.pbDialogTest.visibility = View.GONE
                d.tvDialogTestResult.visibility = View.VISIBLE
                if (res.ok) {
                    d.tvDialogTestResult.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.green_400))
                    d.tvDialogTestResult.text = "✓ ${res.summary}"
                } else {
                    d.tvDialogTestResult.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.red_400))
                    d.tvDialogTestResult.text = "✗ ${res.error}"
                }
            }
        }

        val dialog = AlertDialog.Builder(this)
            .setTitle(if (existing == null) R.string.add_server else R.string.edit_server)
            .setView(d.root)
            .setPositiveButton("Simpan", null)
            .setNegativeButton("Batal", null)
            .create()

        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val profile = buildProfileFromForm() ?: return@setOnClickListener
                repo.save(profile)
                refreshList()
                dialog.dismiss()
            }
        }
        dialog.show()
    }

    private fun checkAutoUpdateOnce() {
        if (hasAutoCheckedUpdate) return
        hasAutoCheckedUpdate = true
        lifecycleScope.launch {
            val res = AppUpdater.checkForUpdate()
            if (res.hasUpdate && res.latest != null && !isFinishing) {
                promptAutoUpdate(res.latest)
            }
        }
    }

    private fun promptAutoUpdate(info: UpdateInfo) {
        AlertDialog.Builder(this)
            .setTitle("Update MyLight Panel v${info.version}")
            .setMessage(info.notes.ifBlank { "Versi terbaru (android-v${info.version}) tersedia di GitHub Releases." })
            .setPositiveButton("Unduh & Pasang") { _, _ ->
                val pb = android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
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
                        val file = AppUpdater.downloadApk(this@MainActivity, info) { pb.progress = it }
                        dlg.dismiss()
                        if (!AppUpdater.launchInstaller(this@MainActivity, file)) {
                            Toast.makeText(
                                this@MainActivity,
                                "Aktifkan izin install aplikasi lalu coba lagi di menu Diagnostik.",
                                Toast.LENGTH_LONG
                            ).show()
                        }
                    } catch (e: Exception) {
                        dlg.dismiss()
                        Toast.makeText(this@MainActivity, "Gagal update: ${e.message}", Toast.LENGTH_LONG).show()
                    }
                }
            }
            .setNegativeButton("Nanti", null)
            .show()
    }

    companion object {
        private var hasAutoCheckedUpdate = false
    }
}
