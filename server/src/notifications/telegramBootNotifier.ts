import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { pluginStore } from '../store/pluginStore';
import {
  type TelegramBootIpsSnapshot,
  type TelegramBootReason,
  type TelegramControlLevel,
  telegramBootStore,
} from '../store/telegramBootStore';
import {
  telegramApiRequest,
  type TelegramMeResponse,
  type TelegramUpdateItem,
} from '../telegram/api';
import {
  getTelegramBotRuntimeStatus,
  pauseTelegramBotForLogin,
  resumeTelegramBotAfterLogin,
  stopTelegramBotController,
  syncTelegramBotController,
} from '../telegram/botController';
import { DATA_DIR } from '../utils/crypto';
import { getConfiguredBasePath, normalizeBasePath } from '../utils/basePath';
import { getSuggestedPanelUrls } from '../utils/panelSettings';
import { getWebServerStatus, type PanelRunMode } from '../webServerController';

const execFileAsync = promisify(execFile);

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
const TAILSCALE_CACHE_TTL_MS = 5 * 60_000;
const rawTgInterval = Number(process.env.TELEGRAM_IP_CHECK_INTERVAL_MS);
const STEADY_INTERVAL_MS =
  Number.isFinite(rawTgInterval) && rawTgInterval > 0
    ? Math.max(60_000, Math.floor(rawTgInterval))
    : 180_000;
const LOGIN_TTL_MS = 5 * 60_000;

export interface ServerIpsStatus extends TelegramBootIpsSnapshot {
  internetOnline: boolean;
  hostname: string;
  tailscaleDns: string | null;
  tailscaleHttpsUrls: string[];
  publicHttpsUrls: string[];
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
  controlEnabled: boolean;
  controlLevel: TelegramControlLevel;
  allowShellExec: boolean;
  defaultDeviceId: string;
  botControlRunning: boolean;
  lastCommandAt: string | null;
  botLastError: string | null;
  panelMode: PanelRunMode;
  webRunning: boolean;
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
  tailscaleDns: string | null;
  tailscaleHttpsUrls: string[];
  publicHttpsUrls: string[];
  bootNotifiedThisRun: boolean;
  monitorRunning: boolean;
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

let cachedIps: { expiresAt: number; data: ServerIpsStatus } | null = null;
let cachedTailscaleAccess: {
  key: string;
  expiresAt: number;
  data: {
    tailscaleDns: string | null;
    tailscaleHttpsUrls: string[];
    publicHttpsUrls: string[];
  };
} | null = null;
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

function ipSignature(ips: {
  local: string[];
  tailscale: string[];
  publicIp: string | null;
  tailscaleHttpsUrls?: string[];
  publicHttpsUrls?: string[];
}): string {
  const local = [...ips.local].sort().join(',');
  const tailscale = [...ips.tailscale].sort().join(',');
  const tsHttps = [...(ips.tailscaleHttpsUrls || [])].sort().join(',');
  const pubHttps = [...(ips.publicHttpsUrls || [])].sort().join(',');
  return `${local}|${tailscale}|${ips.publicIp || ''}|${tsHttps}|${pubHttps}`;
}

const AUTH_FILE_PATH = path.join(DATA_DIR, 'auth.json');
let cachedGateMtimeMs = -1;
let cachedGateCfg: { gateEnabled?: boolean; gateCode?: string } = {};

function readActiveGateCode(): string {
  try {
    if (fs.existsSync(AUTH_FILE_PATH)) {
      const stat = fs.statSync(AUTH_FILE_PATH);
      if (cachedGateMtimeMs !== stat.mtimeMs) {
        const parsed = JSON.parse(fs.readFileSync(AUTH_FILE_PATH, 'utf8'));
        cachedGateCfg = parsed && typeof parsed === 'object' ? parsed : {};
        cachedGateMtimeMs = stat.mtimeMs;
      }
      if (typeof cachedGateCfg.gateEnabled === 'boolean') {
        if (!cachedGateCfg.gateEnabled) return '';
        return String(cachedGateCfg.gateCode || '')
          .trim()
          .replace(/^\/+|\/+$/g, '');
      }
    }
  } catch {
    // fallback to env
  }
  return (process.env.MYLIGHT_GATE_CODE || process.env.MYLIGHT_ENTRY_PATH || '')
    .trim()
    .replace(/^\/+|\/+$/g, '');
}

function getPanelPortAndHost(): { port: number; host: string; gateCode: string; basePath: string } {
  return {
    port: Number(process.env.PORT) || 4100,
    host: process.env.HOST || '127.0.0.1',
    gateCode: readActiveGateCode(),
    basePath: getConfiguredBasePath(),
  };
}

function appendGateToRouteUrl(
  origin: string,
  routePath: string,
  basePath: string,
  gateCode: string
): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const cleanRoute =
    routePath && routePath !== '/' ? `/${routePath.replace(/^\/+|\/+$/g, '')}` : '';
  const normBase = normalizeBasePath(basePath);
  const pathPart =
    cleanRoute || (normBase && normBase !== '/' ? normBase : '');
  const safeGate = gateCode ? `/${gateCode.replace(/^\/+|\/+$/g, '')}` : '';
  if (safeGate) {
    return `${cleanOrigin}${pathPart}${safeGate}`;
  }
  return pathPart ? `${cleanOrigin}${pathPart}/` : cleanOrigin;
}

