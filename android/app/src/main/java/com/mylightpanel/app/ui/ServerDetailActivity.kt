package com.mylightpanel.app.ui

import android.content.res.ColorStateList
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.mylightpanel.app.R
import com.mylightpanel.app.data.ProfileRepository
import com.mylightpanel.app.data.ServerProfile
import com.mylightpanel.app.databinding.ActivityServerDetailBinding
import com.mylightpanel.app.databinding.ItemServiceBinding
import com.mylightpanel.app.databinding.ItemSftpBinding
import com.mylightpanel.app.ssh.ServiceEntry
import com.mylightpanel.app.ssh.SftpItem
import com.mylightpanel.app.ssh.ShellHandle
import com.mylightpanel.app.ssh.SshManager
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

    private var currentTab = TAB_DASHBOARD
    private var currentPath = "/root"
    private var shellHandle: ShellHandle? = null
    private var shellJob: Job? = null
    private val termBuffer = StringBuilder()

    private val servicesAdapter = ServiceAdapter()
    private val filesAdapter = SftpAdapter()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivityServerDetailBinding.inflate(layoutInflater)
        setContentView(b.root)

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

        b.tvDetailTitle.text = profile.name
        b.tvDetailSubtitle.text = buildString {
            append("${profile.username}@${profile.host}:${profile.port}")
            if (overrideHost != null) append(" · via Tailscale")
        }

        b.btnBack.setOnClickListener { finish() }
        b.btnRefresh.setOnClickListener { refreshActiveTab() }

        b.tabDashboard.setOnClickListener { selectTab(TAB_DASHBOARD) }
        b.tabServices.setOnClickListener { selectTab(TAB_SERVICES) }
        b.tabFiles.setOnClickListener { selectTab(TAB_FILES) }
        b.tabTerminal.setOnClickListener { selectTab(TAB_TERMINAL) }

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

        setupTerminalControls()
        selectTab(TAB_DASHBOARD)
    }

    private fun selectTab(tab: Int) {
        currentTab = tab
        val activeColor = ContextCompat.getColor(this, R.color.cyan_400)
        val mutedColor = ContextCompat.getColor(this, R.color.text_muted)

        b.tabDashboard.setTextColor(if (tab == TAB_DASHBOARD) activeColor else mutedColor)
        b.tabServices.setTextColor(if (tab == TAB_SERVICES) activeColor else mutedColor)
        b.tabFiles.setTextColor(if (tab == TAB_FILES) activeColor else mutedColor)
        b.tabTerminal.setTextColor(if (tab == TAB_TERMINAL) activeColor else mutedColor)

        b.paneDashboard.visibility = if (tab == TAB_DASHBOARD) View.VISIBLE else View.GONE
        b.rvServices.visibility = if (tab == TAB_SERVICES) View.VISIBLE else View.GONE
        b.paneFiles.visibility = if (tab == TAB_FILES) View.VISIBLE else View.GONE
        b.paneTerminal.visibility = if (tab == TAB_TERMINAL) View.VISIBLE else View.GONE

        when (tab) {
            TAB_DASHBOARD -> loadMetrics()
            TAB_SERVICES -> loadServices()
            TAB_FILES -> loadDirectory(currentPath)
            TAB_TERMINAL -> ensureShellStarted()
        }
    }

    private fun refreshActiveTab() {
        when (currentTab) {
            TAB_DASHBOARD -> loadMetrics()
            TAB_SERVICES -> loadServices()
            TAB_FILES -> loadDirectory(currentPath)
            TAB_TERMINAL -> restartShell()
        }
    }

    private fun setLoading(loading: Boolean) {
        b.progressLoading.visibility = if (loading) View.VISIBLE else View.GONE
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

    private fun openFileEditor(item: SftpItem) {
        setLoading(true)
        lifecycleScope.launch {
            try {
                val content = SshManager.readTextFile(profile, item.fullPath, overrideHost = overrideHost, overridePort = overridePort)
                val editor = EditText(this@ServerDetailActivity).apply {
                    setText(content)
                    typeface = android.graphics.Typeface.MONOSPACE
                    textSize = 12f
                    setPadding(28, 24, 28, 24)
                    setTextColor(ContextCompat.getColor(context, R.color.text_primary))
                    setBackgroundColor(ContextCompat.getColor(context, R.color.bg_primary))
                    minLines = 10
                    gravity = android.view.Gravity.TOP or android.view.Gravity.START
                }
                AlertDialog.Builder(this@ServerDetailActivity)
                    .setTitle(item.name)
                    .setView(editor)
                    .setPositiveButton("Simpan") { _, _ ->
                        saveFile(item.fullPath, editor.text.toString())
                    }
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
                    withContext(Dispatchers.Main) {
                        appendTerminal(text)
                    }
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    appendTerminal("\n[Error] ${e.message}\n")
                }
            }
        }
    }

    private fun sendTerminalInput() {
        val cmd = b.etTerminalInput.text?.toString().orEmpty()
        b.etTerminalInput.setText("")
        sendRawCommand(cmd)
    }

    private fun sendRawCommand(cmd: String) {
        sendRawBytes("$cmd\n".toByteArray(StandardCharsets.UTF_8))
    }

    private fun sendRawBytes(bytes: ByteArray) {
        val handle = shellHandle ?: return
        lifecycleScope.launch(Dispatchers.IO) {
            try {
                handle.output.write(bytes)
                handle.output.flush()
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    appendTerminal("\n[Send error] ${e.message}\n")
                }
            }
        }
    }

    private fun appendTerminal(chunk: String) {
        termBuffer.append(chunk)
        if (termBuffer.length > 24_000) {
            termBuffer.delete(0, termBuffer.length - 18_000)
        }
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
                    val act = if (s.isActive) "stop" else "start"
                    execService(s.name, act)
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
                    if (f.isDir) loadDirectory(f.fullPath) else openFileEditor(f)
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
        private const val TAB_DASHBOARD = 0
        private const val TAB_SERVICES = 1
        private const val TAB_FILES = 2
        private const val TAB_TERMINAL = 3

        const val EXTRA_PROFILE_ID = "extra_profile_id"
        const val EXTRA_OVERRIDE_HOST = "extra_override_host"
        const val EXTRA_OVERRIDE_PORT = "extra_override_port"
    }
}
