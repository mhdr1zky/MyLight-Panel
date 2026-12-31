package com.mylightpanel.app.ui

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.RecyclerView
import com.mylightpanel.app.R
import com.mylightpanel.app.data.ServerProfile
import com.mylightpanel.app.databinding.ItemServerProfileBinding

class ServerProfileAdapter(
    private val onOpen: (ServerProfile) -> Unit,
    private val onTest: (ServerProfile) -> Unit,
    private val onEdit: (ServerProfile) -> Unit,
    private val onDelete: (ServerProfile) -> Unit
) : RecyclerView.Adapter<ServerProfileAdapter.ViewHolder>() {

    private var items: List<ServerProfile> = emptyList()
    private var testingId: String = ""

    fun submit(list: List<ServerProfile>, testingProfileId: String = "") {
        items = list
        testingId = testingProfileId
        notifyDataSetChanged()
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): ViewHolder {
        val binding = ItemServerProfileBinding.inflate(
            LayoutInflater.from(parent.context),
            parent,
            false
        )
        return ViewHolder(binding)
    }

    override fun onBindViewHolder(holder: ViewHolder, position: Int) {
        holder.bind(items[position])
    }

    override fun getItemCount(): Int = items.size

    inner class ViewHolder(private val b: ItemServerProfileBinding) :
        RecyclerView.ViewHolder(b.root) {

        fun bind(item: ServerProfile) {
            val ctx = b.root.context
            b.tvServerName.text = item.name
            b.tvServerUrl.text = "${item.username}@${item.host}:${item.port}"

            if (item.lastLatencyMs >= 0) {
                b.tvServerMeta.visibility = View.VISIBLE
                val osText = if (item.lastOsInfo.isNotEmpty()) "${item.lastOsInfo} · " else ""
                b.tvServerMeta.text = "● ${osText}${item.lastLatencyMs} ms"
            } else {
                b.tvServerMeta.visibility = View.GONE
            }

            if (item.useTailscale) {
                b.tvModeBadge.text = "Tailscale"
                b.tvModeBadge.setTextColor(ContextCompat.getColor(ctx, R.color.cyan_400))
            } else {
                b.tvModeBadge.text = "Direct SSH"
                b.tvModeBadge.setTextColor(ContextCompat.getColor(ctx, R.color.amber_400))
            }

            val isTesting = item.id == testingId
            b.btnTest.text = if (isTesting) "..." else ctx.getString(R.string.test_conn)
            b.btnTest.isEnabled = !isTesting

            b.btnConnect.setOnClickListener { onOpen(item) }
            b.btnTest.setOnClickListener { onTest(item) }
            b.btnEdit.setOnClickListener { onEdit(item) }
            b.btnDelete.setOnClickListener { onDelete(item) }
        }
    }
}
