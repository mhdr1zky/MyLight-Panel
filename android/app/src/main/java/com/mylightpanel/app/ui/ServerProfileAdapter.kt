package com.mylightpanel.app.ui

import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.RecyclerView
import com.mylightpanel.app.R
import com.mylightpanel.app.data.ServerProfile
import com.mylightpanel.app.databinding.ItemServerProfileBinding

class ServerProfileAdapter(
    private val onConnect: (ServerProfile) -> Unit,
    private val onEdit: (ServerProfile) -> Unit,
    private val onDelete: (ServerProfile) -> Unit
) : RecyclerView.Adapter<ServerProfileAdapter.ViewHolder>() {

    private var items: List<ServerProfile> = emptyList()
    private var activeProfileId: String = ""
    private var activeState: String = "stopped"

    fun submit(list: List<ServerProfile>, activeId: String, state: String) {
        items = list
        activeProfileId = activeId
        activeState = state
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
            b.tvServerUrl.text = item.fullTargetUrl()

            if (item.useTailscale) {
                b.tvModeBadge.text = "Tailscale"
                b.tvModeBadge.setTextColor(ContextCompat.getColor(ctx, R.color.cyan_400))
            } else {
                b.tvModeBadge.text = "Direct / LAN"
                b.tvModeBadge.setTextColor(ContextCompat.getColor(ctx, R.color.amber_400))
            }

            val isActive = item.id == activeProfileId && activeState == "connected"
            val isConnecting = item.id == activeProfileId &&
                (activeState == "starting" || activeState == "connecting" || activeState == "needs_login")

            b.btnConnect.text = when {
                isActive -> ctx.getString(R.string.open_panel)
                isConnecting -> "Menghubungkan..."
                else -> ctx.getString(R.string.connect)
            }
            b.btnConnect.isEnabled = !isConnecting

            b.btnConnect.setOnClickListener { onConnect(item) }
            b.btnEdit.setOnClickListener { onEdit(item) }
            b.btnDelete.setOnClickListener { onDelete(item) }
        }
    }
}
