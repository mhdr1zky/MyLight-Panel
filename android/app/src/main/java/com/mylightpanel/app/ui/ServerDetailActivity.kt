package com.mylightpanel.app.ui

import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.os.Bundle
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.GravityCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.mylightpanel.app.R
import com.mylightpanel.app.data.ProfileRepository
import com.mylightpanel.app.data.ServerProfile
import com.mylightpanel.app.databinding.ActivityServerDetailBinding
import com.mylightpanel.app.databinding.ItemModuleCardBinding
import com.mylightpanel.app.databinding.ItemServiceBinding
import com.mylightpanel.app.databinding.ItemSftpBinding
import com.mylightpanel.app.ssh.ModuleItem
import com.mylightpanel.app.ssh.ModulePayload
import com.mylightpanel.app.ssh.ServiceEntry
import com.mylightpanel.app.ssh.SftpItem
import com.mylightpanel.app.ssh.ShellHandle
import com.mylightpanel.app.ssh.SshManager
import com.mylightpanel.app.ssh.SshModules
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.nio.charset.StandardCharsets

class ServerDetailActivity : AppCompatActivity() {
    private lateinit var b: ActivityServerDetailBinding
    private lateinit var profile: ServerProfile
    private var overrideHost: String? = null
    private var overridePort: Int? = null

    private var currentMenu = MENU_HOME
    private var currentPath = "/root"
    private var shellHandle: ShellHandle? = null
    private var shellJob: Job? = null
    private val termBuffer = StringBuilder()

    private val servicesAdapter = ServiceAdapter()
    private val filesAdapter = SftpAdapter()
    private val moduleAdapter = ModuleAdapter()

    private data class MenuSpec(val id: String, val label: String)

