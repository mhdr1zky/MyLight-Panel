import crypto from 'crypto';
import os from 'os';
import { getActiveGateCode } from '../auth';
import {
  type TelegramBootIpsSnapshot,
  type TelegramBootReason,
  telegramBootStore,
} from '../store/telegramBootStore';
import { getConfiguredBasePath } from '../utils/basePath';
import { getSuggestedPanelUrls } from '../utils/panelSettings';

const BOT_TOKEN_REGEX = /^\d+:[A-Za-z0-9_-]{20,}$/;
const CHAT_ID_REGEX = /^(?:-?\d{5,20}|@[A-Za-z0-9_]{5,})$/;
const IP_TEXT_REGEX = /^[0-9a-fA-F.:]+$/;
const TAILSCALE_IFACE_REGEX = /^(tailscale|ts|utun)/i;
const VIRTUAL_IFACE_REGEX = /^(docker|br-|veth|virbr|cni|flannel|kube|podman|lo)/i;

const PUBLIC_IP_ENDPOINTS = [
  'https://api.ipify.org?format=text',
  'https://ifconfig.me/ip',
  'https://ipv4.icanhazip.com',
];

const IP_CACHE_TTL_MS = 15_000;
const LOGIN_TTL_MS = 5 * 60_000;

export interface ServerIpsStatus extends TelegramBootIpsSnapshot {
  internetOnline: boolean;
  hostname: string;
  checkedAt: string;
}

export interface PendingLoginPublic {
  sessionId: string;
  botUsername: string;
  botFirstName: string;
  pairCode: string;
  deepLink: string;
  expiresAt: string;
}

export interface TelegramBootPublicStatus {
  enabled: boolean;
  notifyOnIpChange: boolean;
  connected: boolean;
  hasBotToken: boolean;
  botUsername: string;
  botFirstName: string;
  chatId: string;
  accountName: string;
  accountUsername: string;
  connectedAt: string | null;
  lastSentAt: string | null;
  lastSentReason: TelegramBootReason | null;
  lastSentIps: TelegramBootIpsSnapshot | null;
  lastError: string | null;
  hostname: string;
  internetOnline: boolean;
  currentIps: TelegramBootIpsSnapshot;
  panelUrls: string[];
  bootNotifiedThisRun: boolean;
  pendingLogin: PendingLoginPublic | null;
  updatedAt: string;
}

interface PendingLoginSession {
  sessionId: string;
  botToken: string;
  botUsername: string;
  botFirstName: string;
  pairCode: string;
  offset: number;
  createdAt: number;
  expiresAt: number;
}

interface TelegramMeResponse {
  id: number;
  username?: string;
  first_name?: string;
}

interface TelegramUpdateItem {
  update_id: number;
  message?: {
    date?: number;
    text?: string;
    chat: {
      id: number;
      type?: string;
      title?: string;
      username?: string;
    };
    from?: {
      first_name?: string;
      last_name?: string;
      username?: string;
    };
  };
}

let cachedIps: { expiresAt: number; data: ServerIpsStatus } | null = null;
let pendingLogin: PendingLoginSession | null = null;

// Runtime boot & connectivity monitor state
let monitorStarted = false;
let monitorTicking = false;
let monitorTimer: NodeJS.Timeout | null = null;
let bootNotified = false;
let wasOnline: boolean | null = null;
let lastKnownSignature: string | null = null;
let bootRetryCount = 0;

function isTailscaleIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function ipSignature(ips: TelegramBootIpsSnapshot): string {
  const local = [...ips.local].sort().join(',');
  const tailscale = [...ips.tailscale].sort().join(',');
  return `${local}|${tailscale}|${ips.publicIp || ''}`;
}

function readLocalNetworkIps(): { local: string[]; tailscale: string[] } {
  const interfaces = os.networkInterfaces();
  const tailscaleSet = new Set<string>();
  const filteredLocalSet = new Set<string>();
  const fallbackLocalSet = new Set<string>();

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal || !entry.address) continue;
      const ip = entry.address.trim();
      if (TAILSCALE_IFACE_REGEX.test(name) || isTailscaleIp(ip)) {
        tailscaleSet.add(ip);
        continue;
      }
      fallbackLocalSet.add(ip);
      if (!VIRTUAL_IFACE_REGEX.test(name)) {
        filteredLocalSet.add(ip);
      }
    }
  }

  const localList =
    filteredLocalSet.size > 0 ? Array.from(filteredLocalSet) : Array.from(fallbackLocalSet);

  return {
    local: localList,
    tailscale: Array.from(tailscaleSet),
  };
}