function proxyTargetMatchesPort(target: string, port: number, extraIps: string[]): boolean {
  const trimmed = target.trim();
  if (!trimmed) return false;
  const candidateHosts = new Set([
    '127.0.0.1',
    'localhost',
    '::1',
    '[::1]',
    '0.0.0.0',
    ...extraIps,
  ]);
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    const u = new URL(withScheme);
    const targetPort = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    const targetHost = u.hostname.toLowerCase();
    return targetPort === port && candidateHosts.has(targetHost);
  } catch {
    const re = new RegExp(`(?:127\\.0\\.0\\.1|localhost|\\[::1\\]|0\\.0\\.0\\.0):${port}(?:\\b|/)`, 'i');
    return re.test(trimmed);
  }
}

async function detectTailscaleAccessUrls(
  port: number,
  basePath: string,
  gateCode: string,
  localIps: string[],
  tailscaleIps: string[],
  force = false
): Promise<{
  tailscaleDns: string | null;
  tailscaleHttpsUrls: string[];
  publicHttpsUrls: string[];
}> {
  const cacheKey = `${port}|${basePath}|${gateCode}|${[...localIps].sort().join(',')}|${[...tailscaleIps].sort().join(',')}`;
  const now = Date.now();
  if (!force && cachedTailscaleAccess && cachedTailscaleAccess.key === cacheKey && cachedTailscaleAccess.expiresAt > now) {
    return cachedTailscaleAccess.data;
  }

  let tailscaleDns: string | null = null;
  const tailscaleSet = new Set<string>();
  const publicSet = new Set<string>();

  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], {
      timeout: 4000,
      windowsHide: true,
    });
    const parsed = JSON.parse(String(stdout || '{}')) as { Self?: { DNSName?: string } };
    const dns = String(parsed?.Self?.DNSName || '').trim().replace(/\.+$/, '');
    if (dns) tailscaleDns = dns;
  } catch {
    // tailscale CLI not installed or not running
  }

  try {
    const { stdout } = await execFileAsync('tailscale', ['serve', 'status', '--json'], {
      timeout: 4000,
      windowsHide: true,
    });
    const raw = String(stdout || '').trim();
    if (raw) {
      const parsed = JSON.parse(raw) as {
        Web?: Record<
          string,
          { Handlers?: Record<string, { Proxy?: string; Path?: string; Text?: string }> }
        >;
        AllowFunnel?: Record<string, boolean>;
      };
      const web = parsed?.Web || {};
      const allowFunnel = parsed?.AllowFunnel || {};
      const matchIps = [...localIps, ...tailscaleIps];

      for (const [hostPort, cfg] of Object.entries(web)) {
        const portMatch = hostPort.match(/:(\d+)$/);
        const httpsPort = portMatch ? Number(portMatch[1]) : 443;
        const baseHost = (hostPort.replace(/:\d+$/, '').replace(/\.+$/, '') || tailscaleDns || '').trim();
        if (!baseHost) continue;
        const portSuffix = httpsPort === 443 ? '' : `:${httpsPort}`;
        const origin = `https://${baseHost}${portSuffix}`;
        const isFunnel = Boolean(allowFunnel[hostPort]);
        const handlers = cfg?.Handlers || {};

        for (const [routePath, handler] of Object.entries(handlers)) {
          const proxy = String(handler?.Proxy || '');
          if (!proxyTargetMatchesPort(proxy, port, matchIps)) continue;
          const url = appendGateToRouteUrl(origin, routePath, basePath, gateCode);
          if (isFunnel) {
            publicSet.add(url);
          } else {
            tailscaleSet.add(url);
          }
        }
      }
    }
  } catch {
    // tailscale serve not available or empty
  }

  const result = {
    tailscaleDns,
    tailscaleHttpsUrls: Array.from(tailscaleSet),
    publicHttpsUrls: Array.from(publicSet),
  };
  cachedTailscaleAccess = {
    key: cacheKey,
    expiresAt: Date.now() + TAILSCALE_CACHE_TTL_MS,
    data: result,
  };
  return result;
}

