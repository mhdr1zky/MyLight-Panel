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
import org.json.JSONArray
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class TailscalePeer(
    val hostName: String,
    val dnsName: String,
    val ipv4: String,
    val online: Boolean,
    val os: String
)

data class TunnelSnapshot(
    val state: String = "stopped", // stopped | starting | needs_login | connecting | connected | error
    val message: String = "Tailscale internal belum aktif.",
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
        activeBridge = bridge
        if (bridge.lastInitError.isNotEmpty()) {
            appendLog("[init] ${bridge.lastInitError}")
        }
        bridge.setListener(object : TailscaleBridge.Listener {
            override fun onStatus(state: String, message: String) {
                appendLog("[$state] $message")
                val cur = _state.value
                _state.value = cur.copy(state = state, message = message)
                updateNotification(message)
            }

            override fun onAuthUrl(authUrl: String) {
                appendLog("[auth] Login URL siap dibuka di browser")
                _state.value = _state.value.copy(
                    state = "needs_login",
                    authUrl = authUrl,
                    message = "Login Tailscale diperlukan. Tekan Login Tailscale."
                )
                updateNotification("Login Tailscale diperlukan")
            }

            override fun onReady(localUrl: String, tailscaleIp: String) {
                appendLog("[ready] Node Tailscale AKTIF · IP=$tailscaleIp")
                _state.value = _state.value.copy(
                    state = "connected",
                    localUrl = localUrl,
                    tailscaleIp = tailscaleIp,
                    authUrl = "",
                    message = if (tailscaleIp.isNotEmpty()) {
                        "Terhubung · IP $tailscaleIp"
                    } else {
                        "Terhubung ke Tailscale"
                    }
                )
                updateNotification("Tailscale aktif ($tailscaleIp)")
            }

            override fun onLog(line: String) {
                appendLog(line)
            }
        })
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START_NODE -> {
                val authKey = intent.getStringExtra(EXTRA_AUTH_KEY).orEmpty()
                val hostname = intent.getStringExtra(EXTRA_HOSTNAME).orEmpty().ifEmpty { "mylight-android" }
                val controlUrl = intent.getStringExtra(EXTRA_CONTROL_URL).orEmpty()
                val profileId = intent.getStringExtra(EXTRA_PROFILE_ID).orEmpty()
                val profileName = intent.getStringExtra(EXTRA_PROFILE_NAME).orEmpty()

                startForegroundSafe("Menghubungkan Tailscale...")

                if (!TailscaleBridge.isAvailable()) {
                    _state.value = TunnelSnapshot(
                        state = "error",
                        message = getString(R.string.bridge_missing_msg)
                    )
                    appendLog("[error] tsnetbridge.aar tidak ditemukan di APK.")
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                    return START_NOT_STICKY
                }

                _state.value = TunnelSnapshot(
                    state = "starting",
                    message = "Menyalakan node Tailscale internal...",
                    activeProfileId = profileId,
                    activeProfileName = profileName
                )
                appendLog("Memulai node Tailscale (hostname=$hostname)")

                val stateDir = File(filesDir, "tsnet-state").apply { mkdirs() }.absolutePath
                try {
                    bridge.startNode(authKey, hostname, controlUrl, stateDir)
                } catch (e: Throwable) {
                    val errMsg = e.cause?.message ?: e.message ?: "Gagal memulai Tailscale"
                    appendLog("[error] $errMsg")
                    _state.value = TunnelSnapshot(
                        state = "error",
                        message = errMsg
                    )
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
            }

            ACTION_STOP -> {
                bridge.stop()
                appendLog("Tailscale internal diputus.")
                _state.value = TunnelSnapshot()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }

            ACTION_RESET -> {
                val stateDir = File(filesDir, "tsnet-state").absolutePath
                try {
                    bridge.resetState(stateDir)
                    appendLog("Login/state Tailscale berhasil direset.")
                } catch (e: Throwable) {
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
        activeBridge = null
        bridge.stop()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun startForegroundSafe(contentText: String) {
        val notif = buildNotification(contentText)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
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
        private const val MAX_LOGS = 150

        const val ACTION_START_NODE = "com.mylightpanel.app.action.START_NODE"
        const val ACTION_STOP = "com.mylightpanel.app.action.STOP_TUNNEL"
        const val ACTION_RESET = "com.mylightpanel.app.action.RESET_TUNNEL"

        const val EXTRA_PROFILE_ID = "profile_id"
        const val EXTRA_PROFILE_NAME = "profile_name"
        const val EXTRA_AUTH_KEY = "auth_key"
        const val EXTRA_HOSTNAME = "hostname"
        const val EXTRA_CONTROL_URL = "control_url"

        @Volatile
        private var activeBridge: TailscaleBridge? = null

        private val _state = MutableStateFlow(TunnelSnapshot())
        val state: StateFlow<TunnelSnapshot> = _state.asStateFlow()

        private val _logs = MutableStateFlow<List<String>>(emptyList())
        val logs: StateFlow<List<String>> = _logs.asStateFlow()

        private val timeFmt = SimpleDateFormat("HH:mm:ss", Locale.US)

        fun appendLog(line: String) {
            val stamped = "${timeFmt.format(Date())}  $line"
            _logs.value = (_logs.value + stamped).takeLast(MAX_LOGS)
        }

        fun isConnected(): Boolean = _state.value.state == "connected" && activeBridge != null

        /**
         * Opens (or reuses) a local 127.0.0.1:<port> TCP forwarder to `host:port`
         * through the already-connected embedded Tailscale node.
         */
        fun forwardTcp(host: String, port: Int): Pair<String, Int>? {
            val b = activeBridge ?: return null
            if (_state.value.state != "connected") return null
            return try {
                val local = b.forwardTcp("$host:$port")
                val colon = local.lastIndexOf(':')
                if (colon <= 0) return null
                val h = local.substring(0, colon)
                val p = local.substring(colon + 1).toIntOrNull() ?: return null
                h to p
            } catch (e: Throwable) {
                appendLog("[forward error] ${e.cause?.message ?: e.message}")
                null
            }
        }

        fun listPeers(): List<TailscalePeer> {
            val b = activeBridge ?: return emptyList()
            if (_state.value.state != "connected") return emptyList()
            return try {
                val arr = JSONArray(b.getPeersJson())
                buildList {
                    for (i in 0 until arr.length()) {
                        val obj = arr.getJSONObject(i)
                        val ips = obj.optJSONArray("ips")
                        var ipv4 = ""
                        if (ips != null) {
                            for (j in 0 until ips.length()) {
                                val ip = ips.optString(j)
                                if (ip.contains(".")) {
                                    ipv4 = ip
                                    break
                                }
                            }
                        }
                        if (ipv4.isEmpty()) continue
                        add(
                            TailscalePeer(
                                hostName = obj.optString("hostName", ipv4),
                                dnsName = obj.optString("dnsName", ""),
                                ipv4 = ipv4,
                                online = obj.optBoolean("online", false),
                                os = obj.optString("os", "")
                            )
                        )
                    }
                }.sortedWith(compareByDescending<TailscalePeer> { it.online }.thenBy { it.hostName.lowercase() })
            } catch (_: Throwable) {
                emptyList()
            }
        }

        fun startNode(
            context: Context,
            authKey: String = "",
            hostname: String = "mylight-android",
            controlUrl: String = "",
            profileId: String = "",
            profileName: String = ""
        ) {
            val intent = Intent(context, TunnelService::class.java).apply {
                action = ACTION_START_NODE
                putExtra(EXTRA_AUTH_KEY, authKey)
                putExtra(EXTRA_HOSTNAME, hostname)
                putExtra(EXTRA_CONTROL_URL, controlUrl)
                putExtra(EXTRA_PROFILE_ID, profileId)
                putExtra(EXTRA_PROFILE_NAME, profileName)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun start(context: Context, profile: ServerProfile) {
            startNode(
                context = context,
                authKey = profile.authKey,
                hostname = profile.hostname,
                controlUrl = profile.controlUrl,
                profileId = profile.id,
                profileName = profile.name
            )
        }

        fun stop(context: Context) {
            context.startService(Intent(context, TunnelService::class.java).apply { action = ACTION_STOP })
        }

        fun reset(context: Context) {
            context.startService(Intent(context, TunnelService::class.java).apply { action = ACTION_RESET })
        }
    }
}
