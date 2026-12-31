package com.mylightpanel.app.data

import org.json.JSONObject
import java.util.UUID

data class ServerProfile(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val host: String,
    val port: Int = 22,
    val username: String = "root",
    val authType: String = AUTH_PASSWORD, // AUTH_PASSWORD | AUTH_KEY
    val password: String = "",
    val privateKey: String = "",
    val passphrase: String = "",
    val useTailscale: Boolean = false,
    val authKey: String = "",
    val hostname: String = "mylight-android",
    val controlUrl: String = "",
    val lastConnectedAt: Long = 0L,
    val lastLatencyMs: Long = -1L,
    val lastOsInfo: String = ""
) {
    fun sshTargetAddress(): String = "${host.trim()}:$port"

    fun tailscaleTcpTarget(): String = "tcp://${host.trim()}:$port"

    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("host", host)
        put("port", port)
        put("username", username)
        put("authType", authType)
        put("password", password)
        put("privateKey", privateKey)
        put("passphrase", passphrase)
        put("useTailscale", useTailscale)
        put("authKey", authKey)
        put("hostname", hostname)
        put("controlUrl", controlUrl)
        put("lastConnectedAt", lastConnectedAt)
        put("lastLatencyMs", lastLatencyMs)
        put("lastOsInfo", lastOsInfo)
    }

    companion object {
        const val AUTH_PASSWORD = "password"
        const val AUTH_KEY = "key"

        fun fromJson(obj: JSONObject): ServerProfile = ServerProfile(
            id = obj.optString("id", UUID.randomUUID().toString()),
            name = obj.optString("name", "Server"),
            host = obj.optString("host", obj.optString("url", "")
                .removePrefix("http://")
                .removePrefix("https://")
                .substringBefore("/")
                .substringBefore(":")),
            port = obj.optInt("port", 22).let { if (it in 1..65535) it else 22 },
            username = obj.optString("username", "root").ifBlank { "root" },
            authType = obj.optString("authType", AUTH_PASSWORD),
            password = obj.optString("password", ""),
            privateKey = obj.optString("privateKey", ""),
            passphrase = obj.optString("passphrase", ""),
            useTailscale = obj.optBoolean("useTailscale", false),
            authKey = obj.optString("authKey", ""),
            hostname = obj.optString("hostname", "mylight-android"),
            controlUrl = obj.optString("controlUrl", ""),
            lastConnectedAt = obj.optLong("lastConnectedAt", 0L),
            lastLatencyMs = obj.optLong("lastLatencyMs", -1L),
            lastOsInfo = obj.optString("lastOsInfo", "")
        )
    }
}
