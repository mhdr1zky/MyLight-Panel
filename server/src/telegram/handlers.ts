import crypto from 'crypto';
import { telegramBootStore, type TelegramControlLevel } from '../store/telegramBootStore';
import {
  getDeviceMetrics,
  getDockerLogs,
  getSavedDevice,
  getServerIpReport,
  getServiceLogs,
  getTopProcesses,
  getWebStatus,
  killDeviceProcess,
  listDevicesSummary,
  listDeviceServices,
  listDockerContainers,
  listSavedDevices,
  runDockerAction,
  runPowerAction,
  runServiceAction,
  runShellExec,
  setCpuGovernor,
  startWebOnDemand,
  stopWebNow,
} from './actions';
import {
  answerCallbackQuery,
  editHtmlMessage,
  escapeHtml,
  sendHtmlMessage,
  type TelegramBotCommand,
  type TelegramUpdateItem,
} from './api';
import {
  isCriticalService,
  renderConfirmView,
  renderDockerView,
  renderFleetView,
  renderLogsView,
  renderMainMenu,
  renderPowerView,
  renderServiceDetailView,
  renderServicesView,
  renderStatusView,
  renderTopView,
  renderWebPanelView,
  resolveCallbackPayload,
  type RenderedView,
} from './formatters';

export const TELEGRAM_BOT_COMMANDS: TelegramBotCommand[] = [
  { command: 'menu', description: 'Menu utama & tombol kontrol' },
  { command: 'status', description: 'Cek CPU, RAM, suhu & disk server aktif' },
  { command: 'fleet', description: 'Status semua server & pilih server aktif' },
  { command: 'ip', description: 'Info IP LAN, Tailscale, publik & URL panel' },
  { command: 'services', description: 'Daftar & kontrol service systemd' },
  { command: 'docker', description: 'Daftar & kontrol container Docker' },
  { command: 'power', description: 'Drop cache, NTP, restart net, reboot, shutdown' },
  { command: 'top', description: 'Top proses RAM/CPU & opsi stop proses' },
  { command: 'logs', description: 'Lihat log service (contoh: /logs nginx)' },
  { command: 'web', description: 'Status & nyalakan/matikan Web Panel on-demand' },
  { command: 'help', description: 'Panduan perintah MyLight Bot' },
];

export interface TelegramAuditEntry {
  timestamp: string;
  chatId: string;
  action: string;
  ok: boolean;
  detail?: string;
}

interface PendingConfirmation {
  nonce: string;
  chatId: string;
  messageId?: number;
  expiresAt: number;
  summary: string;
  execute: () => Promise<string>;
}

const CONFIRM_TTL_MS = 30_000;
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_ACTIONS = 12;
const AUDIT_MAX_ENTRIES = 20;
const RISKY_EXEC_PATTERN =
  /\b(rm\s|mkfs|dd\s|reboot|poweroff|shutdown|halt|killall|pkill|kill\s|ufw\s|iptables|systemctl\s+(stop|disable|mask)|docker\s+(rm|stop))\b|>\s*\/dev\//i;

const activeDeviceByChat = new Map<string, string>();
const pendingConfirmations = new Map<string, PendingConfirmation>();
const chatActionTimestamps = new Map<string, number[]>();
const chatInFlight = new Set<string>();
const auditLog: TelegramAuditEntry[] = [];
let lastUnauthorizedLogAt = 0;
let lastCommandAt: string | null = null;

function pruneConfirmations(now = Date.now()): void {
  for (const [nonce, cfm] of pendingConfirmations.entries()) {
    if (cfm.expiresAt <= now) {
      pendingConfirmations.delete(nonce);
    }
  }
}

