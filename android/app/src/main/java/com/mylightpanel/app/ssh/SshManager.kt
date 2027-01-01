package com.mylightpanel.app.ssh

import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.ChannelSftp
import com.jcraft.jsch.ChannelShell
import com.jcraft.jsch.JSch
import com.jcraft.jsch.Session
import com.mylightpanel.app.data.ServerProfile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.nio.charset.StandardCharsets
import java.util.Properties
import java.util.Vector

data class SshTestResult(
    val ok: Boolean,
    val latencyMs: Long = 0L,
    val hostname: String = "",
    val osName: String = "",
    val kernel: String = "",
    val uptime: String = "",
    val summary: String = "",
    val error: String = ""
)

data class ExecResult(
    val exitCode: Int,
    val stdout: String,
    val stderr: String
)

data class ServerMetrics(
    val hostname: String = "-",
    val osName: String = "-",
    val kernel: String = "-",
    val arch: String = "-",
    val uptime: String = "-",
    val loadAvg: String = "-",
    val cpuCores: Int = 1,
    val cpuUsagePercent: Int = 0,
    val ramUsedMb: Long = 0L,
    val ramTotalMb: Long = 0L,
    val swapUsedMb: Long = 0L,
    val swapTotalMb: Long = 0L,
    val diskUsed: String = "-",
    val diskTotal: String = "-",
    val diskPercent: Int = 0,
    val tempC: String = "-"
) {
    val ramPercent: Int
        get() = if (ramTotalMb > 0) ((ramUsedMb * 100) / ramTotalMb).toInt().coerceIn(0, 100) else 0
    val swapPercent: Int
        get() = if (swapTotalMb > 0) ((swapUsedMb * 100) / swapTotalMb).toInt().coerceIn(0, 100) else 0
}

data class ServiceEntry(
    val name: String,
    val activeState: String,
    val subState: String,
    val description: String
) {
    val isActive: Boolean get() = activeState == "active"
    val isFailed: Boolean get() = activeState == "failed"
}

data class SftpItem(
    val name: String,
    val fullPath: String,
    val isDir: Boolean,
    val sizeBytes: Long,
    val permissions: String
)

class ShellHandle(
    val session: Session,
    val channel: ChannelShell,
    val input: InputStream,
    val output: OutputStream
) {
    fun close() {
        try { channel.disconnect() } catch (_: Exception) {}
        try { session.disconnect() } catch (_: Exception) {}
    }
}

object SshManager {
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val TAILSCALE_CONNECT_TIMEOUT_MS = 35_000
    private const val CMD_TIMEOUT_MS = 20_000

    /**
     * Parses a local TCP endpoint string returned by tsnetbridge (`127.0.0.1:12345`).
     */
    fun parseEndpoint(endpoint: String): Pair<String, Int>? {
        val cleaned = endpoint.trim()
            .removePrefix("tcp://")
            .removePrefix("http://")
            .removePrefix("https://")
            .substringBefore("/")
        val colon = cleaned.lastIndexOf(':')
        if (colon <= 0) return null
        val h = cleaned.substring(0, colon)
        val p = cleaned.substring(colon + 1).toIntOrNull() ?: return null
        return h to p
    }

    private fun openSession(
        profile: ServerProfile,
        overrideHost: String? = null,
        overridePort: Int? = null
    ): Session {
        val targetHost = (overrideHost ?: profile.host).trim()
        val targetPort = overridePort ?: profile.port
        if (targetHost.isEmpty()) throw IllegalArgumentException("Host / IP server wajib diisi.")

        val jsch = JSch()
        if (profile.authType == ServerProfile.AUTH_KEY) {
            val keyBytes = profile.privateKey.trim().toByteArray(StandardCharsets.UTF_8)
            if (keyBytes.isEmpty()) {
                throw IllegalArgumentException("Private key SSH belum diisi.")
            }
            val passBytes = if (profile.passphrase.isNotEmpty()) {
                profile.passphrase.toByteArray(StandardCharsets.UTF_8)
            } else {
                null
            }
            jsch.addIdentity("mylight-${profile.id}", keyBytes, null, passBytes)
        }

        val session = jsch.getSession(profile.username.trim().ifEmpty { "root" }, targetHost, targetPort)
        if (profile.authType == ServerProfile.AUTH_PASSWORD) {
            session.setPassword(profile.password)
        }

        val config = Properties().apply {
            put("StrictHostKeyChecking", "no")
            put("PreferredAuthentications", "publickey,keyboard-interactive,password")
            put("ServerAliveInterval", "15")
            put("ServerAliveCountMax", "3")
        }
        val timeoutMs = if (overrideHost != null) TAILSCALE_CONNECT_TIMEOUT_MS else CONNECT_TIMEOUT_MS
        session.setConfig(config)
        session.timeout = timeoutMs
        session.connect(timeoutMs)
        return session
    }