function detectCloudflaredPublicUrls(
  port: number,
  basePath: string,
  gateCode: string,
  localIps: string[],
  tailscaleIps: string[]
): string[] {
  const publicSet = new Set<string>();
  const matchIps = [...localIps, ...tailscaleIps];

  const envPublic = String(process.env.MYLIGHT_PUBLIC_URL || '').trim();
  if (envPublic) {
    for (const part of envPublic.split(',')) {
      const cleaned = part.trim().replace(/\/+$/, '');
      if (/^https?:\/\//i.test(cleaned)) {
        publicSet.add(gateCode && !cleaned.endsWith(`/${gateCode}`) ? `${cleaned}/${gateCode}` : cleaned);
      }
    }
  }

  const candidates = [
    '/etc/cloudflared/config.yml',
    '/etc/cloudflared/config.yaml',
    '/root/.cloudflared/config.yml',
    '/root/.cloudflared/config.yaml',
    path.join(os.homedir(), '.cloudflared', 'config.yml'),
    path.join(os.homedir(), '.cloudflared', 'config.yaml'),
  ];

  const seenPaths = new Set<string>();
  for (const filePath of candidates) {
    if (seenPaths.has(filePath)) continue;
    seenPaths.add(filePath);
    let content = '';
    try {
      if (!fs.existsSync(filePath)) continue;
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }

    let inIngress = false;
    let curHost = '';
    let curPath = '';
    let curService = '';

    const flushEntry = () => {
      if (curHost && curService && proxyTargetMatchesPort(curService, port, matchIps)) {
        const origin = `https://${curHost.replace(/^https?:\/\//i, '').replace(/\/+$/, '')}`;
        publicSet.add(appendGateToRouteUrl(origin, curPath, basePath, gateCode));
      }
      curHost = '';
      curPath = '';
      curService = '';
    };

    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trimEnd();
      if (!line.trim()) continue;
      if (/^ingress\s*:/i.test(line.trim())) {
        inIngress = true;
        continue;
      }
      if (!inIngress) continue;
      if (/^[A-Za-z0-9_-]+\s*:/.test(line) && !/^\s/.test(line)) {
        flushEntry();
        inIngress = false;
        continue;
      }
      const itemStart = /^\s*-\s*(.*)$/.exec(line);
      if (itemStart) {
        flushEntry();
        const rest = itemStart[1].trim();
        const hm = /^hostname\s*:\s*(.+)$/i.exec(rest);
        const pm = /^path\s*:\s*(.+)$/i.exec(rest);
        const sm = /^service\s*:\s*(.+)$/i.exec(rest);
        if (hm) curHost = hm[1].trim().replace(/^['"]|['"]$/g, '');
        if (pm) curPath = pm[1].trim().replace(/^['"]|['"]$/g, '');
        if (sm) curService = sm[1].trim().replace(/^['"]|['"]$/g, '');
        continue;
      }
      const kv = /^\s+(hostname|path|service)\s*:\s*(.+)$/i.exec(line);
      if (kv) {
        const key = kv[1].toLowerCase();
        const val = kv[2].trim().replace(/^['"]|['"]$/g, '');
        if (key === 'hostname') curHost = val;
        if (key === 'path') curPath = val;
        if (key === 'service') curService = val;
      }
    }
    flushEntry();
  }

  return Array.from(publicSet);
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

export async function collectServerIps(force = false, forceTailscale = force): Promise<ServerIpsStatus> {
  const now = Date.now();
  if (!force && cachedIps && cachedIps.expiresAt > now) {
    return cachedIps.data;
  }

  const { local, tailscale } = readLocalNetworkIps();
  const { port, gateCode, basePath } = getPanelPortAndHost();
  const [publicIp, tsInfo] = await Promise.all([
    fetchPublicIp(),
    detectTailscaleAccessUrls(port, basePath, gateCode, local, tailscale, forceTailscale),
  ]);
  const cfPublicUrls = detectCloudflaredPublicUrls(port, basePath, gateCode, local, tailscale);
  const publicHttpsUrls = Array.from(new Set([...tsInfo.publicHttpsUrls, ...cfPublicUrls]));
  const internetOnline = publicIp !== null ? true : await checkTelegramReachable();

  const data: ServerIpsStatus = {
    local,
    tailscale,
    publicIp,
    internetOnline,
    hostname: os.hostname() || 'localhost',
    tailscaleDns: tsInfo.tailscaleDns,
    tailscaleHttpsUrls: tsInfo.tailscaleHttpsUrls,
    publicHttpsUrls,
    checkedAt: new Date().toISOString(),
  };

  cachedIps = {
    expiresAt: now + IP_CACHE_TTL_MS,
    data,
  };
  return data;
}

function getPanelUrls(): string[] {
  const { port, host, gateCode, basePath } = getPanelPortAndHost();
  return getSuggestedPanelUrls(port, host, gateCode, basePath);
}

export function buildIpMessage(reason: TelegramBootReason, ips: ServerIpsStatus): string {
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
    const dnsSuffix = ips.tailscaleDns ? ` (${ips.tailscaleDns})` : '';
    lines.push(`🔒 Tailscale: ${ips.tailscale.join(', ')}${dnsSuffix}`);
  }

  lines.push(`🌍 IP Publik: ${ips.publicIp || 'Tidak terdeteksi'}`);

  const allUrls = getPanelUrls();
  const { port, host, gateCode, basePath } = getPanelPortAndHost();
  const suffix = gateCode
    ? `${normalizeBasePath(basePath)}/${gateCode}`
    : normalizeBasePath(basePath)
      ? `${normalizeBasePath(basePath)}/`
      : '';
  const isLocalOnlyBind = host === '127.0.0.1' || host === 'localhost' || host === '::1';

  const localPanelUrls = allUrls.filter((u) => !ips.tailscale.some((ip) => u.includes(`//${ip}:`)));
  if (localPanelUrls.length > 0 && (!isLocalOnlyBind || (ips.tailscaleHttpsUrls.length === 0 && ips.publicHttpsUrls.length === 0))) {
    lines.push(`🔗 Panel (Lokal): ${localPanelUrls.slice(0, 2).join(' | ')}`);
  }

  if (ips.tailscaleHttpsUrls.length > 0) {
    lines.push(`🔒 Via Tailscale (HTTPS): ${ips.tailscaleHttpsUrls.slice(0, 2).join(' | ')}`);
  } else if (!isLocalOnlyBind && ips.tailscale.length > 0) {
    const tsHttpUrls = ips.tailscale.slice(0, 2).map((ip) => `http://${ip}:${port}${suffix}`);
    lines.push(`🔒 Via Tailscale: ${tsHttpUrls.join(' | ')}`);
  }

  if (ips.publicHttpsUrls.length > 0) {
    lines.push(`🌍 Via Publik (HTTPS): ${ips.publicHttpsUrls.slice(0, 2).join(' | ')}`);
  }

  lines.push(`⏱ Waktu: ${new Date().toLocaleString('id-ID')}`);
  return lines.join('\n');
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
  const connected = telegramBootStore.isConnected(cfg);
  let ips: ServerIpsStatus;

  if (!forceIpRefresh && !cfg.enabled) {
    // Saat plugin/notifikasi nonaktif, hindari request HTTP eksternal & cache IP di RAM
    const { local, tailscale } = readLocalNetworkIps();
    ips = {
      local,
      tailscale,
      publicIp: null,
      internetOnline: false,
      hostname: os.hostname() || 'localhost',
      tailscaleDns: null,
      tailscaleHttpsUrls: [],
      publicHttpsUrls: [],
      checkedAt: new Date().toISOString(),
    };
  } else {
    ips = await collectServerIps(forceIpRefresh);
  }

  const botRuntime = getTelegramBotRuntimeStatus();
  const webStatus = getWebServerStatus();

  return {
    enabled: cfg.enabled,
    notifyOnIpChange: cfg.notifyOnIpChange,
    controlEnabled: Boolean(cfg.controlEnabled),
    controlLevel: cfg.controlLevel || 'standard',
    allowShellExec: Boolean(cfg.allowShellExec),
    defaultDeviceId: cfg.defaultDeviceId || '',
    botControlRunning: botRuntime.running,
    lastCommandAt: botRuntime.lastCommandAt,
    botLastError: botRuntime.lastError,
    panelMode: webStatus.mode,
    webRunning: webStatus.running,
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
    tailscaleDns: ips.tailscaleDns,
    tailscaleHttpsUrls: ips.tailscaleHttpsUrls,
    publicHttpsUrls: ips.publicHttpsUrls,
    bootNotifiedThisRun: bootNotified,
    monitorRunning: isTelegramBootMonitorRunning(),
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

  // Pause active bot control polling to prevent Telegram 409 Conflict during pairing
  await pauseTelegramBotForLogin();

  let updates: TelegramUpdateItem[];
  try {
    updates = await telegramApiRequest<TelegramUpdateItem[]>(token, 'getUpdates', {
      offset: -1,
      limit: 1,
      timeout: 0,
    });
  } catch (err) {
    resumeTelegramBotAfterLogin();
    throw err;
  }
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
    resumeTelegramBotAfterLogin();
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
      pluginStore.setEnabledByPlugin('telegram-notify', true);
      startTelegramBootNotifier();
      resumeTelegramBotAfterLogin();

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
  resumeTelegramBotAfterLogin();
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
  pluginStore.setEnabledByPlugin('telegram-notify', true);
  startTelegramBootNotifier();
  resumeTelegramBotAfterLogin();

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
  controlEnabled?: boolean;
  controlLevel?: TelegramControlLevel | string;
  allowShellExec?: boolean;
  allowedChatIds?: string[];
  defaultDeviceId?: string;
}): Promise<TelegramBootPublicStatus> {
  const next = telegramBootStore.updateSettings(input);
  if (input.enabled !== undefined) {
    pluginStore.setEnabledByPlugin('telegram-notify', next.enabled);
    if (next.enabled && telegramBootStore.isConnected(next)) {
      startTelegramBootNotifier();
    } else {
      stopTelegramBootNotifier();
    }
  }
  syncTelegramBotController();
  return getTelegramBootPublicStatus(false);
}

export async function disconnectTelegram(): Promise<TelegramBootPublicStatus> {
  pendingLogin = null;
  bootNotified = false;
  wasOnline = null;
  lastKnownSignature = null;
  bootRetryCount = 0;
  await stopTelegramBotController();
  telegramBootStore.disconnect();
  pluginStore.setEnabledByPlugin('telegram-notify', false);
  stopTelegramBootNotifier();
  resumeTelegramBotAfterLogin();
  return getTelegramBootPublicStatus(false);
}

export function isTelegramBootMonitorRunning(): boolean {
  return monitorStarted || monitorTimer !== null;
}

export function stopTelegramBootNotifier(): void {
  if (monitorTimer) {
    clearTimeout(monitorTimer);
    monitorTimer = null;
  }
  monitorStarted = false;
  cachedIps = null;
  cachedTailscaleAccess = null;
  pendingLogin = null;
  bootRetryCount = 0;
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
  let nextDelayMs = STEADY_INTERVAL_MS;
  let shouldContinue = false;

  try {
    const cfg = telegramBootStore.getRaw();
    if (!cfg.enabled || !telegramBootStore.isConnected(cfg)) {
      // Berhenti penuh agar tidak menyisakan timer atau konsumsi RAM saat nonaktif
      stopTelegramBootNotifier();
      return;
    }

    shouldContinue = true;
    const ips = await collectServerIps(true, !bootNotified);

    if (!bootNotified) {
      if (ips.internetOnline) {
        try {
          await sendIpReport('boot', ips);
          bootNotified = true;
          wasOnline = true;
          lastKnownSignature = ipSignature(ips);
          bootRetryCount = 0;
          console.log('[MyLight Panel] Telegram boot IP notification sent.');
          nextDelayMs = STEADY_INTERVAL_MS;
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
      nextDelayMs = STEADY_INTERVAL_MS;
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
    nextDelayMs = STEADY_INTERVAL_MS;
  } finally {
    monitorTicking = false;
    if (shouldContinue && monitorStarted) {
      scheduleNextTick(nextDelayMs);
    }
  }
}

export function startTelegramBootNotifier(): void {
  const cfg = telegramBootStore.getRaw();
  if (!cfg.enabled || !telegramBootStore.isConnected(cfg)) {
    stopTelegramBootNotifier();
    return;
  }
  if (monitorStarted) return;
  monitorStarted = true;
  scheduleNextTick(4_000);
}
