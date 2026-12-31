package com.mylightpanel.app.tailscale

import org.json.JSONArray
import org.json.JSONObject
import java.net.InetAddress
import java.net.NetworkInterface

/**
 * Enumerates Android network interfaces via Java APIs and serializes them as JSON
 * for Go's netmon.RegisterInterfaceGetter hook inside tsnetbridge.
 * Avoids SELinux `netlinkrib: permission denied` crashes on Android 11+ (SDK 30+).
 */
object AndroidNetworkInterfaces {
    fun getInterfacesJson(): String {
        val result = JSONArray()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return "[]"
            while (interfaces.hasMoreElements()) {
                val nif = interfaces.nextElement()
                val addrsArr = JSONArray()
                for (ia in nif.interfaceAddresses) {
                    val addr: InetAddress = ia.address ?: continue
                    val host = addr.hostAddress?.substringBefore('%') ?: continue
                    val prefix = ia.networkPrefixLength.toInt()
                    if (prefix > 0) {
                        addrsArr.put("$host/$prefix")
                    } else {
                        addrsArr.put(host)
                    }
                }
                val obj = JSONObject().apply {
                    put("name", nif.name ?: "")
                    put("index", nif.index)
                    put("mtu", nif.mtu)
                    put("up", try { nif.isUp } catch (_: Exception) { false })
                    put("loopback", try { nif.isLoopback } catch (_: Exception) { false })
                    put("addrs", addrsArr)
                }
                result.put(obj)
            }
        } catch (_: Exception) {
            return "[]"
        }
        return result.toString()
    }
}