function recordAudit(chatId: string, action: string, ok: boolean, detail?: string): void {
  const entry: TelegramAuditEntry = {
    timestamp: new Date().toISOString(),
    chatId,
    action,
    ok,
    detail,
  };
  auditLog.unshift(entry);
  if (auditLog.length > AUDIT_MAX_ENTRIES) {
    auditLog.length = AUDIT_MAX_ENTRIES;
  }
  console.log(
    `[MyLight Telegram] chat=${chatId} action="${action}" ok=${ok}${detail ? ` detail="${detail}"` : ''}`
  );
}

export function getTelegramAuditSummary(): {
  lastCommandAt: string | null;
  recentAuditCount: number;
  recentAudit: TelegramAuditEntry[];
} {
  return {
    lastCommandAt,
    recentAuditCount: auditLog.length,
    recentAudit: [...auditLog],
  };
}

export function resetTelegramHandlerStateForTests(): void {
  activeDeviceByChat.clear();
  pendingConfirmations.clear();
  chatActionTimestamps.clear();
  chatInFlight.clear();
  auditLog.length = 0;
  lastCommandAt = null;
}

function isRateLimited(chatId: string): boolean {
  const now = Date.now();
  const prev = (chatActionTimestamps.get(chatId) || []).filter(
    (ts) => now - ts < RATE_LIMIT_WINDOW_MS
  );
  if (prev.length >= RATE_LIMIT_MAX_ACTIONS) {
    chatActionTimestamps.set(chatId, prev);
    return true;
  }
  prev.push(now);
  chatActionTimestamps.set(chatId, prev);
  return false;
}

function resolveActiveDevice(chatId: string): { id: string; name: string; host: string } | null {
  const cfg = telegramBootStore.getRaw();
  const devices = listSavedDevices();
  if (devices.length === 0) return null;

  const preferredId = activeDeviceByChat.get(chatId);
  if (preferredId) {
    const found = devices.find((d) => d.id === preferredId);
    if (found) return { id: found.id, name: found.name, host: found.host };
  }

  if (cfg.defaultDeviceId) {
    const found = devices.find((d) => d.id === cfg.defaultDeviceId);
    if (found) return { id: found.id, name: found.name, host: found.host };
  }

  return { id: devices[0].id, name: devices[0].name, host: devices[0].host };
}

function canMutate(level: TelegramControlLevel): boolean {
  return level === 'standard' || level === 'admin';
}

async function replyView(
  token: string,
  chatId: string,
  view: RenderedView,
  editMessageId?: number
): Promise<number | undefined> {
  if (editMessageId) {
    try {
      await editHtmlMessage(token, chatId, editMessageId, view.html, view.replyMarkup);
      return editMessageId;
    } catch {
      // fallback to sending a new message if original cannot be edited
    }
  }
  const sent = await sendHtmlMessage(token, chatId, view.html, view.replyMarkup);
  return sent?.message_id;
}

async function createConfirmation(
  token: string,
  chatId: string,
  summary: string,
  execute: () => Promise<string>,
  editMessageId?: number
): Promise<void> {
  pruneConfirmations();
  const nonce = crypto.randomBytes(4).toString('hex');
  const view = renderConfirmView(nonce, summary);
  const messageId = await replyView(token, chatId, view, editMessageId);
  pendingConfirmations.set(nonce, {
    nonce,
    chatId,
    messageId,
    expiresAt: Date.now() + CONFIRM_TTL_MS,
    summary,
    execute,
  });
}

async function sendReadOnlyDenied(
  token: string,
  chatId: string,
  editMessageId?: number
): Promise<void> {
  const html =
    '🔒 <b>Mode Read-Only aktif.</b>\nAksi kontrol dinonaktifkan. Ubah level izin ke <b>Standard</b> atau <b>Admin</b> dari Web Panel atau <code>sudo mylight telegram level standard</code>.';
  await replyView(
    token,
    chatId,
    {
      html,
      replyMarkup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'v:menu' }]] },
    },
    editMessageId
  );
}

