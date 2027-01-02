import crypto from 'crypto';
import type { SystemMetrics } from '../types';
import type { TelegramControlLevel } from '../store/telegramBootStore';
import type { WebServerStatus } from '../webServerController';
import type {
  DeviceDockerSnapshot,
  DeviceServicesSnapshot,
  FleetDeviceSummary,
  TelegramProcessEntry,
} from './actions';
import { escapeHtml, truncateText, type TelegramInlineKeyboardMarkup } from './api';

const CRITICAL_SERVICES = new Set([
  'ssh',
  'ssh.service',
  'sshd',
  'sshd.service',
  'tailscaled',
  'tailscaled.service',
  'mylight-panel',
  'mylight-panel.service',
  'networking',
  'networking.service',
  'NetworkManager',
  'NetworkManager.service',
]);

// Short callback token registry so Telegram callback_data is ALWAYS <= 20 bytes (limit: 64 bytes)
const CALLBACK_TTL_MS = 10 * 60_000;
const CALLBACK_MAX_ENTRIES = 500;
const callbackRegistry = new Map<string, { payload: string; expiresAt: number }>();

function pruneCallbackRegistry(now = Date.now()): void {
  for (const [key, entry] of callbackRegistry.entries()) {
    if (entry.expiresAt <= now) {
      callbackRegistry.delete(key);
    }
  }
  while (callbackRegistry.size > CALLBACK_MAX_ENTRIES) {
    const oldest = callbackRegistry.keys().next().value;
    if (!oldest) break;
    callbackRegistry.delete(oldest);
  }
}

export function registerCallbackPayload(payload: string): string {
  const now = Date.now();
  pruneCallbackRegistry(now);
  const key = crypto.randomBytes(4).toString('hex');
  callbackRegistry.set(key, { payload, expiresAt: now + CALLBACK_TTL_MS });
  return `cb:${key}`;
}

export function resolveCallbackPayload(data: string): string | null {
  if (!data.startsWith('cb:')) return data;
  const key = data.slice(3);
  const entry = callbackRegistry.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    callbackRegistry.delete(key);
    return null;
  }
  return entry.payload;
}

export function clearCallbackRegistry(): void {
  callbackRegistry.clear();
}