    private fun execOnSession(session: Session, command: String): ExecResult {
        val channel = session.openChannel("exec") as ChannelExec
        channel.setCommand(command)
        val stdoutBuf = ByteArrayOutputStream()
        val stderrBuf = ByteArrayOutputStream()
        channel.setOutputStream(stdoutBuf)
        channel.setErrStream(stderrBuf)
        channel.connect(CMD_TIMEOUT_MS)

        val deadline = System.currentTimeMillis() + CMD_TIMEOUT_MS
        while (!channel.isClosed && System.currentTimeMillis() < deadline) {
            Thread.sleep(50)
        }
        val exitCode = if (channel.isClosed) channel.exitStatus else -1
        channel.disconnect()
        return ExecResult(
            exitCode = exitCode,
            stdout = stdoutBuf.toString("UTF-8").trim(),
            stderr = stderrBuf.toString("UTF-8").trim()
        )
    }

    suspend fun testConnection(
        profile: ServerProfile,
        overrideHost: String? = null,
        overridePort: Int? = null
    ): SshTestResult = withContext(Dispatchers.IO) {
        val start = System.currentTimeMillis()
        var session: Session? = null
        try {
            session = openSession(profile, overrideHost, overridePort)
            val latency = System.currentTimeMillis() - start
            val cmd = """
                echo "HOST=${'$'}(hostname 2>/dev/null)"
                echo "OS=${'$'}(. /etc/os-release 2>/dev/null && echo "${'$'}PRETTY_NAME" || uname -s)"
                echo "KERNEL=${'$'}(uname -r 2>/dev/null)"
                echo "UPTIME=${'$'}(uptime -p 2>/dev/null || uptime 2>/dev/null)"
            """.trimIndent()
            val res = execOnSession(session, cmd)
            val map = parseKeyValues(res.stdout)
            val host = map["HOST"].orEmpty().ifEmpty { profile.host }
            val os = map["OS"].orEmpty().ifEmpty { "Linux" }
            val kernel = map["KERNEL"].orEmpty()
            val uptime = map["UPTIME"].orEmpty()
            SshTestResult(
                ok = true,
                latencyMs = latency,
                hostname = host,
                osName = os,
                kernel = kernel,
                uptime = uptime,
                summary = "Terhubung ke $host ($os) · ${latency} ms"
            )
        } catch (e: Exception) {
            SshTestResult(
                ok = false,
                error = friendlyError(e)
            )
        } finally {
            try { session?.disconnect() } catch (_: Exception) {}
        }
    }

    suspend fun exec(
        profile: ServerProfile,
        command: String,
        overrideHost: String? = null,
        overridePort: Int? = null
    ): ExecResult = withContext(Dispatchers.IO) {
        var session: Session? = null
        try {
            session = openSession(profile, overrideHost, overridePort)
            execOnSession(session, command)
        } finally {
            try { session?.disconnect() } catch (_: Exception) {}
        }
    }

