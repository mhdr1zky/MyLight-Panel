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
import com.mylightpanel.app.tailscale.TailscaleBridge
import com.mylightpanel.app.tailscale.TunnelService
import com.mylightpanel.app.tailscale.TunnelSnapshot
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {
    private lateinit var b: ActivityMainBinding
    private lateinit var repo: ProfileRepository
    private lateinit var adapter: ServerProfileAdapter

    private var pendingAutoOpenProfileId: String = ""
    private var lastAutoOpenedUrl: String = ""

    private val notifPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* optional */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivityMainBinding.inflate(layoutInflater)
        setContentView(b.root)

        repo = ProfileRepository(this)
        requestNotificationPermissionIfNeeded()

        adapter = ServerProfileAdapter(
            onConnect = { handleConnect(it) },
            onEdit = { showProfileDialog(it) },
            onDelete = { confirmDelete(it) }
        )

        b.rvProfiles.layoutManager = LinearLayoutManager(this)
        b.rvProfiles.adapter = adapter

        b.fabAddServer.setOnClickListener { showProfileDialog(null) }
        b.btnSettings.setOnClickListener {
            startActivity(Intent(this, SettingsActivity::class.java))
        }
        b.btnDisconnect.setOnClickListener {
            pendingAutoOpenProfileId = ""
            lastAutoOpenedUrl = ""
            TunnelService.stop(this)
        }
        b.btnAuthLogin.setOnClickListener {
            val url = TunnelService.state.value.authUrl
            if (url.isNotEmpty()) {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            }
        }
        b.btnOpenActive.setOnClickListener {
            val snap = TunnelService.state.value
            if (snap.localUrl.isNotEmpty()) {
                openPanelWebView(snap.activeProfileName, snap.localUrl, snap.tailscaleIp)
            }
        }

        val bridgeReady = TailscaleBridge.isAvailable()
        b.tvBridgeBadge.text = if (bridgeReady) "tsnet aktif" else "Direct only"

        lifecycleScope.launch {
            TunnelService.state.collect { snap ->
                renderStatus(snap)
                refreshList(snap)
                if (
                    snap.state == "connected" &&
                    snap.localUrl.isNotEmpty() &&
                    snap.activeProfileId == pendingAutoOpenProfileId &&
                    snap.localUrl != lastAutoOpenedUrl
                ) {
                    lastAutoOpenedUrl = snap.localUrl
                    pendingAutoOpenProfileId = ""
                    openPanelWebView(snap.activeProfileName, snap.localUrl, snap.tailscaleIp)
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        refreshList(TunnelService.state.value)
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

    private fun refreshList(snap: TunnelSnapshot) {
        val list = repo.getAll()
        adapter.submit(list, snap.activeProfileId, snap.state)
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
            else -> "Tailscale Internal: Terputus"
        }
        b.tvStatusDetail.text = snap.message

        val showActions = snap.state != "stopped"
        b.layoutStatusActions.visibility = if (showActions) View.VISIBLE else View.GONE
        b.btnAuthLogin.visibility = if (snap.authUrl.isNotEmpty()) View.VISIBLE else View.GONE
        b.btnOpenActive.visibility =
            if (snap.state == "connected" && snap.localUrl.isNotEmpty()) View.VISIBLE else View.GONE
    }

    private fun handleConnect(profile: ServerProfile) {
        if (!profile.useTailscale) {
            openPanelWebView(profile.name, profile.fullTargetUrl(), "Direct / LAN")
            return
        }

        if (!TailscaleBridge.isAvailable()) {
            AlertDialog.Builder(this)
                .setTitle(R.string.bridge_missing_title)
                .setMessage(R.string.bridge_missing_msg)
                .setPositiveButton("Mengerti", null)
                .show()
            return
        }

        val current = TunnelService.state.value
        if (current.state == "connected" && current.activeProfileId == profile.id && current.localUrl.isNotEmpty()) {
            openPanelWebView(profile.name, current.localUrl, current.tailscaleIp)
            return
        }

        pendingAutoOpenProfileId = profile.id
        lastAutoOpenedUrl = ""
        repo.save(profile.copy(lastConnectedAt = System.currentTimeMillis()))
        TunnelService.start(this, profile)
    }

    private fun openPanelWebView(name: String, url: String, subtitle: String) {
        val intent = Intent(this, PanelActivity::class.java).apply {
            putExtra(PanelActivity.EXTRA_TITLE, name)
            putExtra(PanelActivity.EXTRA_URL, url)
            putExtra(PanelActivity.EXTRA_SUBTITLE, subtitle)
        }
        startActivity(intent)
    }

    private fun confirmDelete(profile: ServerProfile) {
        AlertDialog.Builder(this)
            .setTitle("Hapus server?")
            .setMessage("Hapus profil \"${profile.name}\" dari daftar?")
            .setPositiveButton(R.string.delete_server) { _, _ ->
                if (TunnelService.state.value.activeProfileId == profile.id) {
                    TunnelService.stop(this)
                }
                repo.delete(profile.id)
                refreshList(TunnelService.state.value)
            }
            .setNegativeButton("Batal", null)
            .show()
    }

    private fun showProfileDialog(existing: ServerProfile?) {
        val d = DialogServerProfileBinding.inflate(LayoutInflater.from(this))
        if (existing != null) {
            d.etName.setText(existing.name)
            d.etUrl.setText(existing.url)
            d.etGateCode.setText(existing.gateCode)
            d.switchTailscale.isChecked = existing.useTailscale
            d.etAuthKey.setText(existing.authKey)
            d.etHostname.setText(existing.hostname)
            d.etControlUrl.setText(existing.controlUrl)
        } else {
            d.etHostname.setText("mylight-android")
            d.switchTailscale.isChecked = true
        }

        fun updateTsVisibility() {
            d.layoutTailscaleOptions.visibility =
                if (d.switchTailscale.isChecked) View.VISIBLE else View.GONE
        }
        updateTsVisibility()
        d.switchTailscale.setOnCheckedChangeListener { _, _ -> updateTsVisibility() }

        val dialog = AlertDialog.Builder(this)
            .setTitle(if (existing == null) R.string.add_server else R.string.edit_server)
            .setView(d.root)
            .setPositiveButton("Simpan", null)
            .setNegativeButton("Batal", null)
            .create()

        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val name = d.etName.text?.toString()?.trim().orEmpty()
                val url = d.etUrl.text?.toString()?.trim().orEmpty()
                if (name.isEmpty() || url.isEmpty()) {
                    Toast.makeText(this, "Nama dan URL server wajib diisi.", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                val profile = ServerProfile(
                    id = existing?.id ?: java.util.UUID.randomUUID().toString(),
                    name = name,
                    url = url,
                    gateCode = d.etGateCode.text?.toString()?.trim().orEmpty(),
                    useTailscale = d.switchTailscale.isChecked,
                    authKey = d.etAuthKey.text?.toString()?.trim().orEmpty(),
                    hostname = d.etHostname.text?.toString()?.trim().orEmpty()
                        .ifEmpty { "mylight-android" },
                    controlUrl = d.etControlUrl.text?.toString()?.trim().orEmpty(),
                    lastConnectedAt = existing?.lastConnectedAt ?: 0L
                )
                repo.save(profile)
                refreshList(TunnelService.state.value)
                dialog.dismiss()
            }
        }
        dialog.show()
    }
}