    private val menuItems = listOf(
        MenuSpec(MENU_FLEET, "≡  Fleet (All STBs)"),
        MenuSpec(MENU_HOME, "⌂  Home"),
        MenuSpec(MENU_WEBSITES, "◎  Websites (Nginx)"),
        MenuSpec(MENU_DEPLOY, "⎇  GitHub Deploy"),
        MenuSpec(MENU_DATABASES, "▤  Databases (MariaDB)"),
        MenuSpec(MENU_BACKUPS, "▣  Backups & Alerts"),
        MenuSpec(MENU_NETWORK, "⇄  Network & Cleanup"),
        MenuSpec(MENU_STORAGE, "◫  Storage & Disks"),
        MenuSpec(MENU_HEALTH, "⚡  Health & Processes"),
        MenuSpec(MENU_SERVICES, "●  Services"),
        MenuSpec(MENU_TERMINAL, ">_  Terminal"),
        MenuSpec(MENU_FILES, "❏  Files (SFTP)"),
        MenuSpec(MENU_DOCKER, "⬡  Docker"),
        MenuSpec(MENU_PLUGINS, "⊞  Plugins"),
        MenuSpec(MENU_CRON, "◷  Cron & Security"),
        MenuSpec(MENU_SETTINGS, "⚙  Diagnostik & Settings")
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivityServerDetailBinding.inflate(layoutInflater)
        setContentView(b.root)
        b.mainContentRoot.applySystemBarInsets(includeIme = true)
        b.drawerContentRoot.applySystemBarInsets(includeIme = false)

        val repo = ProfileRepository(this)
        val profileId = intent.getStringExtra(EXTRA_PROFILE_ID).orEmpty()
        val found = repo.getById(profileId)
        if (found == null) {
            Toast.makeText(this, "Profil server tidak ditemukan.", Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        profile = found
        overrideHost = intent.getStringExtra(EXTRA_OVERRIDE_HOST)
        overridePort = if (intent.hasExtra(EXTRA_OVERRIDE_PORT)) {
            intent.getIntExtra(EXTRA_OVERRIDE_PORT, 22)
        } else null

        b.tvDetailSubtitle.text = buildString {
            append("${profile.username}@${profile.host}:${profile.port}")
            if (overrideHost != null) append(" · via Tailscale")
        }

        b.btnMenu.setOnClickListener {
            b.drawerLayout.openDrawer(GravityCompat.START)
        }
        b.btnRefresh.setOnClickListener { refreshActiveMenu() }

        b.tabDashboard.setOnClickListener { selectMenu(MENU_HOME) }
        b.tabServices.setOnClickListener { selectMenu(MENU_SERVICES) }
        b.tabFiles.setOnClickListener { selectMenu(MENU_FILES) }
        b.tabTerminal.setOnClickListener { selectMenu(MENU_TERMINAL) }

        b.btnDropCache.setOnClickListener {
            runQuickAction("Drop Cache", "sync && echo 3 > /proc/sys/vm/drop_caches 2>/dev/null || sudo sh -c 'echo 3 > /proc/sys/vm/drop_caches'")
        }
        b.btnReboot.setOnClickListener {
            confirmPowerAction("Reboot server?", "Server ${profile.name} akan di-restart.", "reboot || sudo reboot")
        }
        b.btnShutdown.setOnClickListener {
            confirmPowerAction("Matikan server?", "Server ${profile.name} akan shutdown.", "shutdown -h now || sudo shutdown -h now")
        }

        b.rvServices.layoutManager = LinearLayoutManager(this)
        b.rvServices.adapter = servicesAdapter

        b.rvFiles.layoutManager = LinearLayoutManager(this)
        b.rvFiles.adapter = filesAdapter
        b.btnDirUp.setOnClickListener { navigateUp() }
        b.btnNewFolder.setOnClickListener { promptNewFolder() }

        b.rvModuleItems.layoutManager = LinearLayoutManager(this)
        b.rvModuleItems.adapter = moduleAdapter

        setupTerminalControls()
        buildDrawerMenu()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    b.drawerLayout.isDrawerOpen(GravityCompat.START) ->
                        b.drawerLayout.closeDrawer(GravityCompat.START)
                    currentMenu != MENU_HOME -> selectMenu(MENU_HOME)
                    else -> finish()
                }
            }
        })

        selectMenu(MENU_HOME)
    }

    private fun buildDrawerMenu() {
        val container = b.drawerMenuContainer
        container.removeAllViews()
        val padH = (14 * resources.displayMetrics.density).toInt()
        val padV = (11 * resources.displayMetrics.density).toInt()
        menuItems.forEach { spec ->
            val tv = TextView(this).apply {
                text = spec.label
                textSize = 14f
                setPadding(padH, padV, padH, padV)
                val isActive = spec.id == currentMenu
                setTextColor(
                    ContextCompat.getColor(
                        context,
                        if (isActive) R.color.cyan_400 else R.color.text_secondary
                    )
                )
                setBackgroundResource(if (isActive) R.drawable.bg_badge_cyan else 0)
                setOnClickListener {
                    b.drawerLayout.closeDrawer(GravityCompat.START)
                    selectMenu(spec.id)
                }
            }
            container.addView(tv)
        }
    }

    private fun selectMenu(menu: String) {
        when (menu) {
            MENU_FLEET -> {
                finish()
                return
            }
            MENU_SETTINGS -> {
                startActivity(Intent(this, SettingsActivity::class.java))
                return
            }
        }

        currentMenu = menu
        buildDrawerMenu()

        val label = menuItems.firstOrNull { it.id == menu }?.label
            ?.substringAfter("  ")
            ?: menu
        b.tvDetailTitle.text = "$label · ${profile.name}"

        val activeColor = ContextCompat.getColor(this, R.color.cyan_400)
        val mutedColor = ContextCompat.getColor(this, R.color.text_muted)
        b.tabDashboard.setTextColor(if (menu == MENU_HOME) activeColor else mutedColor)
        b.tabServices.setTextColor(if (menu == MENU_SERVICES) activeColor else mutedColor)
        b.tabFiles.setTextColor(if (menu == MENU_FILES) activeColor else mutedColor)
        b.tabTerminal.setTextColor(if (menu == MENU_TERMINAL) activeColor else mutedColor)

        b.paneDashboard.visibility = if (menu == MENU_HOME) View.VISIBLE else View.GONE
        b.rvServices.visibility = if (menu == MENU_SERVICES) View.VISIBLE else View.GONE
        b.paneFiles.visibility = if (menu == MENU_FILES) View.VISIBLE else View.GONE
        b.paneTerminal.visibility = if (menu == MENU_TERMINAL) View.VISIBLE else View.GONE
        val isModule = menu !in setOf(MENU_HOME, MENU_SERVICES, MENU_FILES, MENU_TERMINAL)
        b.paneModule.visibility = if (isModule) View.VISIBLE else View.GONE

        configureModuleExtraButton(menu)
        refreshActiveMenu()
    }

    private fun configureModuleExtraButton(menu: String) {
        val btn = b.btnModuleExtra
        when (menu) {
            MENU_WEBSITES -> {
                btn.visibility = View.VISIBLE
                btn.text = "nginx -t"
                btn.setOnClickListener { runAndShowOutput("Nginx Test & Reload", "nginx -t 2>&1 && systemctl reload nginx 2>&1") }
            }
            MENU_DATABASES -> {
                btn.visibility = View.VISIBLE
                btn.text = "+ DB"
                btn.setOnClickListener { promptCreateDatabase() }
            }
            MENU_CRON -> {
                btn.visibility = View.VISIBLE
                btn.text = "+ UFW"
                btn.setOnClickListener { promptAddUfwRule() }
            }
            else -> {
                btn.visibility = View.GONE
            }
        }
    }

    private fun refreshActiveMenu() {
        when (currentMenu) {
            MENU_HOME -> loadMetrics()
            MENU_SERVICES -> loadServices()
            MENU_FILES -> loadDirectory(currentPath)
            MENU_TERMINAL -> ensureShellStarted()
            MENU_WEBSITES -> loadModule { SshModules.loadWebsites(profile, overrideHost, overridePort) }
            MENU_DEPLOY -> loadModule { SshModules.loadGitDeploys(profile, overrideHost, overridePort) }
            MENU_DATABASES -> loadModule { SshModules.loadDatabases(profile, overrideHost, overridePort) }
            MENU_BACKUPS -> loadModule { SshModules.loadBackups(profile, overrideHost, overridePort) }
            MENU_NETWORK -> loadModule { SshModules.loadNetwork(profile, overrideHost, overridePort) }
            MENU_STORAGE -> loadModule { SshModules.loadStorage(profile, overrideHost, overridePort) }
            MENU_HEALTH -> loadModule { SshModules.loadProcesses(profile, overrideHost, overridePort) }
            MENU_DOCKER -> loadModule { SshModules.loadDocker(profile, overrideHost, overridePort) }
            MENU_PLUGINS -> loadModule { SshModules.loadPlugins(profile, overrideHost, overridePort) }
            MENU_CRON -> loadModule { SshModules.loadCronSecurity(profile, overrideHost, overridePort) }
        }
    }

    private fun setLoading(loading: Boolean) {
        b.progressLoading.visibility = if (loading) View.VISIBLE else View.GONE
    }

    private fun loadModule(loader: suspend () -> ModulePayload) {
        setLoading(true)
        b.tvModuleSummary.text = "Memuat data dari server..."
        lifecycleScope.launch {
            try {
                val payload = loader()
                b.tvModuleSummary.text = payload.summary
                moduleAdapter.submit(payload.items)
            } catch (e: Exception) {
                b.tvModuleSummary.text = "Error: ${e.message}"
                moduleAdapter.submit(emptyList())
            } finally {
                setLoading(false)
            }
        }
    }

    private fun runAndShowOutput(title: String, cmd: String, refreshAfter: Boolean = false) {
        setLoading(true)
        lifecycleScope.launch {
            try {
                val res = SshManager.exec(profile, cmd, overrideHost, overridePort)
                val out = buildString {
                    if (res.stdout.isNotEmpty()) appendLine(res.stdout)
                    if (res.stderr.isNotEmpty()) appendLine(res.stderr)
                    if (isEmpty()) appendLine("(Selesai · exit code ${res.exitCode})")
                }
                showOutputDialog(title, out)
                if (refreshAfter) refreshActiveMenu()
            } catch (e: Exception) {
                Toast.makeText(this@ServerDetailActivity, "Gagal: ${e.message}", Toast.LENGTH_SHORT).show()
            } finally {
                setLoading(false)
            }
        }
    }

    private fun showOutputDialog(title: String, content: String) {
        val tv = TextView(this).apply {
            text = content
            typeface = Typeface.MONOSPACE
            textSize = 11f
            setTextIsSelectable(true)
            setPadding(32, 24, 32, 24)
            setTextColor(ContextCompat.getColor(context, R.color.text_primary))
        }
        AlertDialog.Builder(this)
            .setTitle(title)
            .setView(tv)
            .setPositiveButton("Tutup", null)
            .show()
    }

    private fun promptCreateDatabase() {
        val et = EditText(this).apply {
            hint = "Nama database baru (a-z, 0-9, _)"
            setTextColor(ContextCompat.getColor(context, R.color.text_primary))
            setHintTextColor(ContextCompat.getColor(context, R.color.text_muted))
            setPadding(32, 24, 32, 24)
        }
        AlertDialog.Builder(this)
            .setTitle("Buat Database Baru")
            .setView(et)
            .setPositiveButton("Buat") { _, _ ->
                val name = et.text.toString().trim().replace(Regex("[^a-zA-Z0-9_]"), "")
                if (name.isEmpty()) return@setPositiveButton
                val cmd = "(mariadb -e \"CREATE DATABASE IF NOT EXISTS \\`$name\\`;\" || mysql -e \"CREATE DATABASE IF NOT EXISTS \\`$name\\`;\") 2>&1"
                runAndShowOutput("Buat Database $name", cmd, refreshAfter = true)
            }
            .setNegativeButton("Batal", null)
            .show()
    }

    private fun promptAddUfwRule() {
        val et = EditText(this).apply {
            hint = "Contoh: 80/tcp atau 443/tcp"
            setTextColor(ContextCompat.getColor(context, R.color.text_primary))
            setHintTextColor(ContextCompat.getColor(context, R.color.text_muted))
            setPadding(32, 24, 32, 24)
        }
        AlertDialog.Builder(this)
            .setTitle("Izinkan Port UFW")
            .setView(et)
            .setPositiveButton("Allow") { _, _ ->
                val rule = et.text.toString().trim().replace(Regex("[^0-9a-zA-Z/:.-]"), "")
                if (rule.isEmpty()) return@setPositiveButton
                runAndShowOutput("UFW Allow $rule", "ufw allow $rule 2>&1", refreshAfter = true)
            }
            .setNegativeButton("Batal", null)
            .show()
    }

    private fun promptNewFolder() {
        val et = EditText(this).apply {
            hint = "Nama folder baru"
            setTextColor(ContextCompat.getColor(context, R.color.text_primary))
            setHintTextColor(ContextCompat.getColor(context, R.color.text_muted))
            setPadding(32, 24, 32, 24)
        }
        AlertDialog.Builder(this)
            .setTitle("Buat Folder")
            .setView(et)
            .setPositiveButton("Buat") { _, _ ->
                val name = et.text.toString().trim()
                if (name.isEmpty()) return@setPositiveButton
                val target = if (currentPath.endsWith("/")) "$currentPath$name" else "$currentPath/$name"
                lifecycleScope.launch {
                    try {
                        SshManager.mkdir(profile, target, overrideHost, overridePort)
                        loadDirectory(currentPath)
                    } catch (e: Exception) {
                        Toast.makeText(this@ServerDetailActivity, "Gagal: ${e.message}", Toast.LENGTH_SHORT).show()
                    }
                }
            }
            .setNegativeButton("Batal", null)
            .show()
    }

    private fun loadMetrics() {
        setLoading(true)
        lifecycleScope.launch {
            try {
                val m = SshManager.fetchMetrics(profile, overrideHost, overridePort)
                b.tvHostInfo.text = "${m.hostname} (${m.arch} · ${m.cpuCores} core)"
                b.tvOsInfo.text = "${m.osName} · Kernel ${m.kernel}"
                b.tvUptimeInfo.text = "Uptime: ${m.uptime} · Load: ${m.loadAvg}"

                b.tvCpuVal.text = "${m.cpuUsagePercent}%"
                b.pbCpu.progress = m.cpuUsagePercent
                b.tvCpuSub.text = "Temp: ${m.tempC}"

                b.tvRamVal.text = "${m.ramPercent}%"
                b.pbRam.progress = m.ramPercent
                b.tvRamSub.text = "${m.ramUsedMb} / ${m.ramTotalMb} MB"

                b.tvDiskVal.text = "${m.diskPercent}%"
                b.pbDisk.progress = m.diskPercent
                b.tvDiskSub.text = "${m.diskUsed} / ${m.diskTotal}"

                b.tvSwapVal.text = "${m.swapPercent}%"
                b.pbSwap.progress = m.swapPercent
                b.tvSwapSub.text = "${m.swapUsedMb} / ${m.swapTotalMb} MB"
            } catch (e: Exception) {
                b.tvHostInfo.text = "Gagal memuat metrik SSH"
                b.tvOsInfo.text = e.message ?: "Error tidak diketahui"
            } finally {
                setLoading(false)
            }
        }
    }

    private fun runQuickAction(label: String, cmd: String) {
        setLoading(true)
        lifecycleScope.launch {
            try {
                SshManager.exec(profile, cmd, overrideHost, overridePort)
                Toast.makeText(this@ServerDetailActivity, "$label selesai.", Toast.LENGTH_SHORT).show()
                loadMetrics()
            } catch (e: Exception) {
                Toast.makeText(this@ServerDetailActivity, "Gagal: ${e.message}", Toast.LENGTH_SHORT).show()
            } finally {
                setLoading(false)
            }
        }
    }

    private fun confirmPowerAction(title: String, msg: String, cmd: String) {
        AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(msg)
            .setPositiveButton("Ya") { _, _ -> runQuickAction(title, cmd) }
            .setNegativeButton("Batal", null)
            .show()
    }

    private fun loadServices() {
        setLoading(true)
        lifecycleScope.launch {
            try {
                val list = SshManager.listServices(profile, overrideHost, overridePort)
                servicesAdapter.submit(list)
            } catch (e: Exception) {
                Toast.makeText(this@ServerDetailActivity, "Gagal memuat services: ${e.message}", Toast.LENGTH_SHORT).show()
            } finally {
                setLoading(false)
            }
        }
    }

    private fun loadDirectory(path: String) {
        currentPath = path.ifBlank { "/" }
        b.tvCurrentPath.text = currentPath
        setLoading(true)
        lifecycleScope.launch {
            try {
                val entries = SshManager.listDirectory(profile, currentPath, overrideHost, overridePort)
                filesAdapter.submit(entries)
            } catch (e: Exception) {
                Toast.makeText(this@ServerDetailActivity, "Gagal membuka folder: ${e.message}", Toast.LENGTH_SHORT).show()
            } finally {
                setLoading(false)
            }
        }
    }

    private fun navigateUp() {
        if (currentPath == "/" || currentPath.isBlank()) return
        val trimmed = currentPath.trimEnd('/')
        val parent = trimmed.substringBeforeLast('/', "").ifEmpty { "/" }
        loadDirectory(parent)
    }

    private fun openFileEditor(fullPath: String, title: String) {
        setLoading(true)
        lifecycleScope.launch {
            try {
                val content = SshManager.readTextFile(profile, fullPath, overrideHost = overrideHost, overridePort = overridePort)
                val editor = EditText(this@ServerDetailActivity).apply {
                    setText(content)
                    typeface = Typeface.MONOSPACE
                    textSize = 12f
                    setPadding(28, 24, 28, 24)
                    setTextColor(ContextCompat.getColor(context, R.color.text_primary))
                    setBackgroundColor(ContextCompat.getColor(context, R.color.bg_primary))
                    minLines = 10
                    gravity = Gravity.TOP or Gravity.START
                }
                AlertDialog.Builder(this@ServerDetailActivity)
                    .setTitle(title)
                    .setView(editor)
                    .setPositiveButton("Simpan") { _, _ -> saveFile(fullPath, editor.text.toString()) }
                    .setNegativeButton("Tutup", null)
                    .show()
            } catch (e: Exception) {
                Toast.makeText(this@ServerDetailActivity, e.message ?: "Gagal membaca file", Toast.LENGTH_SHORT).show()
            } finally {
                setLoading(false)
            }
        }
    }

    private fun saveFile(fullPath: String, content: String) {
        setLoading(true)
        lifecycleScope.launch {
            try {
                SshManager.writeTextFile(profile, fullPath, content, overrideHost, overridePort)
                Toast.makeText(this@ServerDetailActivity, "File disimpan.", Toast.LENGTH_SHORT).show()
            } catch (e: Exception) {
                Toast.makeText(this@ServerDetailActivity, "Gagal menyimpan: ${e.message}", Toast.LENGTH_SHORT).show()
            } finally {
                setLoading(false)
            }
        }
    }

    private fun confirmDeleteFile(item: SftpItem) {
        AlertDialog.Builder(this)
            .setTitle("Hapus ${item.name}?")
            .setMessage("Path: ${item.fullPath}")
            .setPositiveButton("Hapus") { _, _ ->
                lifecycleScope.launch {
                    try {
                        SshManager.deleteEntry(profile, item.fullPath, item.isDir, overrideHost, overridePort)
                        loadDirectory(currentPath)
                    } catch (e: Exception) {
                        Toast.makeText(this@ServerDetailActivity, "Gagal menghapus: ${e.message}", Toast.LENGTH_SHORT).show()
                    }
                }
            }
            .setNegativeButton("Batal", null)
            .show()
    }

    private fun setupTerminalControls() {
        b.btnTerminalSend.setOnClickListener { sendTerminalInput() }
        b.etTerminalInput.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_SEND) {
                sendTerminalInput()
                true
            } else false
        }
        b.btnKeyCtrlC.setOnClickListener { sendRawBytes(byteArrayOf(3)) }
        b.btnCmdLs.setOnClickListener { sendRawCommand("ls -la") }
        b.btnCmdFree.setOnClickListener { sendRawCommand("free -m") }
        b.btnCmdDf.setOnClickListener { sendRawCommand("df -h") }
        b.btnCmdClear.setOnClickListener {
            termBuffer.clear()
            b.tvTerminalOutput.text = ""
        }
    }

    private fun ensureShellStarted() {
        if (shellHandle != null) return
        restartShell()
    }

    private fun restartShell() {
        closeShell()
        termBuffer.clear()
        b.tvTerminalOutput.text = "Menghubungkan terminal SSH...\n"
        shellJob = lifecycleScope.launch(Dispatchers.IO) {
            try {
                val handle = SshManager.openShell(profile, overrideHost, overridePort)
                shellHandle = handle
                withContext(Dispatchers.Main) {
                    appendTerminal("Terhubung ke ${profile.username}@${profile.host}:${profile.port}\n")
                }
                val buf = ByteArray(4096)
                while (true) {
                    val n = handle.input.read(buf)
                    if (n <= 0) break
                    val text = stripAnsi(String(buf, 0, n, StandardCharsets.UTF_8))
                    withContext(Dispatchers.Main) { appendTerminal(text) }
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) { appendTerminal("\n[Error] ${e.message}\n") }
            }
        }
    }

    private fun sendTerminalInput() {
        val cmd = b.etTerminalInput.text?.toString().orEmpty()
        b.etTerminalInput.setText("")
        sendRawCommand(cmd)
    }

    private fun sendRawCommand(cmd: String) = sendRawBytes("$cmd\n".toByteArray(StandardCharsets.UTF_8))

    private fun sendRawBytes(bytes: ByteArray) {
        val handle = shellHandle ?: return
        lifecycleScope.launch(Dispatchers.IO) {
            try {
                handle.output.write(bytes)
                handle.output.flush()
            } catch (e: Exception) {
                withContext(Dispatchers.Main) { appendTerminal("\n[Send error] ${e.message}\n") }
            }
        }
    }

    private fun appendTerminal(chunk: String) {
        termBuffer.append(chunk)
        if (termBuffer.length > 24_000) termBuffer.delete(0, termBuffer.length - 18_000)
        b.tvTerminalOutput.text = termBuffer.toString()
        b.svTerminal.post { b.svTerminal.fullScroll(View.FOCUS_DOWN) }
    }

    private fun stripAnsi(input: String): String =
        input.replace(Regex("\u001B\\[[;\\d]*[ -/]*[@-~]"), "")

    private fun closeShell() {
        shellJob?.cancel()
        shellJob = null
        shellHandle?.close()
        shellHandle = null
    }

    override fun onDestroy() {
        closeShell()
        super.onDestroy()
    }

    private fun executeModuleAction(item: ModuleItem, label: String, cmd: String) {
        when {
            cmd.startsWith("__VIEW_FILE__:") -> {
                val path = cmd.removePrefix("__VIEW_FILE__:")
                openFileEditor(path, item.title)
            }
            cmd.startsWith("__VIEW_CMD__:") -> {
                val realCmd = cmd.removePrefix("__VIEW_CMD__:")
                runAndShowOutput("${item.title} · $label", realCmd, refreshAfter = false)
            }
            item.confirmAction2 -> {
                AlertDialog.Builder(this)
                    .setTitle("$label ${item.title}?")
                    .setMessage(item.subtitle)
                    .setPositiveButton("Ya") { _, _ ->
                        runAndShowOutput("${item.title} · $label", cmd, refreshAfter = true)
                    }
                    .setNegativeButton("Batal", null)
                    .show()
            }
            else -> {
                runAndShowOutput("${item.title} · $label", cmd, refreshAfter = true)
            }
        }
    }

    private inner class ModuleAdapter : RecyclerView.Adapter<ModuleAdapter.VH>() {
        private var list: List<ModuleItem> = emptyList()
        fun submit(items: List<ModuleItem>) {
            list = items
            notifyDataSetChanged()
        }

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
            VH(ItemModuleCardBinding.inflate(LayoutInflater.from(parent.context), parent, false))

        override fun onBindViewHolder(holder: VH, position: Int) = holder.bind(list[position])
        override fun getItemCount() = list.size

        inner class VH(private val m: ItemModuleCardBinding) : RecyclerView.ViewHolder(m.root) {
            fun bind(item: ModuleItem) {
                val ctx = m.root.context
                val dotColor = when (item.status) {
                    "active" -> R.color.green_400
                    "warn" -> R.color.amber_400
                    "inactive" -> R.color.text_muted
                    else -> R.color.cyan_400
                }
                m.viewModDot.backgroundTintList =
                    ColorStateList.valueOf(ContextCompat.getColor(ctx, dotColor))
                m.tvModTitle.text = item.title
                m.tvModSubtitle.text = item.subtitle
                if (item.badge.isNotEmpty()) {
                    m.tvModBadge.visibility = View.VISIBLE
                    m.tvModBadge.text = item.badge
                } else {
                    m.tvModBadge.visibility = View.GONE
                }

                val has1 = item.action1Label.isNotEmpty() && item.action1Cmd.isNotEmpty()
                val has2 = item.action2Label.isNotEmpty() && item.action2Cmd.isNotEmpty()
                m.layoutModActions.visibility = if (has1 || has2) View.VISIBLE else View.GONE

                m.btnModAction1.visibility = if (has1) View.VISIBLE else View.GONE
                m.btnModAction1.text = item.action1Label
                m.btnModAction1.setOnClickListener {
                    executeModuleAction(item, item.action1Label, item.action1Cmd)
                }

                m.btnModAction2.visibility = if (has2) View.VISIBLE else View.GONE
                m.btnModAction2.text = item.action2Label
                m.btnModAction2.setOnClickListener {
                    executeModuleAction(item, item.action2Label, item.action2Cmd)
                }

                if (item.detailText.isNotEmpty()) {
                    m.root.setOnClickListener { showOutputDialog(item.title, item.detailText) }
                } else {
                    m.root.setOnClickListener(null)
                }
            }
        }
    }

    private inner class ServiceAdapter : RecyclerView.Adapter<ServiceAdapter.VH>() {
        private var list: List<ServiceEntry> = emptyList()
        fun submit(items: List<ServiceEntry>) {
            list = items
            notifyDataSetChanged()
        }

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
            VH(ItemServiceBinding.inflate(LayoutInflater.from(parent.context), parent, false))

        override fun onBindViewHolder(holder: VH, position: Int) = holder.bind(list[position])
        override fun getItemCount() = list.size

        inner class VH(private val itemB: ItemServiceBinding) : RecyclerView.ViewHolder(itemB.root) {
            fun bind(s: ServiceEntry) {
                val dotRes = when {
                    s.isActive -> R.color.green_400
                    s.isFailed -> R.color.red_400
                    else -> R.color.text_muted
                }
                itemB.viewSvcDot.backgroundTintList =
                    ColorStateList.valueOf(ContextCompat.getColor(itemB.root.context, dotRes))
                itemB.tvSvcName.text = s.name
                itemB.tvSvcDesc.text = "${s.activeState} (${s.subState})"
                itemB.btnSvcToggle.text = if (s.isActive) "Stop" else "Start"
                itemB.btnSvcToggle.setOnClickListener {
                    execService(s.name, if (s.isActive) "stop" else "start")
                }
                itemB.btnSvcRestart.setOnClickListener { execService(s.name, "restart") }
            }
        }
    }

    private fun execService(name: String, action: String) {
        setLoading(true)
        lifecycleScope.launch {
            try {
                SshManager.serviceAction(profile, name, action, overrideHost, overridePort)
                Toast.makeText(this@ServerDetailActivity, "$name: $action selesai", Toast.LENGTH_SHORT).show()
                loadServices()
            } catch (e: Exception) {
                Toast.makeText(this@ServerDetailActivity, "Gagal: ${e.message}", Toast.LENGTH_SHORT).show()
            } finally {
                setLoading(false)
            }
        }
    }

    private inner class SftpAdapter : RecyclerView.Adapter<SftpAdapter.VH>() {
        private var list: List<SftpItem> = emptyList()
        fun submit(items: List<SftpItem>) {
            list = items
            notifyDataSetChanged()
        }

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
            VH(ItemSftpBinding.inflate(LayoutInflater.from(parent.context), parent, false))

        override fun onBindViewHolder(holder: VH, position: Int) = holder.bind(list[position])
        override fun getItemCount() = list.size

        inner class VH(private val itemB: ItemSftpBinding) : RecyclerView.ViewHolder(itemB.root) {
            fun bind(f: SftpItem) {
                itemB.tvFileIcon.text = if (f.isDir) "📁" else "📄"
                itemB.tvFileName.text = f.name
                itemB.tvFileMeta.text = if (f.isDir) f.permissions else "${f.permissions} · ${formatSize(f.sizeBytes)}"
                itemB.root.setOnClickListener {
                    if (f.isDir) loadDirectory(f.fullPath) else openFileEditor(f.fullPath, f.name)
                }
                itemB.tvFileDelete.setOnClickListener { confirmDeleteFile(f) }
            }
        }
    }

    private fun formatSize(bytes: Long): String = when {
        bytes >= 1024 * 1024 -> String.format("%.1f MB", bytes / (1024.0 * 1024.0))
        bytes >= 1024 -> String.format("%.1f KB", bytes / 1024.0)
        else -> "$bytes B"
    }

    companion object {
        private const val MENU_FLEET = "fleet"
        private const val MENU_HOME = "home"
        private const val MENU_WEBSITES = "websites"
        private const val MENU_DEPLOY = "deploy"
        private const val MENU_DATABASES = "databases"
        private const val MENU_BACKUPS = "backups"
        private const val MENU_NETWORK = "network"
        private const val MENU_STORAGE = "storage"
        private const val MENU_HEALTH = "health"
        private const val MENU_SERVICES = "services"
        private const val MENU_TERMINAL = "terminal"
        private const val MENU_FILES = "files"
        private const val MENU_DOCKER = "docker"
        private const val MENU_PLUGINS = "plugins"
        private const val MENU_CRON = "cron"
        private const val MENU_SETTINGS = "settings"

        const val EXTRA_PROFILE_ID = "extra_profile_id"
        const val EXTRA_OVERRIDE_HOST = "extra_override_host"
        const val EXTRA_OVERRIDE_PORT = "extra_override_port"
    }
}