    suspend fun fetchMetrics(
        profile: ServerProfile,
        overrideHost: String? = null,
        overridePort: Int? = null
    ): ServerMetrics = withContext(Dispatchers.IO) {
        val script = """
            echo "HOST=${'$'}(hostname 2>/dev/null)"
            echo "OS=${'$'}(. /etc/os-release 2>/dev/null && echo "${'$'}PRETTY_NAME" || uname -s)"
            echo "KERNEL=${'$'}(uname -r 2>/dev/null)"
            echo "ARCH=${'$'}(uname -m 2>/dev/null)"
            echo "UPTIME=${'$'}(uptime -p 2>/dev/null | sed 's/^up //' || uptime 2>/dev/null)"
            echo "LOAD=${'$'}(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null)"
            echo "CORES=${'$'}(nproc 2>/dev/null || echo 1)"
            read u1 n1 s1 i1 w1 q1 sq1 st1 _ < /proc/stat
            sleep 0.4
            read u2 n2 s2 i2 w2 q2 sq2 st2 _ < /proc/stat
            t1=${'$'}((u1+n1+s1+i1+w1+q1+sq1+st1))
            t2=${'$'}((u2+n2+s2+i2+w2+q2+sq2+st2))
            dt=${'$'}((t2-t1))
            di=${'$'}(((i2+w2)-(i1+w1)))
            if [ "${'$'}dt" -gt 0 ]; then
              echo "CPU=${'$'}(( (100*(dt-di))/dt ))"
            else
              echo "CPU=0"
            fi
            free -m | awk '/^Mem:/ {print "RAM_USED=" ${'$'}3; print "RAM_TOTAL=" ${'$'}2} /^Swap:/ {print "SWAP_USED=" ${'$'}3; print "SWAP_TOTAL=" ${'$'}2}'
            df -h / | awk 'NR==2 {gsub(/%/,"",${'$'}5); print "DISK_USED=" ${'$'}3; print "DISK_TOTAL=" ${'$'}2; print "DISK_PCT=" ${'$'}5}'
            if [ -r /sys/class/thermal/thermal_zone0/temp ]; then
              t=${'$'}(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null)
              echo "TEMP=${'$'}((t/1000))°C"
            else
              echo "TEMP=-"
            fi
        """.trimIndent()
        val res = exec(profile, script, overrideHost, overridePort)
        val m = parseKeyValues(res.stdout)
        ServerMetrics(
            hostname = m["HOST"].orEmpty().ifEmpty { "-" },
            osName = m["OS"].orEmpty().ifEmpty { "Linux" },
            kernel = m["KERNEL"].orEmpty().ifEmpty { "-" },
            arch = m["ARCH"].orEmpty().ifEmpty { "-" },
            uptime = m["UPTIME"].orEmpty().ifEmpty { "-" },
            loadAvg = m["LOAD"].orEmpty().ifEmpty { "-" },
            cpuCores = m["CORES"]?.toIntOrNull() ?: 1,
            cpuUsagePercent = (m["CPU"]?.toIntOrNull() ?: 0).coerceIn(0, 100),
            ramUsedMb = m["RAM_USED"]?.toLongOrNull() ?: 0L,
            ramTotalMb = m["RAM_TOTAL"]?.toLongOrNull() ?: 0L,
            swapUsedMb = m["SWAP_USED"]?.toLongOrNull() ?: 0L,
            swapTotalMb = m["SWAP_TOTAL"]?.toLongOrNull() ?: 0L,
            diskUsed = m["DISK_USED"].orEmpty().ifEmpty { "-" },
            diskTotal = m["DISK_TOTAL"].orEmpty().ifEmpty { "-" },
            diskPercent = (m["DISK_PCT"]?.toIntOrNull() ?: 0).coerceIn(0, 100),
            tempC = m["TEMP"].orEmpty().ifEmpty { "-" }
        )
    }

