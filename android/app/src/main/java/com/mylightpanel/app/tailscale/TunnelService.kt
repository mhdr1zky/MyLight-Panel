package com.mylightpanel.app.tailscale

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.mylightpanel.app.MyLightApp
import com.mylightpanel.app.R
import com.mylightpanel.app.data.ServerProfile
import com.mylightpanel.app.ui.MainActivity
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class TunnelSnapshot(
    val state: String = "stopped", // stopped | starting | needs_login | connecting | connected | error
    val message: String = "Tailscale internal terputus.",
    val localUrl: String = "",
    val tailscaleIp: String = "",
    val authUrl: String = "",
    val activeProfileId: String = "",
    val activeProfileName: String = ""
)

class TunnelService : Service() {
    private val bridge by lazy { TailscaleBridge() }

    override fun onCreate() {
        super.onCreate()
        bridge.setListener(object : TailscaleBridge.Listener {
            override fun onStatus(state: String, message: String) {
                appendLog("[$state] $message")
                val cur = _state.value
                _state.value = cur.copy(state = state, message = message)
                updateNotification(message)
            }

            override fun onAuthUrl(authUrl: String) {
                appendLog("[auth] Login URL diterima")
                _state.value = _state.value.copy(
                    state = "needs_login",
                    authUrl = authUrl,
                    message = "Login Tailscale diperlukan. Tekan Login Tailscale."
                )
                updateNotification("Login Tailscale diperlukan")
            }

            override fun onReady(localUrl: String, tailscaleIp: String) {
                appendLog("[ready] IP=$tailscaleIp -> $localUrl")
                _state.value = _state.value.copy(
                    state = "connected",
                    localUrl = localUrl,
                    tailscaleIp = tailscaleIp,
                    authUrl = "",
                    message = if (tailscaleIp.isNotEmpty()) {
                        "Terhubung via Tailscale ($tailscaleIp)"
                    } else {
                        "Terhubung via Tailscale"
                    }
                )
                updateNotification("Terhubung: ${_state.value.activeProfileName} ($tailscaleIp)")
            }

            override fun onLog(line: String) {
                appendLog(line)
            }
        })
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val profileId = intent.getStringExtra(EXTRA_PROFILE_ID).orEmpty()
                val profileName = intent.getStringExtra(EXTRA_PROFILE_NAME).orEmpty()
                val targetUrl = intent.getStringExtra(EXTRA_TARGET_URL).orEmpty()
                val authKey = intent.getStringExtra(EXTRA_AUTH_KEY).orEmpty()
                val hostname = intent.getStringExtra(EXTRA_HOSTNAME).orEmpty()
                val controlUrl = intent.getStringExtra(EXTRA_CONTROL_URL).orEmpty()

                startForegroundSafe("Menghubungkan ke $profileName...")

                if (!TailscaleBridge.isAvailable()) {
                    _state.value = TunnelSnapshot(
                        state = "error",
                        message = getString(R.string.bridge_missing_msg),
                        activeProfileId = profileId,
                        activeProfileName = profileName
                    )
                    appendLog("[error] tsnetbridge.aar tidak ditemukan di APK.")
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                    return START_NOT_STICKY
                }

                _state.value = TunnelSnapshot(
                    state = "starting",
                    message = "Menyalakan Tailscale internal...",
                    activeProfileId = profileId,
                    activeProfileName = profileName
                )
                appendLog("Memulai koneksi ke $profileName ($targetUrl)")

                val stateDir = File(filesDir, "tsnet-state").apply { mkdirs() }.absolutePath
                try {
                    bridge.start(authKey, hostname, controlUrl, stateDir, targetUrl)
                } catch (e: Exception) {
                    val errMsg = e.cause?.message ?: e.message ?: "Gagal memulai Tailscale"
                    appendLog("[error] $errMsg")
                    _state.value = TunnelSnapshot(
                        state = "error",
                        message = errMsg,
                        activeProfileId = profileId,
                        activeProfileName = profileName
                    )
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
            }

            ACTION_STOP -> {
                bridge.stop()
                appendLog("Tunnel dihentikan oleh pengguna.")
                _state.value = TunnelSnapshot()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }

            ACTION_RESET -> {
                val stateDir = File(filesDir, "tsnet-state").absolutePath
                try {
                    bridge.resetState(stateDir)
                    appendLog("Identitas/state Tailscale berhasil direset.")
                } catch (e: Exception) {
                    appendLog("[error] Gagal reset state: ${e.message}")
                }
                _state.value = TunnelSnapshot(message = "Login Tailscale direset.")
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        bridge.stop()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun startForegroundSafe(contentText: String) {
        val notif = buildNotification(contentText)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIF_ID,
                notif,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            )
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun updateNotification(contentText: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm?.notify(NOTIF_ID, buildNotification(contentText))
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, TunnelService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, MyLightApp.CHANNEL_TUNNEL)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentTitle("MyLight Panel · Tailscale")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openIntent)
            .addAction(0, "Putuskan", stopIntent)
            .build()
    }

    companion object {
        private const val NOTIF_ID = 4100
        private const val MAX_LOGS = 120

        const val ACTION_START = "com.mylightpanel.app.action.START_TUNNEL"
        const val ACTION_STOP = "com.mylightpanel.app.action.STOP_TUNNEL"
        const val ACTION_RESET = "com.mylightpanel.app.action.RESET_TUNNEL"

        const val EXTRA_PROFILE_ID = "profile_id"
        const val EXTRA_PROFILE_NAME = "profile_name"
        const val EXTRA_TARGET_URL = "target_url"
        const val EXTRA_AUTH_KEY = "auth_key"
        const val EXTRA_HOSTNAME = "hostname"
        const val EXTRA_CONTROL_URL = "control_url"

        private val _state = MutableStateFlow(TunnelSnapshot())
        val state: StateFlow<TunnelSnapshot> = _state.asStateFlow()

        private val _logs = MutableStateFlow<List<String>>(emptyList())
        val logs: StateFlow<List<String>> = _logs.asStateFlow()

        private val timeFmt = SimpleDateFormat("HH:mm:ss", Locale.US)

        fun appendLog(line: String) {
            val stamped = "${timeFmt.format(Date())}  $line"
            val next = (_logs.value + stamped).takeLast(MAX_LOGS)
            _logs.value = next
        }

        fun start(context: Context, profile: ServerProfile) {
            val intent = Intent(context, TunnelService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_PROFILE_ID, profile.id)
                putExtra(EXTRA_PROFILE_NAME, profile.name)
                putExtra(EXTRA_TARGET_URL, profile.tailscaleTcpTarget())
                putExtra(EXTRA_AUTH_KEY, profile.authKey)
                putExtra(EXTRA_HOSTNAME, profile.hostname)
                putExtra(EXTRA_CONTROL_URL, profile.controlUrl)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.startService(Intent(context, TunnelService::class.java).apply {
                action = ACTION_STOP
            })
        }

        fun reset(context: Context) {
            context.startService(Intent(context, TunnelService::class.java).apply {
                action = ACTION_RESET
            })
        }
    }
}