async function showMenu(
  token: string,
  chatId: string,
  level: TelegramControlLevel,
  editMessageId?: number
): Promise<void> {
  const dev = resolveActiveDevice(chatId);
  const view = renderMainMenu({
    activeDeviceName: dev?.name || null,
    activeDeviceHost: dev?.host || null,
    controlLevel: level,
    webStatus: getWebStatus(),
  });
  await replyView(token, chatId, view, editMessageId);
}

async function showStatus(
  token: string,
  chatId: string,
  editMessageId?: number
): Promise<void> {
  const dev = resolveActiveDevice(chatId);
  if (!dev) {
    await sendHtmlMessage(token, chatId, 'ℹ️ Belum ada server tersimpan di MyLight Panel.');
    return;
  }
  const metrics = await getDeviceMetrics(dev.id);
  const view = renderStatusView(dev.name, metrics);
  await replyView(token, chatId, view, editMessageId);
}

async function showFleet(
  token: string,
  chatId: string,
  editMessageId?: number
): Promise<void> {
  const dev = resolveActiveDevice(chatId);
  const summaries = await listDevicesSummary();
  const view = renderFleetView(summaries, dev?.id || null);
  await replyView(token, chatId, view, editMessageId);
}

async function showIp(
  token: string,
  chatId: string,
  editMessageId?: number
): Promise<void> {
  const report = await getServerIpReport();
  const view: RenderedView = {
    html: `<pre>${escapeHtml(report)}</pre>`,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🔄 Refresh', callback_data: 'v:ip' },
          { text: '🏠 Menu', callback_data: 'v:menu' },
        ],
      ],
    },
  };
  await replyView(token, chatId, view, editMessageId);
}

async function showServices(
  token: string,
  chatId: string,
  level: TelegramControlLevel,
  editMessageId?: number
): Promise<void> {
  const dev = resolveActiveDevice(chatId);
  if (!dev) {
    await sendHtmlMessage(token, chatId, 'ℹ️ Belum ada server tersimpan.');
    return;
  }
  const snap = await listDeviceServices(dev.id);
  await replyView(token, chatId, renderServicesView(dev.name, snap, canMutate(level)), editMessageId);
}

async function showDocker(
  token: string,
  chatId: string,
  level: TelegramControlLevel,
  editMessageId?: number
): Promise<void> {
  const dev = resolveActiveDevice(chatId);
  if (!dev) {
    await sendHtmlMessage(token, chatId, 'ℹ️ Belum ada server tersimpan.');
    return;
  }
  const snap = await listDockerContainers(dev.id);
  await replyView(token, chatId, renderDockerView(dev.name, snap, canMutate(level)), editMessageId);
}

async function showPower(
  token: string,
  chatId: string,
  level: TelegramControlLevel,
  editMessageId?: number
): Promise<void> {
  const dev = resolveActiveDevice(chatId);
  if (!dev) {
    await sendHtmlMessage(token, chatId, 'ℹ️ Belum ada server tersimpan.');
    return;
  }
  let govs: string[] = [];
  let curGov: string | null = null;
  try {
    const m = await getDeviceMetrics(dev.id);
    govs = m.cpu.availableGovernors || [];
    curGov = m.cpu.governor;
  } catch {
    // ignore metrics failure when displaying power menu
  }
  await replyView(
    token,
    chatId,
    renderPowerView(dev.name, canMutate(level), govs, curGov),
    editMessageId
  );
}

async function showTop(
  token: string,
  chatId: string,
  level: TelegramControlLevel,
  sort: 'mem' | 'cpu',
  editMessageId?: number
): Promise<void> {
  const dev = resolveActiveDevice(chatId);
  if (!dev) {
    await sendHtmlMessage(token, chatId, 'ℹ️ Belum ada server tersimpan.');
    return;
  }
  const procs = await getTopProcesses(dev.id, sort, 10);
  await replyView(
    token,
    chatId,
    renderTopView(dev.name, sort, procs, canMutate(level)),
    editMessageId
  );
}