    suspend fun listServices(
        profile: ServerProfile,
        overrideHost: String? = null,
        overridePort: Int? = null
    ): List<ServiceEntry> = withContext(Dispatchers.IO) {
        val cmd = "systemctl list-units --type=service --all --no-pager --no-legend --plain 2>/dev/null | head -n 80"
        val res = exec(profile, cmd, overrideHost, overridePort)
        res.stdout.lineSequence()
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .mapNotNull { line ->
                val parts = line.split(Regex("\\s+"), limit = 5)
                if (parts.size < 4) return@mapNotNull null
                ServiceEntry(
                    name = parts[0].removeSuffix(".service"),
                    activeState = parts[2],
                    subState = parts[3],
                    description = parts.getOrNull(4).orEmpty()
                )
            }
            .sortedWith(compareByDescending<ServiceEntry> { it.isFailed }.thenByDescending { it.isActive }.thenBy { it.name })
            .toList()
    }

    suspend fun serviceAction(
        profile: ServerProfile,
        serviceName: String,
        action: String,
        overrideHost: String? = null,
        overridePort: Int? = null
    ): ExecResult {
        val safeName = serviceName.replace(Regex("[^a-zA-Z0-9._@-]"), "")
        val safeAction = when (action) {
            "start", "stop", "restart", "reload" -> action
            else -> throw IllegalArgumentException("Aksi tidak valid: $action")
        }
        return exec(profile, "systemctl $safeAction '$safeName' 2>&1 || sudo systemctl $safeAction '$safeName' 2>&1", overrideHost, overridePort)
    }

    suspend fun listDirectory(
        profile: ServerProfile,
        dirPath: String,
        overrideHost: String? = null,
        overridePort: Int? = null
    ): List<SftpItem> = withContext(Dispatchers.IO) {
        var session: Session? = null
        var sftp: ChannelSftp? = null
        try {
            session = openSession(profile, overrideHost, overridePort)
            sftp = session.openChannel("sftp") as ChannelSftp
            sftp.connect(CMD_TIMEOUT_MS)
            val normalized = dirPath.ifBlank { "/" }
            @Suppress("UNCHECKED_CAST")
            val rawList = sftp.ls(normalized) as Vector<ChannelSftp.LsEntry>
            rawList.asSequence()
                .filter { it.filename != "." && it.filename != ".." }
                .map { entry ->
                    val full = if (normalized.endsWith("/")) {
                        "$normalized${entry.filename}"
                    } else {
                        "$normalized/${entry.filename}"
                    }
                    SftpItem(
                        name = entry.filename,
                        fullPath = full,
                        isDir = entry.attrs.isDir,
                        sizeBytes = entry.attrs.size,
                        permissions = entry.attrs.permissionsString ?: ""
                    )
                }
                .sortedWith(compareByDescending<SftpItem> { it.isDir }.thenBy { it.name.lowercase() })
                .toList()
        } finally {
            try { sftp?.disconnect() } catch (_: Exception) {}
            try { session?.disconnect() } catch (_: Exception) {}
        }
    }

    suspend fun readTextFile(
        profile: ServerProfile,
        filePath: String,
        maxBytes: Int = 256 * 1024,
        overrideHost: String? = null,
        overridePort: Int? = null
    ): String = withContext(Dispatchers.IO) {
        var session: Session? = null
        var sftp: ChannelSftp? = null
        try {
            session = openSession(profile, overrideHost, overridePort)
            sftp = session.openChannel("sftp") as ChannelSftp
            sftp.connect(CMD_TIMEOUT_MS)
            val attrs = sftp.stat(filePath)
            if (attrs.size > maxBytes) {
                throw IllegalStateException("File terlalu besar (${attrs.size / 1024} KB). Maksimal ${maxBytes / 1024} KB untuk editor mobile.")
            }
            val out = ByteArrayOutputStream()
            sftp.get(filePath, out)
            out.toString("UTF-8")
        } finally {
            try { sftp?.disconnect() } catch (_: Exception) {}
            try { session?.disconnect() } catch (_: Exception) {}
        }
    }

