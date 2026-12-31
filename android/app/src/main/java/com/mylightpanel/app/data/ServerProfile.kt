package com.mylightpanel.app.data

import org.json.JSONObject
import java.util.UUID

data class ServerProfile(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val url: String,
    val gateCode: String = "",
    val useTailscale: Boolean = true,
    val authKey: String = "",
    val hostname: String = "mylight-android",
    val controlUrl: String = "",
    val lastConnectedAt: Long = 0L
) {
    /**
     * Builds the full entry URL including optional gate code path.
     * Example: http://100.64.0.10:4100 + "Ab3xY9kLm2" -> http://100.64.0.10:4100/Ab3xY9kLm2
     */
    fun fullTargetUrl(): String {
        val raw = url.trim().let {
            if (it.startsWith("http://") || it.startsWith("https://")) it else "http://$it"
        }.trimEnd('/')
        val gate = gateCode.trim().trim('/')
        return if (gate.isEmpty()) raw else "$raw/$gate"
    }

    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("url", url)
        put("gateCode", gateCode)
        put("useTailscale", useTailscale)
        put("authKey", authKey)
        put("hostname", hostname)
        put("controlUrl", controlUrl)
        put("lastConnectedAt", lastConnectedAt)
    }

    companion object {
        fun fromJson(obj: JSONObject): ServerProfile = ServerProfile(
            id = obj.optString("id", UUID.randomUUID().toString()),
            name = obj.optString("name", "Server"),
            url = obj.optString("url", ""),
            gateCode = obj.optString("gateCode", ""),
            useTailscale = obj.optBoolean("useTailscale", true),
            authKey = obj.optString("authKey", ""),
            hostname = obj.optString("hostname", "mylight-android"),
            controlUrl = obj.optString("controlUrl", ""),
            lastConnectedAt = obj.optLong("lastConnectedAt", 0L)
        )
    }
}
