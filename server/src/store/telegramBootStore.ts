import path from 'path';
import { DATA_DIR, decryptText, encryptText } from '../utils/crypto';
import { createJsonFileCache } from '../utils/jsonFileCache';

export type TelegramBootReason = 'boot' | 'reconnect' | 'ip_change' | 'manual';
export type TelegramControlLevel = 'readonly' | 'standard' | 'admin';

export interface TelegramBootIpsSnapshot {
  local: string[];
  tailscale: string[];
  publicIp: string | null;
}

export interface StoredTelegramBootConfig {
  enabled: boolean;
  notifyOnIpChange: boolean;
  controlEnabled?: boolean;
  controlLevel?: TelegramControlLevel;
  allowShellExec?: boolean;
  allowedChatIds?: string[];
  defaultDeviceId?: string;
  encryptedBotToken?: string;
  botUsername?: string;
  botFirstName?: string;
  chatId?: string;
  accountName?: string;
  accountUsername?: string;
  connectedAt?: string;
  lastSentAt?: string;
  lastSentReason?: TelegramBootReason;
  lastSentIps?: TelegramBootIpsSnapshot;
  lastError?: string | null;
  updatedAt: string;
}

const STORE_FILE = path.join(DATA_DIR, 'telegram-boot-notify.json');
const VALID_CONTROL_LEVELS = new Set<TelegramControlLevel>(['readonly', 'standard', 'admin']);

function normalizeControlLevel(raw: unknown): TelegramControlLevel {
  const val = String(raw || '').trim().toLowerCase();
  if (VALID_CONTROL_LEVELS.has(val as TelegramControlLevel)) {
    return val as TelegramControlLevel;
  }
  return 'standard';
}

function normalizeChatIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const id = String(item ?? '').trim();
    if (!id || !/^-?\d{5,20}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function defaultConfig(): StoredTelegramBootConfig {
  return {
    enabled: false,
    notifyOnIpChange: true,
    controlEnabled: false,
    controlLevel: 'standard',
    allowShellExec: false,
    allowedChatIds: [],
    defaultDeviceId: '',
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

const telegramBootCache = createJsonFileCache<StoredTelegramBootConfig | null>(
  STORE_FILE,
  () => null,
  { chmodAfterWrite: true }
);

function readConfig(): StoredTelegramBootConfig {
  const parsed = telegramBootCache.read();
  if (!parsed || typeof parsed !== 'object') return defaultConfig();
  return {
    ...defaultConfig(),
    ...parsed,
    enabled: Boolean(parsed.enabled),
    notifyOnIpChange:
      parsed.notifyOnIpChange !== undefined ? Boolean(parsed.notifyOnIpChange) : true,
    controlEnabled: parsed.controlEnabled !== undefined ? Boolean(parsed.controlEnabled) : false,
    controlLevel: normalizeControlLevel(parsed.controlLevel),
    allowShellExec: Boolean(parsed.allowShellExec),
    allowedChatIds: normalizeChatIds(parsed.allowedChatIds),
    defaultDeviceId: typeof parsed.defaultDeviceId === 'string' ? parsed.defaultDeviceId.trim() : '',
  };
}

function writeConfig(cfg: StoredTelegramBootConfig): StoredTelegramBootConfig {
  const next: StoredTelegramBootConfig = {
    ...cfg,
    updatedAt: new Date().toISOString(),
  };
  telegramBootCache.write(next);
  return next;
}

export const telegramBootStore = {
  getRaw(): StoredTelegramBootConfig {
    return readConfig();
  },

  getBotToken(cfg: StoredTelegramBootConfig): string | undefined {
    if (!cfg.encryptedBotToken) return undefined;
    try {
      return decryptText(cfg.encryptedBotToken);
    } catch {
      return undefined;
    }
  },

  isConnected(cfg: StoredTelegramBootConfig): boolean {
    return Boolean(cfg.encryptedBotToken && cfg.chatId?.trim());
  },

  isChatAllowed(cfg: StoredTelegramBootConfig, chatId: string | number): boolean {
    const target = String(chatId ?? '').trim();
    if (!target) return false;
    const primary = String(cfg.chatId || '').trim();
    if (primary && target === primary) return true;
    const extras = cfg.allowedChatIds || [];
    return extras.includes(target);
  },

  saveConnection(params: {
    botToken: string;
    botUsername: string;
    botFirstName: string;
    chatId: string;
    accountName: string;
    accountUsername?: string;
    enabled?: boolean;
    notifyOnIpChange?: boolean;
    controlEnabled?: boolean;
    controlLevel?: TelegramControlLevel;
  }): StoredTelegramBootConfig {
    const cur = readConfig();
    const now = new Date().toISOString();
    return writeConfig({
      ...cur,
      enabled: params.enabled !== undefined ? params.enabled : true,
      notifyOnIpChange:
        params.notifyOnIpChange !== undefined ? params.notifyOnIpChange : cur.notifyOnIpChange,
      controlEnabled:
        params.controlEnabled !== undefined ? Boolean(params.controlEnabled) : true,
      controlLevel:
        params.controlLevel !== undefined
          ? normalizeControlLevel(params.controlLevel)
          : cur.controlLevel || 'standard',
      encryptedBotToken: encryptText(params.botToken.trim()),
      botUsername: params.botUsername.trim(),
      botFirstName: params.botFirstName.trim(),
      chatId: params.chatId.trim(),
      accountName: params.accountName.trim(),
      accountUsername: (params.accountUsername || '').trim(),
      connectedAt: now,
      lastError: null,
      updatedAt: now,
    });
  },

  updateSettings(input: {
    enabled?: boolean;
    notifyOnIpChange?: boolean;
    controlEnabled?: boolean;
    controlLevel?: TelegramControlLevel | string;
    allowShellExec?: boolean;
    allowedChatIds?: string[];
    defaultDeviceId?: string;
  }): StoredTelegramBootConfig {
    const cur = readConfig();
    const nextLevel =
      input.controlLevel !== undefined
        ? normalizeControlLevel(input.controlLevel)
        : cur.controlLevel || 'standard';
    const nextAllowShell =
      input.allowShellExec !== undefined
        ? Boolean(input.allowShellExec)
        : Boolean(cur.allowShellExec);

    return writeConfig({
      ...cur,
      enabled: input.enabled !== undefined ? Boolean(input.enabled) : cur.enabled,
      notifyOnIpChange:
        input.notifyOnIpChange !== undefined
          ? Boolean(input.notifyOnIpChange)
          : cur.notifyOnIpChange,
      controlEnabled:
        input.controlEnabled !== undefined
          ? Boolean(input.controlEnabled)
          : Boolean(cur.controlEnabled),
      controlLevel: nextLevel,
      allowShellExec: nextLevel === 'admin' ? nextAllowShell : false,
      allowedChatIds:
        input.allowedChatIds !== undefined
          ? normalizeChatIds(input.allowedChatIds)
          : cur.allowedChatIds || [],
      defaultDeviceId:
        input.defaultDeviceId !== undefined
          ? String(input.defaultDeviceId || '').trim()
          : cur.defaultDeviceId || '',
    });
  },

  recordDelivery(
    reason: TelegramBootReason,
    ips: TelegramBootIpsSnapshot
  ): StoredTelegramBootConfig {
    const cur = readConfig();
    const now = new Date().toISOString();
    return writeConfig({
      ...cur,
      lastSentAt: now,
      lastSentReason: reason,
      lastSentIps: {
        local: [...ips.local],
        tailscale: [...ips.tailscale],
        publicIp: ips.publicIp,
      },
      lastError: null,
      updatedAt: now,
    });
  },

  recordError(message: string): StoredTelegramBootConfig {
    const cur = readConfig();
    return writeConfig({
      ...cur,
      lastError: message.slice(0, 300),
    });
  },

  disconnect(): StoredTelegramBootConfig {
    return writeConfig(defaultConfig());
  },
};