async function showWeb(
  token: string,
  chatId: string,
  level: TelegramControlLevel,
  editMessageId?: number
): Promise<void> {
  await replyView(token, chatId, renderWebPanelView(getWebStatus(), canMutate(level)), editMessageId);
}

async function handleWebStart(
  token: string,
  chatId: string,
  minutes: number | null,
  level: TelegramControlLevel,
  editMessageId?: number
): Promise<void> {
  if (!canMutate(level)) {
    await sendReadOnlyDenied(token, chatId, editMessageId);
    return;
  }
  const isUnlimited = minutes === null || minutes <= 0;
  const clamped = isUnlimited ? null : Math.max(1, Math.min(240, Math.floor(minutes)));
  const status = await startWebOnDemand(clamped, (stoppedAfterMin) => {
    void sendHtmlMessage(
      token,
      chatId,
      `🔒 Web Panel otomatis dimatikan setelah <b>${stoppedAfterMin} menit</b> untuk menghemat RAM.`
    ).catch(() => undefined);
  });
  recordAudit(chatId, isUnlimited ? 'web:on:unlimited' : `web:on:${clamped}m`, true);
  await replyView(token, chatId, renderWebPanelView(status, true), editMessageId);
}

async function handleCommandMessage(
  token: string,
  chatId: string,
  text: string,
  level: TelegramControlLevel,
  allowShellExec: boolean
): Promise<void> {
  const trimmed = text.trim();
  const match = /^\/([a-zA-Z0-9_]+)(?:@\S+)?(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) {
    await showMenu(token, chatId, level);
    return;
  }

  const cmd = match[1].toLowerCase();
  const arg = (match[2] || '').trim();

  switch (cmd) {
    case 'start':
    case 'menu':
    case 'help':
      await showMenu(token, chatId, level);
      return;
    case 'status':
    case 's':
      await showStatus(token, chatId);
      return;
    case 'fleet':
      await showFleet(token, chatId);
      return;
    case 'ip':
      await showIp(token, chatId);
      return;
    case 'services':
    case 'svc':
      await showServices(token, chatId, level);
      return;
    case 'docker':
      await showDocker(token, chatId, level);
      return;
    case 'power':
      await showPower(token, chatId, level);
      return;
    case 'top': {
      const sort = arg.toLowerCase() === 'cpu' ? 'cpu' : 'mem';
      await showTop(token, chatId, level, sort);
      return;
    }
    case 'logs': {
      const dev = resolveActiveDevice(chatId);
      if (!dev) {
        await sendHtmlMessage(token, chatId, 'ℹ️ Belum ada server tersimpan.');
        return;
      }
      if (!arg) {
        await sendHtmlMessage(token, chatId, 'Gunakan: <code>/logs &lt;nama-service&gt;</code>\nContoh: <code>/logs nginx</code>');
        return;
      }
      const unit = arg.split(/\s+/)[0];
      const res = await getServiceLogs(dev.id, unit, 35);
      await replyView(token, chatId, renderLogsView(`Log ${res.unit} (${dev.name})`, res.logs, 'v:svc'));
      return;
    }
    case 'web': {
      if (!arg) {
        await showWeb(token, chatId, level);
        return;
      }
      const parts = arg.toLowerCase().split(/\s+/);
      if (parts[0] === 'on') {
        const durArg = (parts[1] || '15').trim();
        if (
          durArg === '0' ||
          durArg === '0m' ||
          durArg === 'stay' ||
          durArg === 'always' ||
          durArg === 'forever' ||
          durArg === 'unlimited' ||
          durArg === 'none'
        ) {
          await handleWebStart(token, chatId, null, level);
          return;
        }
        const minMatch = /^(\d+)m?$/.exec(durArg);
        const minutes = minMatch ? Number(minMatch[1]) : 15;
        await handleWebStart(token, chatId, minutes, level);
        return;
      }
      if (parts[0] === 'off') {
        if (!canMutate(level)) {
          await sendReadOnlyDenied(token, chatId);
          return;
        }
        await createConfirmation(
          token,
          chatId,
          'Matikan Web Panel sekarang? Port HTTP akan langsung ditutup.',
          async () => {
            await stopWebNow();
            recordAudit(chatId, 'web:off', true);
            return '🔒 Web Panel telah dimatikan (port HTTP ditutup).';
          }
        );
        return;
      }
      await sendHtmlMessage(
        token,
        chatId,
        'Gunakan: <code>/web</code>, <code>/web on 15m</code>, <code>/web on stay</code> (tanpa batas), atau <code>/web off</code>.'
      );
      return;
    }
    case 'exec': {
      if (level !== 'admin' || !allowShellExec) {
        recordAudit(chatId, 'exec:denied', false, `level=${level} allowShellExec=${allowShellExec}`);
        await sendHtmlMessage(
          token,
          chatId,
          '🔒 Perintah <code>/exec</code> dinonaktifkan.\nAktifkan level <b>Admin</b> dan opsi <b>Izinkan /exec</b> secara eksplisit di Web Panel atau via <code>sudo mylight telegram level admin && sudo mylight telegram exec on</code>.'
        );
        return;
      }
      const dev = resolveActiveDevice(chatId);
      if (!dev) {
        await sendHtmlMessage(token, chatId, 'ℹ️ Belum ada server tersimpan.');
        return;
      }
      if (!arg) {
        await sendHtmlMessage(token, chatId, 'Gunakan: <code>/exec &lt;perintah&gt;</code>');
        return;
      }
      const runExec = async () => {
        const res = await runShellExec(dev.id, arg);
        recordAudit(chatId, `exec:${arg.slice(0, 80)}`, res.code === 0, `code=${res.code}`);
        return `💻 <b>${escapeHtml(dev.name)}</b> (exit <code>${res.code}</code>)\n<pre>${escapeHtml(res.output)}</pre>`;
      };
      if (RISKY_EXEC_PATTERN.test(arg)) {
        await createConfirmation(
          token,
          chatId,
          `Jalankan perintah sensitif di ${dev.name}?\n${arg}`,
          runExec
        );
      } else {
        const outHtml = await runExec();
        await sendHtmlMessage(token, chatId, outHtml);
      }
      return;
    }
    default:
      await sendHtmlMessage(
        token,
        chatId,
        `Perintah <code>/${escapeHtml(cmd)}</code> tidak dikenal. Ketik <code>/menu</code> untuk melihat daftar tombol.`
      );
  }
}