export function isCriticalService(unit: string): boolean {
  const trimmed = unit.trim();
  return CRITICAL_SERVICES.has(trimmed) || CRITICAL_SERVICES.has(trimmed.replace(/\.service$/, ''));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

export function formatUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const days = Math.floor(s / 86400);
  const hrs = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${days}h ${hrs}j ${mins}m`;
  if (hrs > 0) return `${hrs}j ${mins}m`;
  return `${mins}m`;
}

export function progressBar(percent: number, slots = 8): string {
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  const filled = Math.round((clamped / 100) * slots);
  return `${'█'.repeat(filled)}${'░'.repeat(slots - filled)}`;
}

export interface RenderedView {
  html: string;
  replyMarkup: TelegramInlineKeyboardMarkup;
}

export function renderMainMenu(params: {
  activeDeviceName: string | null;
  activeDeviceHost: string | null;
  controlLevel: TelegramControlLevel;
  webStatus: WebServerStatus;
}): RenderedView {
  const levelLabel: Record<TelegramControlLevel, string> = {
    readonly: 'Read-Only',
    standard: 'Standard',
    admin: 'Admin',
  };
  const modeText = params.webStatus.mode === 'telegram' ? 'Telegram-Only (Hemat RAM)' : 'Hybrid';
  const webText = params.webStatus.running ? '🟢 Aktif' : '⚪ Mati';
  const serverLine = params.activeDeviceName
    ? `<b>${escapeHtml(params.activeDeviceName)}</b> (<code>${escapeHtml(params.activeDeviceHost || '')}</code>)`
    : '<i>Belum ada server terdaftar</i>';

  const html = [
    '<b>🤖 MyLight Panel — Kontrol Telegram</b>',
    '',
    `🖥 Server aktif: ${serverLine}`,
    `🛡 Level izin: <b>${levelLabel[params.controlLevel]}</b>`,
    `⚙️ Mode panel: <b>${modeText}</b>`,
    `🌐 Web Panel: ${webText}`,
    '',
    'Pilih menu di bawah atau ketik <code>/status</code>, <code>/fleet</code>, <code>/services</code>, <code>/docker</code>, <code>/logs &lt;service&gt;</code>.',
  ].join('\n');

  return {
    html,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '📊 Status', callback_data: 'v:status' },
          { text: '🖥 Fleet', callback_data: 'v:fleet' },
          { text: '📡 IP & URL', callback_data: 'v:ip' },
        ],
        [
          { text: '⚙️ Services', callback_data: 'v:svc' },
          { text: '🐳 Docker', callback_data: 'v:docker' },
          { text: '📈 Top Proses', callback_data: 'v:top:mem' },
        ],
        [
          { text: '⚡ Power', callback_data: 'v:power' },
          { text: '🌐 Web Panel', callback_data: 'v:web' },
        ],
      ],
    },
  };
}

export function renderFleetView(
  summaries: FleetDeviceSummary[],
  activeDeviceId: string | null
): RenderedView {
  if (summaries.length === 0) {
    return {
      html: '<b>🖥 Daftar Server (Fleet)</b>\n\nBelum ada server tersimpan di MyLight Panel.',
      replyMarkup: {
        inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'v:menu' }]],
      },
    };
  }

  const lines: string[] = ['<b>🖥 Daftar Server (Fleet)</b>', ''];
  const buttons: TelegramInlineKeyboardMarkup['inline_keyboard'] = [];

  for (const s of summaries) {
    const icon = s.online ? '🟢' : '🔴';
    const selected = s.device.id === activeDeviceId ? ' ⭐' : '';
    lines.push(`${icon} <b>${escapeHtml(s.device.name)}</b>${selected} (<code>${escapeHtml(s.device.host)}</code>)`);
    if (s.online) {
      const tempText = s.tempC !== null ? ` · 🌡${s.tempC}°C` : '';
      lines.push(
        `   RAM ${s.ramPercent}% · Disk ${s.diskPercent}%${tempText} · Load ${s.load1m} · ${s.latencyMs}ms`
      );
    } else {
      lines.push(`   <i>Offline: ${escapeHtml((s.error || '').slice(0, 80))}</i>`);
    }
    buttons.push([
      {
        text: `${s.device.id === activeDeviceId ? '⭐ ' : ''}${s.online ? '🟢' : '🔴'} ${s.device.name.slice(0, 24)}`,
        callback_data: registerCallbackPayload(`sel:${s.device.id}`),
      },
    ]);
  }

  buttons.push([
    { text: '🔄 Refresh', callback_data: 'v:fleet' },
    { text: '🏠 Menu', callback_data: 'v:menu' },
  ]);

  return {
    html: lines.join('\n'),
    replyMarkup: { inline_keyboard: buttons },
  };
}

export function renderStatusView(deviceName: string, m: SystemMetrics): RenderedView {
  const ramPct =
    m.memory.totalBytes > 0
      ? Math.round((m.memory.usedBytes / m.memory.totalBytes) * 1000) / 10
      : 0;
  const swapPct =
    m.memory.swapTotalBytes > 0
      ? Math.round((m.memory.swapUsedBytes / m.memory.swapTotalBytes) * 1000) / 10
      : 0;
  const maxTemp =
    m.thermal.length > 0 ? Math.max(...m.thermal.map((z) => z.tempC)) : null;

  const lines: string[] = [
    `<b>📊 Status: ${escapeHtml(deviceName)}</b>`,
    `<code>${escapeHtml(m.hostname)}</code> · ${escapeHtml(m.os)} (${escapeHtml(m.arch)})`,
    `⏱ Uptime: <b>${formatUptime(m.uptimeSec)}</b> · Load: <b>${m.loadAvg.map((v) => v.toFixed(2)).join(', ')}</b>`,
    '',
    `🔥 CPU: <b>${m.cpu.totalPercent}%</b>  <code>${progressBar(m.cpu.totalPercent)}</code>${m.cpu.freqMhz ? ` (${m.cpu.freqMhz} MHz)` : ''}`,
  ];

  if (maxTemp !== null) {
    lines.push(`🌡 Suhu: <b>${maxTemp}°C</b>`);
  }
  if (m.cpu.governor) {
    lines.push(`🎚 Governor: <code>${escapeHtml(m.cpu.governor)}</code>`);
  }

  lines.push(
    `🧠 RAM: <b>${ramPct}%</b>  <code>${progressBar(ramPct)}</code> (${formatBytes(m.memory.usedBytes)} / ${formatBytes(m.memory.totalBytes)})`
  );
  if (m.memory.swapTotalBytes > 0) {
    lines.push(
      `🔁 Swap: <b>${swapPct}%</b> (${formatBytes(m.memory.swapUsedBytes)} / ${formatBytes(m.memory.swapTotalBytes)})`
    );
  }

  for (const d of m.disks.slice(0, 3)) {
    lines.push(
      `💾 <code>${escapeHtml(d.mount)}</code>: <b>${d.usePercent}%</b> (${formatBytes(d.usedBytes)} / ${formatBytes(d.sizeBytes)})`
    );
  }

  const primaryIfaces = m.network.interfaces.filter((i) => i.ips.length > 0).slice(0, 3);
  if (primaryIfaces.length > 0) {
    lines.push('');
    for (const iface of primaryIfaces) {
      lines.push(
        `🌐 <code>${escapeHtml(iface.name)}</code>: ${escapeHtml(iface.ips[0])} (↓${formatBytes(iface.rxBytesPerSec)}/s ↑${formatBytes(iface.txBytesPerSec)}/s)`
      );
    }
  }

  lines.push('');
  lines.push(
    `📦 Service: <b>${m.counts.servicesRunning}</b> · Web: <b>${m.counts.websitesEnabled}</b> · DB: <b>${m.counts.databases}</b> · Docker: <b>${m.counts.dockerRunning}/${m.counts.dockerTotal}</b>`
  );

  return {
    html: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🔄 Refresh', callback_data: 'v:status' },
          { text: '⚙️ Services', callback_data: 'v:svc' },
        ],
        [
          { text: '⚡ Power', callback_data: 'v:power' },
          { text: '🏠 Menu', callback_data: 'v:menu' },
        ],
      ],
    },
  };
}

export function renderServicesView(
  deviceName: string,
  snap: DeviceServicesSnapshot,
  canMutate: boolean
): RenderedView {
  const lines: string[] = [
    `<b>⚙️ Services: ${escapeHtml(deviceName)}</b>`,
    `Aktif: <b>${snap.runningCount}</b> · Failed: <b>${snap.failedCount}</b>`,
    '',
  ];

  const buttons: TelegramInlineKeyboardMarkup['inline_keyboard'] = [];

  if (snap.items.length === 0) {
    lines.push('<i>Tidak ada pinned service atau service failed.</i>');
  } else {
    for (const svc of snap.items.slice(0, 12)) {
      const icon = svc.active === 'active' ? '🟢' : svc.active === 'failed' ? '🔴' : '⚪';
      lines.push(`${icon} <code>${escapeHtml(svc.unit)}</code> — ${escapeHtml(svc.active)}`);
      buttons.push([
        {
          text: `${icon} ${svc.unit.replace(/\.service$/, '').slice(0, 20)}`,
          callback_data: registerCallbackPayload(`svcd:${svc.unit}`),
        },
        {
          text: '📜 Logs',
          callback_data: registerCallbackPayload(`svcl:${svc.unit}`),
        },
        ...(canMutate
          ? [
              {
                text: '🔄',
                callback_data: registerCallbackPayload(`svca:restart:${svc.unit}`),
              },
            ]
          : []),
      ]);
    }
  }

  buttons.push([
    { text: '🔄 Refresh', callback_data: 'v:svc' },
    { text: '🏠 Menu', callback_data: 'v:menu' },
  ]);

  return {
    html: lines.join('\n'),
    replyMarkup: { inline_keyboard: buttons },
  };
}

export function renderServiceDetailView(
  deviceName: string,
  unit: string,
  active: string,
  canMutate: boolean
): RenderedView {
  const icon = active === 'active' ? '🟢' : active === 'failed' ? '🔴' : '⚪';
  const critNote = isCriticalService(unit) ? '\n⚠️ <i>Service kritis (stop wajib konfirmasi).</i>' : '';
  const html = [
    `<b>⚙️ Service Detail: ${escapeHtml(deviceName)}</b>`,
    `Unit: <code>${escapeHtml(unit)}</code>`,
    `Status: ${icon} <b>${escapeHtml(active)}</b>${critNote}`,
  ].join('\n');

  const rows: TelegramInlineKeyboardMarkup['inline_keyboard'] = [];
  if (canMutate) {
    rows.push([
      { text: '▶ Start', callback_data: registerCallbackPayload(`svca:start:${unit}`) },
      { text: '🔄 Restart', callback_data: registerCallbackPayload(`svca:restart:${unit}`) },
      { text: '⏹ Stop', callback_data: registerCallbackPayload(`svca:stop:${unit}`) },
    ]);
  }
  rows.push([
    { text: '📜 Logs (35 baris)', callback_data: registerCallbackPayload(`svcl:${unit}`) },
  ]);
  rows.push([
    { text: '⬅ Services', callback_data: 'v:svc' },
    { text: '🏠 Menu', callback_data: 'v:menu' },
  ]);

  return { html, replyMarkup: { inline_keyboard: rows } };
}

export function renderDockerView(
  deviceName: string,
  snap: DeviceDockerSnapshot,
  canMutate: boolean
): RenderedView {
  if (!snap.available) {
    return {
      html: `<b>🐳 Docker: ${escapeHtml(deviceName)}</b>\n\nDocker belum terpasang di server ini.`,
      replyMarkup: {
        inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'v:menu' }]],
      },
    };
  }

  const lines: string[] = [
    `<b>🐳 Docker: ${escapeHtml(deviceName)}</b>`,
    `Service: <b>${escapeHtml(snap.serviceStatus)}</b> · Total container: <b>${snap.containers.length}</b>`,
    '',
  ];
  const buttons: TelegramInlineKeyboardMarkup['inline_keyboard'] = [];

  if (snap.containers.length === 0) {
    lines.push('<i>Belum ada container.</i>');
  } else {
    for (const c of snap.containers.slice(0, 12)) {
      const icon = c.state === 'running' ? '🟢' : '⚪';
      lines.push(`${icon} <b>${escapeHtml(c.name)}</b> — ${escapeHtml(c.status || c.state)}`);
      const row = [
        {
          text: `${icon} ${c.name.slice(0, 18)}`,
          callback_data: registerCallbackPayload(`dkl:${c.name}`),
        },
      ];
      if (canMutate) {
        if (c.state === 'running') {
          row.push({
            text: '🔄',
            callback_data: registerCallbackPayload(`dka:restart:${c.name}`),
          });
          row.push({
            text: '⏹',
            callback_data: registerCallbackPayload(`dka:stop:${c.name}`),
          });
        } else {
          row.push({
            text: '▶ Start',
            callback_data: registerCallbackPayload(`dka:start:${c.name}`),
          });
        }
      }
      buttons.push(row);
    }
  }

  buttons.push([
    { text: '🔄 Refresh', callback_data: 'v:docker' },
    { text: '🏠 Menu', callback_data: 'v:menu' },
  ]);

  return {
    html: lines.join('\n'),
    replyMarkup: { inline_keyboard: buttons },
  };
}

export function renderPowerView(
  deviceName: string,
  canMutate: boolean,
  availableGovernors: string[] = [],
  currentGovernor?: string | null
): RenderedView {
  const html = [
    `<b>⚡ Power & Quick Actions: ${escapeHtml(deviceName)}</b>`,
    currentGovernor ? `CPU Governor aktif: <code>${escapeHtml(currentGovernor)}</code>` : '',
    canMutate
      ? 'Aksi berisiko (<i>Restart Network, Reboot, Shutdown</i>) akan meminta konfirmasi 2-langkah.'
      : '🔒 <i>Mode Read-Only aktif — ubah ke Standard/Admin untuk menjalankan aksi.</i>',
  ]
    .filter(Boolean)
    .join('\n');

  const rows: TelegramInlineKeyboardMarkup['inline_keyboard'] = [];
  if (canMutate) {
    rows.push([
      { text: '🧹 Drop Cache', callback_data: 'pwr:drop_caches' },
      { text: '⏱ Sync NTP', callback_data: 'pwr:sync_ntp' },
    ]);
    rows.push([
      { text: '📶 Restart Network', callback_data: 'pwr:restart_network' },
    ]);
    rows.push([
      { text: '♻️ Reboot', callback_data: 'pwr:reboot' },
      { text: '⏻ Shutdown', callback_data: 'pwr:shutdown' },
    ]);
    if (availableGovernors.length > 0) {
      const govBtns = availableGovernors.slice(0, 3).map((g) => ({
        text: `${g === currentGovernor ? '✓ ' : ''}${g}`,
        callback_data: registerCallbackPayload(`gov:${g}`),
      }));
      rows.push(govBtns);
    }
  }
  rows.push([{ text: '🏠 Menu', callback_data: 'v:menu' }]);
  return { html, replyMarkup: { inline_keyboard: rows } };
}

export function renderTopView(
  deviceName: string,
  sort: 'mem' | 'cpu',
  procs: TelegramProcessEntry[],
  canMutate: boolean
): RenderedView {
  const lines: string[] = [
    `<b>📈 Top Proses (${sort === 'cpu' ? 'CPU' : 'RAM'}): ${escapeHtml(deviceName)}</b>`,
    '',
  ];
  const rows: TelegramInlineKeyboardMarkup['inline_keyboard'] = [];

  for (const p of procs) {
    const lock = p.protected ? '🔒' : '•';
    lines.push(
      `${lock} <code>${p.pid}</code> <b>${escapeHtml(p.comm)}</b> · CPU ${p.cpuPercent}% · RAM ${p.memPercent}% (${formatBytes(p.rssKb * 1024)})`
    );
  }

  if (canMutate) {
    const killable = procs.filter((p) => !p.protected).slice(0, 4);
    for (let i = 0; i < killable.length; i += 2) {
      rows.push(
        killable.slice(i, i + 2).map((p) => ({
          text: `✖ Kill ${p.comm.slice(0, 12)} (${p.pid})`,
          callback_data: registerCallbackPayload(`kill:${p.pid}:${p.comm}`),
        }))
      );
    }
  }

  rows.push([
    { text: `${sort === 'mem' ? '• ' : ''}Sort RAM`, callback_data: 'v:top:mem' },
    { text: `${sort === 'cpu' ? '• ' : ''}Sort CPU`, callback_data: 'v:top:cpu' },
    { text: '🏠 Menu', callback_data: 'v:menu' },
  ]);

  return {
    html: lines.join('\n'),
    replyMarkup: { inline_keyboard: rows },
  };
}

export function renderWebPanelView(status: WebServerStatus, canMutate: boolean): RenderedView {
  const modeText =
    status.mode === 'telegram' ? 'Telegram-Only (Web On-Demand)' : 'Hybrid (Web + Telegram)';
  const lines: string[] = [
    '<b>🌐 Status Web Panel</b>',
    '',
    `Mode: <b>${modeText}</b>`,
    `Status HTTP: ${status.running ? '🟢 <b>Aktif</b>' : '⚪ <b>Mati (hemat RAM)</b>'}`,
  ];

  if (status.running) {
    lines.push(`Bind: <code>${escapeHtml(status.host)}:${status.port}</code>`);
    if (status.urls.length > 0) {
      lines.push(`URL: ${status.urls.slice(0, 2).map((u) => `<code>${escapeHtml(u)}</code>`).join('\n     ')}`);
    }
    if (status.autoStopAt) {
      const remainMin = Math.max(
        1,
        Math.ceil((Date.parse(status.autoStopAt) - Date.now()) / 60_000)
      );
      lines.push(`⏱ Auto-mati dalam: <b>~${remainMin} menit</b>`);
    } else {
      lines.push('⏱ Auto-mati: <b>Nonaktif (tanpa batas)</b>');
    }
  }

  const rows: TelegramInlineKeyboardMarkup['inline_keyboard'] = [];
  if (canMutate) {
    if (status.running) {
      if (status.autoStopAt) {
        rows.push([
          { text: '⏱ Perpanjang 30m', callback_data: 'web:on:30' },
          { text: '🔓 Tanpa Batas', callback_data: 'web:on:0' },
        ]);
        rows.push([{ text: '🛑 Matikan Web', callback_data: 'web:off' }]);
      } else {
        rows.push([
          { text: '⏱ Set Auto-Mati 30m', callback_data: 'web:on:30' },
          { text: '🛑 Matikan Web', callback_data: 'web:off' },
        ]);
      }
    } else {
      rows.push([
        { text: '🌐 Nyalakan 15m', callback_data: 'web:on:15' },
        { text: '🌐 Nyalakan 60m', callback_data: 'web:on:60' },
      ]);
      rows.push([{ text: '🔓 Nyalakan Tanpa Batas', callback_data: 'web:on:0' }]);
    }
  }
  rows.push([
    { text: '🔄 Refresh', callback_data: 'v:web' },
    { text: '🏠 Menu', callback_data: 'v:menu' },
  ]);

  return {
    html: lines.join('\n'),
    replyMarkup: { inline_keyboard: rows },
  };
}

export function renderLogsView(
  title: string,
  logs: string,
  backCallback: string
): RenderedView {
  const safeLogs = escapeHtml(truncateText(logs, 3300));
  return {
    html: `<b>📜 ${escapeHtml(title)}</b>\n\n<pre>${safeLogs}</pre>`,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '⬅ Kembali', callback_data: backCallback },
          { text: '🏠 Menu', callback_data: 'v:menu' },
        ],
      ],
    },
  };
}

export function renderConfirmView(nonce: string, warningText: string): RenderedView {
  return {
    html: [
      '<b>⚠️ Konfirmasi Diperlukan</b>',
      '',
      escapeHtml(warningText),
      '',
      '<i>Konfirmasi berlaku 30 detik dan hanya dapat dipakai 1 kali.</i>',
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '✅ Ya, Jalankan', callback_data: `cfm:y:${nonce}` },
          { text: '❌ Batal', callback_data: `cfm:n:${nonce}` },
        ],
      ],
    },
  };
}
