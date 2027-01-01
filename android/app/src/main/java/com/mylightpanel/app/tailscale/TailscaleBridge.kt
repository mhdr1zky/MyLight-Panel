package com.mylightpanel.app.tailscale

import java.lang.reflect.Proxy

/**
 * Wrapper around the gomobile-generated `com.mylightpanel.tsnetbridge` AAR.
 * Reports initialization/reflection errors cleanly instead of silently ignoring them.
 */
class TailscaleBridge {
    interface Listener {
        fun onStatus(state: String, message: String)
        fun onAuthUrl(authUrl: String)
        fun onReady(localUrl: String, tailscaleIp: String)
        fun onLog(line: String)
    }

    private var clientInstance: Any? = null
    var lastInitError: String = ""
        private set

    init {
        if (isAvailable()) {
            try {
                registerInterfaceProvider()
                val cls = Class.forName(BRIDGE_CLASS)
                val newClient = cls.getMethod("newClient")
                clientInstance = newClient.invoke(null)
            } catch (e: Throwable) {
                lastInitError = e.cause?.message ?: e.message ?: e.javaClass.simpleName
                clientInstance = null
            }
        } else {
            lastInitError = "Kelas $BRIDGE_CLASS tidak ditemukan di APK."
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
                if (method.name.equals("getInterfacesJSON", ignoreCase = true)) {
                    AndroidNetworkInterfaces.getInterfacesJson()
                } else {
                    null
                }
            }
            val setter = bridgeCls.getMethod("setInterfaceProvider", providerCls)
            setter.invoke(null, proxy)
        } catch (e: Throwable) {
            lastInitError = "InterfaceProvider warning: ${e.message}"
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
                when (method.name.lowercase()) {
                    "onstatus" -> listener.onStatus(
                        args?.getOrNull(0) as? String ?: "",
                        args?.getOrNull(1) as? String ?: ""
                    )
                    "onauthurl" -> listener.onAuthUrl(args?.getOrNull(0) as? String ?: "")
                    "onready" -> listener.onReady(
                        args?.getOrNull(0) as? String ?: "",
                        args?.getOrNull(1) as? String ?: ""
                    )
                    "onlog" -> listener.onLog(args?.getOrNull(0) as? String ?: "")
                }
                null
            }
            client.javaClass.getMethod("setListener", listenerCls).invoke(client, proxy)
        } catch (e: Throwable) {
            listener.onLog("setListener error: ${e.cause?.message ?: e.message}")
        }
    }

    fun startNode(
        authKey: String,
        hostname: String,
        controlUrl: String,
        stateDir: String
    ) {
        val client = clientInstance
            ?: throw IllegalStateException(lastInitError.ifEmpty { "Modul tsnet belum siap." })
        val m = client.javaClass.getMethod(
            "startNode",
            String::class.java,
            String::class.java,
            String::class.java,
            String::class.java
        )
        m.invoke(client, authKey, hostname, controlUrl, stateDir)
    }

    fun forwardTcp(targetHostPort: String): String {
        val client = clientInstance
            ?: throw IllegalStateException(lastInitError.ifEmpty { "Modul tsnet belum siap." })
        val m = client.javaClass.getMethod("forwardTCP", String::class.java)
        return (m.invoke(client, targetHostPort) as? String).orEmpty()
    }

    fun getPeersJson(): String {
        val client = clientInstance ?: return "[]"
        return try {
            val m = client.javaClass.getMethod("getPeersJSON")
            (m.invoke(client) as? String).orEmpty().ifEmpty { "[]" }
        } catch (_: Throwable) {
            "[]"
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
            ?: throw IllegalStateException(lastInitError.ifEmpty { "Modul tsnet belum siap." })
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
        } catch (_: Throwable) {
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