async function handleCallbackAction(
  token: string,
  chatId: string,
  callbackId: string,
  rawData: string,
  messageId: number | undefined,
  level: TelegramControlLevel
): Promise<void> {
  // Handle confirmation buttons directly before token registry lookup
  if (rawData.startsWith('cfm:')) {
    pruneConfirmations();
    const [, choice, nonce] = rawData.split(':');
    const cfm = pendingConfirmations.get(nonce);
    if (!cfm || cfm.chatId !== chatId || (cfm.messageId && messageId && cfm.messageId !== messageId)) {
      await answerCallbackQuery(token, callbackId, 'Konfirmasi sudah kedaluwarsa atau sudah dipakai.', true);
      return;
    }
    pendingConfirmations.delete(nonce);

    if (choice === 'n') {
      await answerCallbackQuery(token, callbackId, 'Dibatalkan.');
      await replyView(
        token,
        chatId,
        {
          html: `❌ <b>Aksi dibatalkan:</b> ${escapeHtml(cfm.summary)}`,
          replyMarkup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'v:menu' }]] },
        },
        messageId
      );
      return;
    }

    if (choice === 'y') {
      await answerCallbackQuery(token, callbackId, 'Menjalankan...');
      try {
        const resultText = await cfm.execute();
        await replyView(
          token,
          chatId,
          {
            html: resultText,
            replyMarkup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'v:menu' }]] },
          },
          messageId
        );
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Gagal menjalankan aksi';
        await replyView(
          token,
          chatId,
          {
            html: `❌ <b>Gagal:</b> ${escapeHtml(errMsg)}`,
            replyMarkup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'v:menu' }]] },
          },
          messageId
        );
      }
      return;
    }
  }

  const data = resolveCallbackPayload(rawData);
  if (!data) {
    await answerCallbackQuery(token, callbackId, 'Tombol sudah kedaluwarsa. Muat ulang menu.', true);
    return;
  }

  await answerCallbackQuery(token, callbackId);

  if (data === 'v:menu') return showMenu(token, chatId, level, messageId);
  if (data === 'v:status') return showStatus(token, chatId, messageId);
  if (data === 'v:fleet') return showFleet(token, chatId, messageId);
  if (data === 'v:ip') return showIp(token, chatId, messageId);
  if (data === 'v:svc') return showServices(token, chatId, level, messageId);
  if (data === 'v:docker') return showDocker(token, chatId, level, messageId);
  if (data === 'v:power') return showPower(token, chatId, level, messageId);
  if (data === 'v:top:mem') return showTop(token, chatId, level, 'mem', messageId);
  if (data === 'v:top:cpu') return showTop(token, chatId, level, 'cpu', messageId);
  if (data === 'v:web') return showWeb(token, chatId, level, messageId);

  if (data.startsWith('sel:')) {
    const devId = data.slice(4);
    const dev = getSavedDevice(devId);
    if (!dev) {
      await sendHtmlMessage(token, chatId, 'ℹ️ Server tidak ditemukan.');
      return;
    }
    activeDeviceByChat.set(chatId, dev.id);
    await showStatus(token, chatId, messageId);
    return;
  }

  if (data.startsWith('svcd:')) {
    const dev = resolveActiveDevice(chatId);
    if (!dev) return;
    const unit = data.slice(5);
    const snap = await listDeviceServices(dev.id);
    const found = snap.items.find((s) => s.unit === unit);
    await replyView(
      token,
      chatId,
      renderServiceDetailView(dev.name, unit, found?.active || 'unknown', canMutate(level)),
      messageId
    );
    return;
  }

  if (data.startsWith('svcl:')) {
    const dev = resolveActiveDevice(chatId);
    if (!dev) return;
    const unit = data.slice(5);
    const res = await getServiceLogs(dev.id, unit, 35);
    await replyView(
      token,
      chatId,
      renderLogsView(`Log ${res.unit} (${dev.name})`, res.logs, 'v:svc'),
      messageId
    );
    return;
  }

  if (data.startsWith('svca:')) {
    if (!canMutate(level)) return sendReadOnlyDenied(token, chatId, messageId);
    const dev = resolveActiveDevice(chatId);
    if (!dev) return;
    const rest = data.slice(5);
    const colonIdx = rest.indexOf(':');
    const action = rest.slice(0, colonIdx);
    const unit = rest.slice(colonIdx + 1);

    const execSvc = async () => {
      const res = await runServiceAction(dev.id, unit, action);
      recordAudit(chatId, `service:${action}:${unit}@${dev.name}`, true, `active=${res.active}`);
      return `✅ Service <code>${escapeHtml(res.unit)}</code> → <b>${escapeHtml(action)}</b> (status: <b>${escapeHtml(res.active)}</b>)`;
    };

    if (action === 'stop' || action === 'disable') {
      const warnPrefix = isCriticalService(unit) ? 'SERVICE KRITIS! ' : '';
      await createConfirmation(
        token,
        chatId,
        `${warnPrefix}Jalankan "${action}" pada service ${unit} di ${dev.name}?`,
        execSvc,
        messageId
      );
      return;
    }

    const out = await execSvc();
    await replyView(
      token,
      chatId,
      {
        html: out,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '⬅ Services', callback_data: 'v:svc' },
              { text: '🏠 Menu', callback_data: 'v:menu' },
            ],
          ],
        },
      },
      messageId
    );
    return;
  }

  if (data.startsWith('dkl:')) {
    const dev = resolveActiveDevice(chatId);
    if (!dev) return;
    const ref = data.slice(4);
    const res = await getDockerLogs(dev.id, ref, 35);
    await replyView(
      token,
      chatId,
      renderLogsView(`Docker Log ${res.ref} (${dev.name})`, res.logs, 'v:docker'),
      messageId
    );
    return;
  }

  if (data.startsWith('dka:')) {
    if (!canMutate(level)) return sendReadOnlyDenied(token, chatId, messageId);
    const dev = resolveActiveDevice(chatId);
    if (!dev) return;
    const rest = data.slice(4);
    const colonIdx = rest.indexOf(':');
    const action = rest.slice(0, colonIdx);
    const ref = rest.slice(colonIdx + 1);

    const execDocker = async () => {
      await runDockerAction(dev.id, ref, action);
      recordAudit(chatId, `docker:${action}:${ref}@${dev.name}`, true);
      return `✅ Container <code>${escapeHtml(ref)}</code> → <b>${escapeHtml(action)}</b> berhasil.`;
    };

    if (action === 'stop' || action === 'remove') {
      await createConfirmation(
        token,
        chatId,
        `Jalankan "${action}" pada container Docker ${ref} di ${dev.name}?`,
        execDocker,
        messageId
      );
      return;
    }

    const out = await execDocker();
    await replyView(
      token,
      chatId,
      {
        html: out,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '⬅ Docker', callback_data: 'v:docker' },
              { text: '🏠 Menu', callback_data: 'v:menu' },
            ],
          ],
        },
      },
      messageId
    );
    return;
  }

  if (data.startsWith('pwr:')) {
    if (!canMutate(level)) return sendReadOnlyDenied(token, chatId, messageId);
    const dev = resolveActiveDevice(chatId);
    if (!dev) return;
    const action = data.slice(4);

    const execPower = async () => {
      const res = await runPowerAction(dev.id, action);
      recordAudit(chatId, `power:${action}@${dev.name}`, true);
      return `✅ Aksi <b>${escapeHtml(action)}</b> di <b>${escapeHtml(dev.name)}</b> dikirim.\n<i>${escapeHtml(res.output)}</i>`;
    };

    if (action === 'reboot' || action === 'shutdown' || action === 'restart_network') {
      await createConfirmation(
        token,
        chatId,
        `Jalankan "${action.toUpperCase()}" pada server ${dev.name} (${dev.host})? Koneksi sementara akan terputus.`,
        execPower,
        messageId
      );
      return;
    }

    const out = await execPower();
    await replyView(
      token,
      chatId,
      {
        html: out,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '⬅ Power', callback_data: 'v:power' },
              { text: '🏠 Menu', callback_data: 'v:menu' },
            ],
          ],
        },
      },
      messageId
    );
    return;
  }

  if (data.startsWith('gov:')) {
    if (!canMutate(level)) return sendReadOnlyDenied(token, chatId, messageId);
    const dev = resolveActiveDevice(chatId);
    if (!dev) return;
    const gov = data.slice(4);
    const res = await setCpuGovernor(dev.id, gov);
    recordAudit(chatId, `governor:${res.governor}@${dev.name}`, true);
    await replyView(
      token,
      chatId,
      {
        html: `✅ CPU Governor <b>${escapeHtml(dev.name)}</b> diubah ke <code>${escapeHtml(res.governor)}</code>.`,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '⬅ Power', callback_data: 'v:power' },
              { text: '🏠 Menu', callback_data: 'v:menu' },
            ],
          ],
        },
      },
      messageId
    );
    return;
  }

  if (data.startsWith('kill:')) {
    if (!canMutate(level)) return sendReadOnlyDenied(token, chatId, messageId);
    const dev = resolveActiveDevice(chatId);
    if (!dev) return;
    const [, pidStr, comm = ''] = data.split(':');
    const pid = Number(pidStr);
    await createConfirmation(
      token,
      chatId,
      `Hentikan proses ${comm || 'PID'} (PID ${pid}) di ${dev.name} dengan SIGTERM?`,
      async () => {
        const res = await killDeviceProcess(dev.id, pid, 'SIGTERM');
        recordAudit(chatId, `kill:${res.pid}:${res.comm}@${dev.name}`, true);
        return `✅ Proses <b>${escapeHtml(res.comm)}</b> (PID <code>${res.pid}</code>) dihentikan.`;
      },
      messageId
    );
    return;
  }

  if (data.startsWith('web:on:')) {
    const rawMin = Number(data.slice(7));
    const minutes = Number.isFinite(rawMin) && rawMin > 0 ? rawMin : rawMin === 0 ? null : 15;
    await handleWebStart(token, chatId, minutes, level, messageId);
    return;
  }

  if (data === 'web:off') {
    if (!canMutate(level)) return sendReadOnlyDenied(token, chatId, messageId);
    await createConfirmation(
      token,
      chatId,
      'Matikan Web Panel sekarang? Port HTTP akan langsung ditutup.',
      async () => {
        await stopWebNow();
        recordAudit(chatId, 'web:off', true);
        return '🔒 Web Panel telah dimatikan (port HTTP ditutup).';
      },
      messageId
    );
  }
}