async function fetchPublicIp(): Promise<string | null> {
  for (const endpoint of PUBLIC_IP_ENDPOINTS) {
    try {
      const resp = await fetch(endpoint, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
        headers: { 'User-Agent': 'MyLight-Panel/1.0' },
      });
      if (!resp.ok) continue;
      const text = (await resp.text()).trim();
      if (text.length >= 7 && text.length <= 45 && IP_TEXT_REGEX.test(text)) {
        return text;
      }
    } catch {
      // try next endpoint
    }
  }
  return null;
}

async function checkTelegramReachable(): Promise<boolean> {
  try {
    await fetch('https://api.telegram.org', {
      method: 'HEAD',
      signal: AbortSignal.timeout(5000),
    });
    return true;
  } catch {
    return false;
  }
}

export async function collectServerIps(force = false): Promise<ServerIpsStatus> {
  const now = Date.now();
  if (!force && cachedIps && cachedIps.expiresAt > now) {
    return cachedIps.data;
  }

  const { local, tailscale } = readLocalNetworkIps();
  const publicIp = await fetchPublicIp();
  const internetOnline = publicIp !== null ? true : await checkTelegramReachable();

  const data: ServerIpsStatus = {
    local,
    tailscale,
    publicIp,
    internetOnline,
    hostname: os.hostname() || 'localhost',
    checkedAt: new Date().toISOString(),
  };

  cachedIps = {
    expiresAt: now + IP_CACHE_TTL_MS,
    data,
  };
  return data;
}

function getPanelUrls(): string[] {
  const port = Number(process.env.PORT) || 4100;
  const host = process.env.HOST || '127.0.0.1';
  const gateCode = getActiveGateCode();
  const basePath = getConfiguredBasePath();
  return getSuggestedPanelUrls(port, host, gateCode, basePath);
}

function buildIpMessage(reason: TelegramBootReason, ips: ServerIpsStatus): string {
  const headerMap: Record<TelegramBootReason, string> = {
    boot: '🟢 Server Hidup & Terhubung Internet',
    reconnect: '🔄 Internet Terhubung Kembali',
    ip_change: '📡 Alamat IP Server Berubah',
    manual: '📍 Status IP Server Saat Ini',
  };

  const lines: string[] = [
    headerMap[reason],
    '',
    `🖥 Host: ${ips.hostname}`,
    `🌐 IP LAN: ${ips.local.length > 0 ? ips.local.join(', ') : '-'}`,
  ];

  if (ips.tailscale.length > 0) {
    lines.push(`🔒 Tailscale: ${ips.tailscale.join(', ')}`);
  }

  lines.push(`🌍 IP Publik: ${ips.publicIp || 'Tidak terdeteksi'}`);

  const urls = getPanelUrls().slice(0, 2);
  if (urls.length > 0) {
    lines.push(`🔗 Panel: ${urls.join(' | ')}`);
  }

  lines.push(`⏱ Waktu: ${new Date().toLocaleString('id-ID')}`);
  return lines.join('\n');
}

async function telegramApiRequest<T>(
  token: string,
  method: string,
  body?: Record<string, unknown>,
  timeoutMs = 10_000
): Promise<T> {
  const url = `https://api.telegram.org/bot${token}/${method}`;
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(
      `Tidak dapat terhubung ke server Telegram: ${
        err instanceof Error ? err.message : 'jaringan error'
      }`
    );
  }

  const json = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    result?: T;
    description?: string;
    error_code?: number;
  };

  if (resp.status === 409 || /webhook/i.test(json.description || '')) {
    throw new Error(
      'Bot sedang menggunakan webhook aktif. Nonaktifkan webhook atau buat bot baru di @BotFather.'
    );
  }

  if (!resp.ok || !json.ok) {
    if (resp.status === 401) {
      throw new Error('Bot Token Telegram tidak valid. Periksa kembali token dari @BotFather.');
    }
    throw new Error(json.description || `Telegram API error (HTTP ${resp.status})`);
  }

  return json.result as T;
}

