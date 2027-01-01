package com.mylightpanel.app.ssh

import com.mylightpanel.app.data.ServerProfile

/**
 * Simple card item model used by the native Android list renderer across
 * Websites, Docker, Databases, Processes, Storage, Network, Plugins, Cron/UFW, and Git Deploy.
 */
data class ModuleItem(
    val id: String,
    val title: String,
    val subtitle: String,
    val status: String = "", // "active" | "inactive" | "warn" | ""
    val badge: String = "",
    val action1Label: String = "",
    val action1Cmd: String = "",
    val action2Label: String = "",
    val action2Cmd: String = "",
    val detailText: String = "",
    val confirmAction2: Boolean = false
)

data class ModulePayload(
    val summary: String,
    val items: List<ModuleItem>,
    val rawOutput: String = ""
)

object SshModules {
    private fun shQuote(s: String): String = "'${s.replace("'", "'\"'\"'")}'"

    // 1) WEBSITES (Nginx)
    suspend fun loadWebsites(
        p: ServerProfile,
        h: String? = null,
        port: Int? = null
    ): ModulePayload {
        val cmd = """
            echo "NGINX_STATUS=${'$'}(systemctl is-active nginx 2>/dev/null || echo inactive)"
            echo "---SITES---"
            if [ -d /etc/nginx/sites-available ]; then
              for f in /etc/nginx/sites-available/*; do
                [ -e "${'$'}f" ] || continue
                name=${'$'}(basename "${'$'}f")
                en="off"
                [ -L "/etc/nginx/sites-enabled/${'$'}name" ] || [ -e "/etc/nginx/sites-enabled/${'$'}name" ] && en="on"
                srv=${'$'}(grep -m1 -E '^\s*server_name\s+' "${'$'}f" 2>/dev/null | sed 's/.*server_name\s*//;s/;.*//' | xargs)
                lst=${'$'}(grep -m1 -E '^\s*listen\s+' "${'$'}f" 2>/dev/null | sed 's/.*listen\s*//;s/;.*//' | xargs)
                echo "${'$'}name|${'$'}en|${'$'}srv|${'$'}lst"
              done
            fi
        """.trimIndent()
        val res = SshManager.exec(p, cmd, h, port)
        val statusLine = res.stdout.lineSequence().firstOrNull { it.startsWith("NGINX_STATUS=") }
            ?.substringAfter("=")?.trim() ?: "unknown"
        val sitesText = res.stdout.substringAfter("---SITES---", "")
        val items = sitesText.lineSequence()
            .map { it.trim() }
            .filter { it.contains("|") }
            .map { line ->
                val parts = line.split("|")
                val name = parts.getOrNull(0).orEmpty()
                val enabled = parts.getOrNull(1) == "on"
                val domain = parts.getOrNull(2).orEmpty().ifEmpty { "_" }
                val listen = parts.getOrNull(3).orEmpty().ifEmpty { "80" }
                val qName = shQuote(name)
                ModuleItem(
                    id = name,
                    title = name,
                    subtitle = "$domain · listen $listen",
                    status = if (enabled) "active" else "inactive",
                    badge = if (enabled) "ON" else "OFF",
                    action1Label = if (enabled) "Disable" else "Enable",
                    action1Cmd = if (enabled) {
                        "rm -f /etc/nginx/sites-enabled/$qName && nginx -t && systemctl reload nginx"
                    } else {
                        "ln -sf /etc/nginx/sites-available/$qName /etc/nginx/sites-enabled/$qName && nginx -t && systemctl reload nginx"
                    },
                    action2Label = "Config",
                    action2Cmd = "__VIEW_FILE__:/etc/nginx/sites-available/$name"
                )
            }
            .toList()
        val summary = "Nginx: $statusLine · ${items.size} site"
        return ModulePayload(summary, items, res.stdout)
    }

    // 2) GITHUB DEPLOY (scan common web/app git repos)
    suspend fun loadGitDeploys(
        p: ServerProfile,
        h: String? = null,
        port: Int? = null
    ): ModulePayload {
        val cmd = """
            for root in /var/www /opt /srv /root/apps /home; do
              [ -d "${'$'}root" ] || continue
              find "${'$'}root" -maxdepth 3 -name ".git" -type d 2>/dev/null
            done | sort -u | head -n 30 | while read g; do
              d=${'$'}(dirname "${'$'}g")
              br=${'$'}(git -C "${'$'}d" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "-")
              cm=${'$'}(git -C "${'$'}d" log -1 --pretty=format:"%h %s" 2>/dev/null | tr '|' ' ')
              rmt=${'$'}(git -C "${'$'}d" remote get-url origin 2>/dev/null || echo "-")
              echo "${'$'}d|${'$'}br|${'$'}cm|${'$'}rmt"
            done
        """.trimIndent()
        val res = SshManager.exec(p, cmd, h, port)
        val items = res.stdout.lineSequence()
            .map { it.trim() }
            .filter { it.contains("|") }
            .map { line ->
                val parts = line.split("|")
                val dir = parts.getOrNull(0).orEmpty()
                val branch = parts.getOrNull(1).orEmpty()
                val commit = parts.getOrNull(2).orEmpty()
                val remote = parts.getOrNull(3).orEmpty()
                val qDir = shQuote(dir)
                ModuleItem(
                    id = dir,
                    title = dir.substringAfterLast('/').ifEmpty { dir },
                    subtitle = "$dir · [$branch]",
                    status = "active",
                    badge = branch,
                    action1Label = "Git Pull",
                    action1Cmd = "git -C $qDir pull --ff-only 2>&1",
                    action2Label = "Log",
                    action2Cmd = "__VIEW_CMD__:git -C $qDir log -n 10 --oneline --decorate",
                    detailText = "$remote\n$commit"
                )
            }
            .toList()
        return ModulePayload("Ditemukan ${items.size} repository Git di server", items)
    }

    // 3) DATABASES (MariaDB / MySQL)
    suspend fun loadDatabases(
        p: ServerProfile,
        h: String? = null,
        port: Int? = null
    ): ModulePayload {
        val cmd = """
            echo "DB_SVC=${'$'}(systemctl is-active mariadb 2>/dev/null || systemctl is-active mysql 2>/dev/null || echo inactive)"
            echo "---DBS---"
            if command -v mariadb >/dev/null 2>&1; then
              mariadb -N -e "SHOW DATABASES;" 2>/dev/null || mysql -N -e "SHOW DATABASES;" 2>/dev/null
            elif command -v mysql >/dev/null 2>&1; then
              mysql -N -e "SHOW DATABASES;" 2>/dev/null
            fi
        """.trimIndent()
        val res = SshManager.exec(p, cmd, h, port)
        val svc = res.stdout.lineSequence().firstOrNull { it.startsWith("DB_SVC=") }
            ?.substringAfter("=")?.trim() ?: "unknown"
        val skip = setOf("information_schema", "performance_schema", "sys", "mysql")
        val items = res.stdout.substringAfter("---DBS---", "")
            .lineSequence()
            .map { it.trim() }
            .filter { it.isNotEmpty() && it !in skip }
            .map { db ->
                val qDb = shQuote(db)
                ModuleItem(
                    id = db,
                    title = db,
                    subtitle = "Database MariaDB/MySQL",
                    status = if (svc == "active") "active" else "inactive",
                    badge = "SQL",
                    action1Label = "Backup .gz",
                    action1Cmd = "mkdir -p /root/mylight-backups && (command -v mysqldump >/dev/null && mysqldump $qDb || mariadb-dump $qDb) | gzip > /root/mylight-backups/${db}-\$(date +%Y%m%d-%H%M).sql.gz && ls -lh /root/mylight-backups/${db}-*.sql.gz | tail -n 1",
                    action2Label = "Tables",
                    action2Cmd = "__VIEW_CMD__:mariadb -e 'USE $db; SHOW TABLES;' 2>&1 || mysql -e 'USE $db; SHOW TABLES;' 2>&1"
                )
            }
            .toList()
        return ModulePayload("MariaDB/MySQL: $svc · ${items.size} database user", items)
    }

    // 4) DOCKER
    suspend fun loadDocker(
        p: ServerProfile,
        h: String? = null,
        port: Int? = null
    ): ModulePayload {
        val cmd = """
            if ! command -v docker >/dev/null 2>&1; then
              echo "NOT_INSTALLED"
              exit 0
            fi
            echo "SVC=${'$'}(systemctl is-active docker 2>/dev/null || echo inactive)"
            echo "---CONTAINERS---"
            docker ps -a --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.State}}|{{.Status}}' 2>&1
        """.trimIndent()
        val res = SshManager.exec(p, cmd, h, port)
        if (res.stdout.trim() == "NOT_INSTALLED") {
            return ModulePayload("Docker belum terpasang di server ini.", emptyList())
        }
        val svc = res.stdout.lineSequence().firstOrNull { it.startsWith("SVC=") }
            ?.substringAfter("=")?.trim() ?: "unknown"
        val items = res.stdout.substringAfter("---CONTAINERS---", "")
            .lineSequence()
            .map { it.trim() }
            .filter { it.contains("|") }
            .map { line ->
                val parts = line.split("|")
                val id = parts.getOrNull(0).orEmpty()
                val name = parts.getOrNull(1).orEmpty()
                val image = parts.getOrNull(2).orEmpty()
                val state = parts.getOrNull(3).orEmpty()
                val statusText = parts.getOrNull(4).orEmpty()
                val running = state == "running"
                val qId = shQuote(id)
                ModuleItem(
                    id = id,
                    title = name,
                    subtitle = "$image · $statusText",
                    status = if (running) "active" else "inactive",
                    badge = state.uppercase(),
                    action1Label = if (running) "Stop" else "Start",
                    action1Cmd = if (running) "docker stop $qId" else "docker start $qId",
                    action2Label = "Logs",
                    action2Cmd = "__VIEW_CMD__:docker logs --tail 100 $qId 2>&1"
                )
            }
            .toList()
        return ModulePayload("Docker: $svc · ${items.size} container", items)
    }

    // 5) STORAGE & DISKS
    suspend fun loadStorage(
        p: ServerProfile,
        h: String? = null,
        port: Int? = null
    ): ModulePayload {
        val cmd = """
            df -hT -x tmpfs -x devtmpfs -x squashfs -x overlay 2>/dev/null | tail -n +2 | awk '{print ${'$'}1 "|" ${'$'}2 "|" ${'$'}3 "|" ${'$'}4 "|" ${'$'}5 "|" ${'$'}6 "|" ${'$'}7}'
            echo "---BLK---"
            lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT -n -r 2>/dev/null
        """.trimIndent()
        val res = SshManager.exec(p, cmd, h, port)
        val dfText = res.stdout.substringBefore("---BLK---")
        val blkText = res.stdout.substringAfter("---BLK---", "")
        val items = mutableListOf<ModuleItem>()
        dfText.lineSequence().map { it.trim() }.filter { it.contains("|") }.forEach { line ->
            val parts = line.split("|")
            val dev = parts.getOrNull(0).orEmpty()
            val fstype = parts.getOrNull(1).orEmpty()
            val size = parts.getOrNull(2).orEmpty()
            val used = parts.getOrNull(3).orEmpty()
            val avail = parts.getOrNull(4).orEmpty()
            val pct = parts.getOrNull(5).orEmpty()
            val mount = parts.getOrNull(6).orEmpty()
            val pctNum = pct.removeSuffix("%").toIntOrNull() ?: 0
            items.add(
                ModuleItem(
                    id = "df:$mount",
                    title = "$mount ($size)",
                    subtitle = "$dev · $fstype · Terpakai $used / Sisa $avail",
                    status = if (pctNum >= 85) "warn" else "active",
                    badge = pct
                )
            )
        }
        blkText.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.forEach { line ->
            val parts = line.split(" ")
            val name = parts.getOrNull(0).orEmpty()
            val size = parts.getOrNull(1).orEmpty()
            val type = parts.getOrNull(2).orEmpty()
            val fs = parts.getOrNull(3).orEmpty().ifEmpty { "-" }
            val mp = parts.getOrNull(4).orEmpty().ifEmpty { "(unmounted)" }
            items.add(
                ModuleItem(
                    id = "blk:$name",
                    title = "/dev/$name · $size",
                    subtitle = "type=$type · fs=$fs · mount=$mp",
                    status = if (mp.startsWith("/")) "active" else "inactive",
                    badge = type.uppercase()
                )
            )
        }
        return ModulePayload("Storage & partisi disk (${items.size} entri)", items)
    }

    // 6) NETWORK & CLEANUP
    suspend fun loadNetwork(
        p: ServerProfile,
        h: String? = null,
        port: Int? = null
    ): ModulePayload {
        val cmd = """
            echo "---IF---"
            ip -brief addr 2>/dev/null
            echo "---TS---"
            (tailscale ip -4 2>/dev/null && tailscale status 2>/dev/null | head -n 6) || echo "Tailscale tidak terpasang / offline"
            echo "---PORTS---"
            ss -tulpn 2>/dev/null | awk 'NR>1 {print ${'$'}1 "|" ${'$'}5 "|" ${'$'}7}' | head -n 20
        """.trimIndent()
        val res = SshManager.exec(p, cmd, h, port)
        val items = mutableListOf<ModuleItem>()
        res.stdout.substringAfter("---IF---", "").substringBefore("---TS---")
            .lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.forEach { line ->
                val parts = line.split(Regex("\\s+"), limit = 3)
                val name = parts.getOrNull(0).orEmpty()
                val st = parts.getOrNull(1).orEmpty()
                val ips = parts.getOrNull(2).orEmpty().ifEmpty { "-" }
                items.add(
                    ModuleItem(
                        id = "if:$name",
                        title = "Interface $name",
                        subtitle = ips,
                        status = if (st.equals("UP", true)) "active" else "inactive",
                        badge = st
                    )
                )
            }
        val tsOut = res.stdout.substringAfter("---TS---", "").substringBefore("---PORTS---").trim()
        items.add(
            ModuleItem(
                id = "ts",
                title = "Status Tailscale di Server",
                subtitle = tsOut.lineSequence().firstOrNull().orEmpty().ifEmpty { "-" },
                status = if (tsOut.contains("100.")) "active" else "inactive",
                badge = "TS",
                action1Label = "Detail",
                action1Cmd = "__VIEW_CMD__:tailscale status 2>&1 || echo 'Tailscale tidak aktif'"
            )
        )
        res.stdout.substringAfter("---PORTS---", "")
            .lineSequence().map { it.trim() }.filter { it.contains("|") }.forEach { line ->
                val parts = line.split("|")
                val proto = parts.getOrNull(0).orEmpty()
                val addr = parts.getOrNull(1).orEmpty()
                val proc = parts.getOrNull(2).orEmpty()
                items.add(
                    ModuleItem(
                        id = "p:$proto:$addr",
                        title = "$proto  $addr",
                        subtitle = proc.ifEmpty { "listening" },
                        status = "active",
                        badge = proto.uppercase()
                    )
                )
            }
        // Quick Cleanup buttons
        items.add(
            ModuleItem(
                id = "clean:apt",
                title = "Bersihkan Cache APT & Journal",
                subtitle = "apt-get clean && journalctl --vacuum-time=3d",
                status = "warn",
                badge = "CLEAN",
                action1Label = "Jalankan",
                action1Cmd = "apt-get clean && journalctl --vacuum-time=3d 2>&1 && echo 'Cleanup selesai!'"
            )
        )
        return ModulePayload("Interface, Tailscale, Open Ports & Cleanup", items, res.stdout)
    }

    // 7) HEALTH & PROCESSES
    suspend fun loadProcesses(
        p: ServerProfile,
        h: String? = null,
        port: Int? = null
    ): ModulePayload {
        val cmd = """
            echo "ZRAM=${'$'}(swapon --show --noheadings 2>/dev/null | head -n 2 | tr '\n' ' ')"
            echo "---PS---"
            ps aux --sort=-%mem 2>/dev/null | awk 'NR>1 {print ${'$'}2 "|" ${'$'}3 "|" ${'$'}4 "|" ${'$'}1 "|" ${'$'}11}' | head -n 25
        """.trimIndent()
        val res = SshManager.exec(p, cmd, h, port)
        val zram = res.stdout.lineSequence().firstOrNull { it.startsWith("ZRAM=") }
            ?.substringAfter("=")?.trim().orEmpty().ifEmpty { "tidak aktif" }
        val items = res.stdout.substringAfter("---PS---", "")
            .lineSequence().map { it.trim() }.filter { it.contains("|") }.map { line ->
                val parts = line.split("|")
                val pid = parts.getOrNull(0).orEmpty()
                val cpu = parts.getOrNull(1).orEmpty()
                val mem = parts.getOrNull(2).orEmpty()
                val user = parts.getOrNull(3).orEmpty()
                val cmdName = parts.getOrNull(4).orEmpty()
                ModuleItem(
                    id = pid,
                    title = "$cmdName (PID $pid)",
                    subtitle = "user=$user · CPU $cpu% · RAM $mem%",
                    status = if ((cpu.toDoubleOrNull() ?: 0.0) > 60) "warn" else "active",
                    badge = "$mem%",
                    action1Label = "Kill",
                    action1Cmd = "kill -9 $pid 2>&1",
                    confirmAction2 = true
                )
            }.toList()
        return ModulePayload("Top 25 Proses (RAM) · Swap/ZRAM: $zram", items)
    }

    // 8) PLUGINS (detect installed stacks)
    suspend fun loadPlugins(
        p: ServerProfile,
        h: String? = null,
        port: Int? = null
    ): ModulePayload {
        val cmd = """
            check() {
              name="${'$'}1"; bin="${'$'}2"; svc="${'$'}3"
              inst="no"; act="inactive"
              command -v "${'$'}bin" >/dev/null 2>&1 && inst="yes"
              [ -n "${'$'}svc" ] && act=${'$'}(systemctl is-active "${'$'}svc" 2>/dev/null || echo inactive)
              echo "${'$'}name|${'$'}inst|${'$'}act|${'$'}svc"
            }
            check "Nginx Web Server" nginx nginx
            check "MariaDB Database" mariadb mariadb
            check "PHP-FPM" php php-fpm
            check "Docker Engine" docker docker
            check "Tailscale VPN" tailscale tailscaled
            check "Samba NAS" smbd smbd
            check "CasaOS" casaos casaos
            check "Rclone Backup" rclone ""
            check "UFW Firewall" ufw ufw
        """.trimIndent()
        val res = SshManager.exec(p, cmd, h, port)
        val items = res.stdout.lineSequence().map { it.trim() }.filter { it.contains("|") }.map { line ->
            val parts = line.split("|")
            val name = parts.getOrNull(0).orEmpty()
            val inst = parts.getOrNull(1) == "yes"
            val act = parts.getOrNull(2).orEmpty()
            val svc = parts.getOrNull(3).orEmpty()
            val running = act == "active"
            ModuleItem(
                id = name,
                title = name,
                subtitle = if (!inst) "Belum terpasang" else "Terpasang · service=$act",
                status = when {
                    running -> "active"
                    inst -> "warn"
                    else -> "inactive"
                },
                badge = if (running) "AKTIF" else if (inst) "TERPASANG" else "N/A",
                action1Label = if (inst && svc.isNotEmpty()) (if (running) "Restart" else "Start") else "",
                action1Cmd = if (inst && svc.isNotEmpty()) "systemctl restart '$svc' 2>&1" else ""
            )
        }.toList()
        val activeCount = items.count { it.status == "active" }
        return ModulePayload("Stack & Plugins ($activeCount aktif dari ${items.size})", items)
    }

    // 9) CRON & SECURITY (UFW + crontab)
    suspend fun loadCronSecurity(
        p: ServerProfile,
        h: String? = null,
        port: Int? = null
    ): ModulePayload {
        val cmd = """
            echo "UFW=${'$'}(ufw status 2>/dev/null | head -n 1 || echo 'UFW tidak terpasang')"
            echo "---UFW---"
            ufw status numbered 2>/dev/null | grep -E '^\['
            echo "---CRON---"
            crontab -l 2>/dev/null | grep -v '^\s*#' | grep -v '^\s*$'
        """.trimIndent()
        val res = SshManager.exec(p, cmd, h, port)
        val ufwStatus = res.stdout.lineSequence().firstOrNull { it.startsWith("UFW=") }
            ?.substringAfter("=")?.trim().orEmpty()
        val items = mutableListOf<ModuleItem>()
        res.stdout.substringAfter("---UFW---", "").substringBefore("---CRON---")
            .lineSequence().map { it.trim() }.filter { it.startsWith("[") }.forEach { line ->
                val num = line.substringAfter("[").substringBefore("]").trim()
                val rest = line.substringAfter("]").trim()
                items.add(
                    ModuleItem(
                        id = "ufw:$num",
                        title = "UFW #$num",
                        subtitle = rest,
                        status = if (rest.contains("ALLOW", true)) "active" else "warn",
                        badge = if (rest.contains("ALLOW", true)) "ALLOW" else "RULE",
                        action1Label = "Hapus",
                        action1Cmd = "yes | ufw delete $num 2>&1"
                    )
                )
            }
        res.stdout.substringAfter("---CRON---", "")
            .lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.forEachIndexed { idx, line ->
                items.add(
                    ModuleItem(
                        id = "cron:$idx",
                        title = "Cron #${idx + 1}",
                        subtitle = line,
                        status = "active",
                        badge = "CRON"
                    )
                )
            }
        return ModulePayload("$ufwStatus · ${items.size} rule/job", items, res.stdout)
    }

    // 10) BACKUPS & ALERTS (inspect saved backup folder)
    suspend fun loadBackups(
        p: ServerProfile,
        h: String? = null,
        port: Int? = null
    ): ModulePayload {
        val cmd = """
            mkdir -p /root/mylight-backups
            ls -lh /root/mylight-backups 2>/dev/null | tail -n +2 | awk '{print ${'$'}9 "|" ${'$'}5 "|" ${'$'}6 " " ${'$'}7 " " ${'$'}8}'
        """.trimIndent()
        val res = SshManager.exec(p, cmd, h, port)
        val items = res.stdout.lineSequence().map { it.trim() }.filter { it.contains("|") }.map { line ->
            val parts = line.split("|")
            val name = parts.getOrNull(0).orEmpty()
            val size = parts.getOrNull(1).orEmpty()
            val date = parts.getOrNull(2).orEmpty()
            ModuleItem(
                id = name,
                title = name,
                subtitle = "Ukuran $size · $date",
                status = "active",
                badge = size,
                action1Label = "Hapus",
                action1Cmd = "rm -f ${shQuote("/root/mylight-backups/$name")}"
            )
        }.toList()
        return ModulePayload("Backup lokal (/root/mylight-backups): ${items.size} file", items)
    }
}