export async function handleTelegramUpdate(
  token: string,
  update: TelegramUpdateItem,
  startedAtSec: number
): Promise<void> {
  const cfg = telegramBootStore.getRaw();
  if (!cfg.controlEnabled || !cfg.enabled) return;

  const level: TelegramControlLevel = cfg.controlLevel || 'standard';
  const allowShellExec = Boolean(cfg.allowShellExec);

  const msg = update.message;
  const cb = update.callback_query;

  const rawChatId = msg?.chat?.id ?? cb?.message?.chat?.id ?? cb?.from?.id;
  if (rawChatId === undefined || rawChatId === null) return;
  const chatId = String(rawChatId);

  // Strict Chat ID Whitelist — silent drop for unauthorized users
  if (!telegramBootStore.isChatAllowed(cfg, chatId)) {
    const now = Date.now();
    if (now - lastUnauthorizedLogAt > 60_000) {
      lastUnauthorizedLogAt = now;
      console.warn(`[MyLight Telegram] Ignored update from unauthorized chatId=${chatId}`);
    }
    return;
  }

  // Stale update guard for text messages (prevents executing old /reboot after downtime)
  if (msg) {
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof msg.date === 'number') {
      if (msg.date < startedAtSec - 5 || nowSec - msg.date > 60) {
        return;
      }
    }
  }

  if (isRateLimited(chatId)) {
    if (cb) {
      await answerCallbackQuery(token, cb.id, 'Terlalu cepat. Tunggu sebentar.', true);
    }
    return;
  }

  const lockKey = chatId;
  if (chatInFlight.has(lockKey)) {
    if (cb) {
      await answerCallbackQuery(token, cb.id, 'Perintah sebelumnya masih diproses...', false);
    }
    return;
  }

  chatInFlight.add(lockKey);
  lastCommandAt = new Date().toISOString();

  try {
    if (cb && cb.data) {
      await handleCallbackAction(token, chatId, cb.id, cb.data, cb.message?.message_id, level);
    } else if (msg?.text) {
      await handleCommandMessage(token, chatId, msg.text, level, allowShellExec);
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    recordAudit(chatId, msg?.text?.slice(0, 60) || cb?.data?.slice(0, 40) || 'update', false, errMsg);
    try {
      await sendHtmlMessage(token, chatId, `❌ <b>Error:</b> ${escapeHtml(errMsg)}`);
    } catch {
      // ignore send failure
    }
  } finally {
    chatInFlight.delete(lockKey);
  }
}