function getPendingPublic(): PendingLoginPublic | null {
  if (!pendingLogin) return null;
  if (Date.now() > pendingLogin.expiresAt) {
    pendingLogin = null;
    return null;
  }
  return {
    sessionId: pendingLogin.sessionId,
    botUsername: pendingLogin.botUsername,
    botFirstName: pendingLogin.botFirstName,
    pairCode: pendingLogin.pairCode,
    deepLink: `https://t.me/${pendingLogin.botUsername}?start=${pendingLogin.pairCode}`,
    expiresAt: new Date(pendingLogin.expiresAt).toISOString(),
  };
}

export async function getTelegramBootPublicStatus(
  forceIpRefresh = false
): Promise<TelegramBootPublicStatus> {
  const cfg = telegramBootStore.getRaw();
  const ips = await collectServerIps(forceIpRefresh);
  const connected = telegramBootStore.isConnected(cfg);

  return {
    enabled: cfg.enabled,
    notifyOnIpChange: cfg.notifyOnIpChange,
    connected,
    hasBotToken: Boolean(cfg.encryptedBotToken),
    botUsername: cfg.botUsername || '',
    botFirstName: cfg.botFirstName || '',
    chatId: cfg.chatId || '',
    accountName: cfg.accountName || '',
    accountUsername: cfg.accountUsername || '',
    connectedAt: cfg.connectedAt || null,
    lastSentAt: cfg.lastSentAt || null,
    lastSentReason: cfg.lastSentReason || null,
    lastSentIps: cfg.lastSentIps || null,
    lastError: cfg.lastError || null,
    hostname: ips.hostname,
    internetOnline: ips.internetOnline,
    currentIps: {
      local: ips.local,
      tailscale: ips.tailscale,
      publicIp: ips.publicIp,
    },
    panelUrls: getPanelUrls(),
    bootNotifiedThisRun: bootNotified,
    pendingLogin: getPendingPublic(),
    updatedAt: cfg.updatedAt,
  };
}

export async function startTelegramLogin(rawToken: unknown): Promise<PendingLoginPublic> {
  const token = String(rawToken || '').trim();
  if (!BOT_TOKEN_REGEX.test(token)) {
    throw new Error(
      'Format Bot Token tidak valid. Ambil token dari @BotFather (contoh: 123456789:AAH...).'
    );
  }

  const me = await telegramApiRequest<TelegramMeResponse>(token, 'getMe');
  if (!me?.username) {
    throw new Error('Bot Telegram tidak memiliki username yang valid.');
  }

  const updates = await telegramApiRequest<TelegramUpdateItem[]>(token, 'getUpdates', {
    offset: -1,
    limit: 1,
    timeout: 0,
  });
  const lastUpdateId =
    Array.isArray(updates) && updates.length > 0
      ? updates[updates.length - 1].update_id
      : -1;
  const offset = lastUpdateId >= 0 ? lastUpdateId + 1 : 0;

  const now = Date.now();
  const pairCode = `ml_${crypto.randomBytes(5).toString('hex')}`;
  const sessionId = crypto.randomUUID();

  pendingLogin = {
    sessionId,
    botToken: token,
    botUsername: me.username,
    botFirstName: me.first_name || me.username,
    pairCode,
    offset,
    createdAt: now,
    expiresAt: now + LOGIN_TTL_MS,
  };

  return getPendingPublic() as PendingLoginPublic;
}

export async function pollTelegramLogin(
  rawSessionId: unknown
): Promise<
  | { status: 'expired' }
  | { status: 'pending'; expiresAt: string }
  | { status: 'connected'; data: TelegramBootPublicStatus }