    suspend fun writeTextFile(
        profile: ServerProfile,
        filePath: String,
        content: String,
        overrideHost: String? = null,
        overridePort: Int? = null
    ) = withContext(Dispatchers.IO) {
        var session: Session? = null
        var sftp: ChannelSftp? = null
        try {
            session = openSession(profile, overrideHost, overridePort)
            sftp = session.openChannel("sftp") as ChannelSftp
            sftp.connect(CMD_TIMEOUT_MS)
            content.byteInputStream(StandardCharsets.UTF_8).use { stream ->
                sftp.put(stream, filePath, ChannelSftp.OVERWRITE)
            }
        } finally {
            try { sftp?.disconnect() } catch (_: Exception) {}
            try { session?.disconnect() } catch (_: Exception) {}
        }
    }

    suspend fun deleteEntry(
        profile: ServerProfile,
        path: String,
        isDir: Boolean,
        overrideHost: String? = null,
        overridePort: Int? = null
    ) = withContext(Dispatchers.IO) {
        var session: Session? = null
        var sftp: ChannelSftp? = null
        try {
            session = openSession(profile, overrideHost, overridePort)
            sftp = session.openChannel("sftp") as ChannelSftp
            sftp.connect(CMD_TIMEOUT_MS)
            if (isDir) sftp.rmdir(path) else sftp.rm(path)
        } finally {
            try { sftp?.disconnect() } catch (_: Exception) {}
            try { session?.disconnect() } catch (_: Exception) {}
        }
    }

    suspend fun mkdir(
        profile: ServerProfile,
        path: String,
        overrideHost: String? = null,
        overridePort: Int? = null
    ) = withContext(Dispatchers.IO) {
        var session: Session? = null
        var sftp: ChannelSftp? = null
        try {
            session = openSession(profile, overrideHost, overridePort)
            sftp = session.openChannel("sftp") as ChannelSftp
            sftp.connect(CMD_TIMEOUT_MS)
            sftp.mkdir(path)
        } finally {
            try { sftp?.disconnect() } catch (_: Exception) {}
            try { session?.disconnect() } catch (_: Exception) {}
        }
    }

    suspend fun renameEntry(
        profile: ServerProfile,
        oldPath: String,
        newPath: String,
        overrideHost: String? = null,
        overridePort: Int? = null
    ) = withContext(Dispatchers.IO) {
        var session: Session? = null
        var sftp: ChannelSftp? = null
        try {
            session = openSession(profile, overrideHost, overridePort)
            sftp = session.openChannel("sftp") as ChannelSftp
            sftp.connect(CMD_TIMEOUT_MS)
            sftp.rename(oldPath, newPath)
        } finally {
            try { sftp?.disconnect() } catch (_: Exception) {}
            try { session?.disconnect() } catch (_: Exception) {}
        }
    }

    suspend fun openShell(
        profile: ServerProfile,
        overrideHost: String? = null,
        overridePort: Int? = null
    ): ShellHandle = withContext(Dispatchers.IO) {
        val session = openSession(profile, overrideHost, overridePort)
        val channel = session.openChannel("shell") as ChannelShell
        channel.setPtyType("vt100")
        channel.setPtySize(80, 24, 640, 480)
        val input = channel.inputStream
        val output = channel.outputStream
        channel.connect(CONNECT_TIMEOUT_MS)
        ShellHandle(session, channel, input, output)
    }

    private fun parseKeyValues(text: String): Map<String, String> {
        val map = mutableMapOf<String, String>()
        text.lineSequence().forEach { line ->
            val idx = line.indexOf('=')
            if (idx > 0) {
                map[line.substring(0, idx).trim()] = line.substring(idx + 1).trim()
            }
        }
        return map
    }

    private fun friendlyError(e: Exception): String {
        val msg = e.message.orEmpty()
        return when {
            msg.contains("Auth fail", ignoreCase = true) -> "Autentikasi ditolak (username / password / key salah)."
            msg.contains("Connection refused", ignoreCase = true) -> "Koneksi ditolak. Pastikan SSH berjalan di port tersebut."
            msg.contains("timed out", ignoreCase = true) -> "Timeout menghubungi server. Periksa IP, port, atau koneksi Tailscale."
            msg.contains("UnknownHost", ignoreCase = true) -> "Host tidak ditemukan."
            msg.isNotEmpty() -> msg
            else -> e.javaClass.simpleName
        }
    }
}
