package com.mylightpanel.app.tailscale

import java.lang.reflect.Proxy

/**
 * Reflection-safe wrapper around the gomobile-generated `com.mylightpanel.tsnetbridge` AAR.
 *
 * When `app/libs/tsnetbridge.aar` is bundled (e.g., via GitHub Actions or `build-tsnet.sh`),
 * this invokes the native Go tsnet node directly. If the AAR is absent during local UI-only
 * development, [isAvailable] returns false cleanly instead of failing compilation.
 */
class TailscaleBridge {
    interface Listener {
        fun onStatus(state: String, message: String)
        fun onAuthUrl(authUrl: String)
        fun onReady(localUrl: String, tailscaleIp: String)
        fun onLog(line: String)
    }

    private var clientInstance: Any? = null

    init {
        if (isAvailable()) {
            try {
                registerInterfaceProvider()
                val cls = Class.forName(BRIDGE_CLASS)
                val newClient = cls.getMethod("newClient")
                clientInstance = newClient.invoke(null)
            } catch (_: Exception) {
                clientInstance = null
            }
        }
    }

    private fun registerInterfaceProvider() {
        try {
            val bridgeCls = Class.forName(BRIDGE_CLASS)
            val providerCls = Class.forName(IFACE_PROVIDER_CLASS)
            val proxy = Proxy.newProxyInstance(
                providerCls.classLoader,
                arrayOf(providerCls)
            ) { _, method, _ ->
                if (method.name == "getInterfacesJSON") {
                    AndroidNetworkInterfaces.getInterfacesJson()
                } else {
                    null
                }
            }
            val setter = bridgeCls.getMethod("setInterfaceProvider", providerCls)
            setter.invoke(null, proxy)
        } catch (_: Exception) {
            // Optional hook
        }
    }

    fun setListener(listener: Listener) {
        val client = clientInstance ?: return
        try {
            val listenerCls = Class.forName(EVENT_LISTENER_CLASS)
            val proxy = Proxy.newProxyInstance(
                listenerCls.classLoader,
                arrayOf(listenerCls)
            ) { _, method, args ->
                when (method.name) {
                    "onStatus" -> listener.onStatus(
                        args?.getOrNull(0) as? String ?: "",
                        args?.getOrNull(1) as? String ?: ""
                    )
                    "onAuthURL" -> listener.onAuthUrl(args?.getOrNull(0) as? String ?: "")
                    "onReady" -> listener.onReady(
                        args?.getOrNull(0) as? String ?: "",
                        args?.getOrNull(1) as? String ?: ""
                    )
                    "onLog" -> listener.onLog(args?.getOrNull(0) as? String ?: "")
                }
                null
            }
            client.javaClass.getMethod("setListener", listenerCls).invoke(client, proxy)
        } catch (_: Exception) {
            // Ignore
        }
    }

    fun start(
        authKey: String,
        hostname: String,
        controlUrl: String,
        stateDir: String,
        targetUrl: String
    ) {
        val client = clientInstance
            ?: throw IllegalStateException("Modul Tailscale (tsnetbridge.aar) belum terbundel di APK ini.")
        val m = client.javaClass.getMethod(
            "start",
            String::class.java,
            String::class.java,
            String::class.java,
            String::class.java,
            String::class.java
        )
        m.invoke(client, authKey, hostname, controlUrl, stateDir, targetUrl)
    }

    fun stop() {
        val client = clientInstance ?: return
        try {
            client.javaClass.getMethod("stop").invoke(client)
        } catch (_: Exception) {
            // Ignore
        }
    }

    fun resetState(stateDir: String) {
        val client = clientInstance ?: return
        client.javaClass.getMethod("resetState", String::class.java).invoke(client, stateDir)
    }

    companion object {
        private const val BRIDGE_CLASS = "com.mylightpanel.tsnetbridge.Tsnetbridge"
        private const val EVENT_LISTENER_CLASS = "com.mylightpanel.tsnetbridge.EventListener"
        private const val IFACE_PROVIDER_CLASS = "com.mylightpanel.tsnetbridge.InterfaceProvider"

        fun isAvailable(): Boolean {
            return try {
                Class.forName(BRIDGE_CLASS)
                true
            } catch (_: Throwable) {
                false
            }
        }
    }
}