> {
  const sessionId = String(rawSessionId || '').trim();
  if (!pendingLogin || !sessionId || pendingLogin.sessionId !== sessionId) {
    return { status: 'expired' };
  }
  if (Date.now() > pendingLogin.expiresAt) {
    pendingLogin = null;
    return { status: 'expired' };
  }

  const session = pendingLogin;
  const updates = await telegramApiRequest<TelegramUpdateItem[]>(
    session.botToken,
    'getUpdates',
    {
      offset: session.offset,
      limit: 20,
      timeout: 0,
    }
  );

  if (Array.isArray(updates) && updates.length > 0) {
    const maxId = Math.max(...updates.map((u) => u.update_id));
    if (pendingLogin && pendingLogin.sessionId === session.sessionId) {
      pendingLogin.offset = maxId + 1;
    }

    const expectedCode = session.pairCode.toLowerCase();
    const matched = updates.find((u) => {
      const msg = u.message;
      if (!msg?.text) return false;
      const text = msg.text.trim();
      const codeMatch = /^\/start(?:@\S+)?\s+(\S+)/i.exec(text);
      if (codeMatch && codeMatch[1].toLowerCase() === expectedCode) {
        return true;
      }
      if (
        msg.chat.type === 'private' &&
        /^\/start(?:@\S+)?$/i.test(text) &&
        typeof msg.date === 'number' &&
        msg.date * 1000 >= session.createdAt - 10_000
      ) {
        return true;
      }
      return false;
    });

    if (matched?.message) {
      const msg = matched.message;
      const chatId = String(msg.chat.id);
      const accountName =
        [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ').trim() ||
        msg.chat.title ||
        msg.chat.username ||
        'Telegram User';
      const accountUsername = msg.from?.username || msg.chat.username || '';

      telegramBootStore.saveConnection({
        botToken: session.botToken,
        botUsername: session.botUsername,
        botFirstName: session.botFirstName,
        chatId,
        accountName,
        accountUsername,
        enabled: true,
        notifyOnIpChange: true,
      });
      pendingLogin = null;

      const ips = await collectServerIps(true);
      const welcomeText = `✅ MyLight Panel terhubung!\n\n${buildIpMessage('manual', ips)}`;
      try {
        await telegramApiRequest(session.botToken, 'sendMessage', {
          chat_id: chatId,
          text: welcomeText,
          disable_web_page_preview: true,
        });
        telegramBootStore.recordDelivery('manual', {
          local: ips.local,
          tailscale: ips.tailscale,
          publicIp: ips.publicIp,
        });
      } catch (err) {
        telegramBootStore.recordError(
          err instanceof Error ? err.message : 'Gagal mengirim pesan konfirmasi'
        );
      }

      bootNotified = true;
      wasOnline = ips.internetOnline;
      lastKnownSignature = ipSignature(ips);

      return {
        status: 'connected',
        data: await getTelegramBootPublicStatus(false),
      };
    }
  }

  return {
    status: 'pending',
    expiresAt: new Date(session.expiresAt).toISOString(),
  };
}

export function cancelTelegramLogin(): void {
  pendingLogin = null;
}

export async function connectTelegramManual(
  rawToken: unknown,
  rawChatId: unknown
): Promise<TelegramBootPublicStatus> {
  const existing = telegramBootStore.getRaw();
  const tokenInput = String(rawToken || '').trim();
  const token = tokenInput || telegramBootStore.getBotToken(existing) || '';
  const chatId = String(rawChatId || '').trim();

  if (!BOT_TOKEN_REGEX.test(token)) {
    throw new Error(
      'Format Bot Token tidak valid. Ambil token dari @BotFather (contoh: 123456789:AAH...).'
    );
  }
  if (!CHAT_ID_REGEX.test(chatId)) {
    throw new Error('Format Chat ID tidak valid. Gunakan angka Chat ID atau @username channel.');
  }

  const me = await telegramApiRequest<TelegramMeResponse>(token, 'getMe');
  const ips = await collectServerIps(true);
  const welcomeText = `✅ MyLight Panel terhubung!\n\n${buildIpMessage('manual', ips)}`;

  await telegramApiRequest(token, 'sendMessage', {
    chat_id: chatId,
    text: welcomeText,
    disable_web_page_preview: true,
  });

  telegramBootStore.saveConnection({
    botToken: token,
    botUsername: me.username || '',
    botFirstName: me.first_name || me.username || 'Telegram Bot',
    chatId,
    accountName: `Chat ${chatId}`,
    accountUsername: chatId.startsWith('@') ? chatId.slice(1) : '',
    enabled: true,
    notifyOnIpChange: existing.notifyOnIpChange,
  });
  telegramBootStore.recordDelivery('manual', {
    local: ips.local,
    tailscale: ips.tailscale,
    publicIp: ips.publicIp,
  });

  pendingLogin = null;
  bootNotified = true;
  wasOnline = ips.internetOnline;
  lastKnownSignature = ipSignature(ips);

  return getTelegramBootPublicStatus(false);
}

async function sendIpReport(reason: TelegramBootReason, ips: ServerIpsStatus): Promise<boolean> {
  const cfg = telegramBootStore.getRaw();
  const token = telegramBootStore.getBotToken(cfg);
  const chatId = cfg.chatId?.trim();
  if (!token || !chatId) {
    throw new Error('Telegram belum terhubung.');
  }

  const text = buildIpMessage(reason, ips);
  await telegramApiRequest(token, 'sendMessage', {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
  });

  telegramBootStore.recordDelivery(reason, {
    local: ips.local,
    tailscale: ips.tailscale,
    publicIp: ips.publicIp,
  });
  return true;
}

export async function sendIpNotificationNow(): Promise<TelegramBootPublicStatus> {
  const cfg = telegramBootStore.getRaw();
  if (!telegramBootStore.isConnected(cfg)) {
    throw new Error('Hubungkan akun Telegram terlebih dahulu.');
  }

  const ips = await collectServerIps(true);
  try {
    await sendIpReport('manual', ips);
    bootNotified = true;
    wasOnline = ips.internetOnline;
    lastKnownSignature = ipSignature(ips);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal mengirim notifikasi ke Telegram.';
    telegramBootStore.recordError(msg);
    throw new Error(msg);
  }

  return getTelegramBootPublicStatus(false);
}

export async function updateTelegramBootSettings(input: {
  enabled?: boolean;
  notifyOnIpChange?: boolean;
}): Promise<TelegramBootPublicStatus> {
  telegramBootStore.updateSettings(input);
  return getTelegramBootPublicStatus(false);
}

export async function disconnectTelegram(): Promise<TelegramBootPublicStatus> {
  pendingLogin = null;
  bootNotified = false;
  wasOnline = null;
  lastKnownSignature = null;
  bootRetryCount = 0;
  telegramBootStore.disconnect();
  return getTelegramBootPublicStatus(false);
}

function scheduleNextTick(delayMs: number): void {
  if (monitorTimer) {
    clearTimeout(monitorTimer);
    monitorTimer = null;
  }
  monitorTimer = setTimeout(() => {
    void monitorTick();
  }, delayMs);
  monitorTimer.unref?.();
}

async function monitorTick(): Promise<void> {
  if (monitorTicking) return;
  monitorTicking = true;
  let nextDelayMs = 60_000;

  try {
    const cfg = telegramBootStore.getRaw();
    if (!cfg.enabled || !telegramBootStore.isConnected(cfg)) {
      nextDelayMs = 60_000;
      return;
    }

    const ips = await collectServerIps(true);

    if (!bootNotified) {
      if (ips.internetOnline) {
        try {
          await sendIpReport('boot', ips);
          bootNotified = true;
          wasOnline = true;
          lastKnownSignature = ipSignature(ips);
          bootRetryCount = 0;
          console.log('[MyLight Panel] Telegram boot IP notification sent.');
          nextDelayMs = 60_000;
        } catch (err) {
          bootRetryCount += 1;
          const msg = err instanceof Error ? err.message : 'Gagal kirim notifikasi boot';
          telegramBootStore.recordError(msg);
          nextDelayMs = bootRetryCount <= 20 ? 15_000 : 30_000;
        }
      } else {
        wasOnline = false;
        bootRetryCount += 1;
        nextDelayMs = bootRetryCount <= 30 ? 10_000 : 30_000;
      }
      return;
    }

    if (!ips.internetOnline) {
      wasOnline = false;
      nextDelayMs = 30_000;
      return;
    }

    const sig = ipSignature(ips);
    if (wasOnline === false) {
      try {
        await sendIpReport('reconnect', ips);
        wasOnline = true;
        lastKnownSignature = sig;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal kirim notifikasi reconnect';
        telegramBootStore.recordError(msg);
      }
      nextDelayMs = 60_000;
      return;
    }

    if (cfg.notifyOnIpChange && lastKnownSignature && sig !== lastKnownSignature) {
      try {
        await sendIpReport('ip_change', ips);
        lastKnownSignature = sig;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal kirim notifikasi perubahan IP';
        telegramBootStore.recordError(msg);
      }
    } else {
      lastKnownSignature = sig;
    }

    wasOnline = true;
    nextDelayMs = 60_000;
  } finally {
    monitorTicking = false;
    scheduleNextTick(nextDelayMs);
  }
}

export function startTelegramBootNotifier(): void {
  if (monitorStarted) return;
  monitorStarted = true;
  scheduleNextTick(4_000);
}
