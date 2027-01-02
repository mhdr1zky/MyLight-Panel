import fs from 'fs';
import path from 'path';
import { DATA_DIR, decryptText, encryptText } from '../utils/crypto';

export type TelegramBootReason = 'boot' | 'reconnect' | 'ip_change' | 'manual';

export interface TelegramBootIpsSnapshot {
  local: string[];
  tailscale: string[];
  publicIp: string | null;
}

export interface StoredTelegramBootConfig {
  enabled: boolean;
  notifyOnIpChange: boolean;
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

function ensureDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function defaultConfig(): StoredTelegramBootConfig {
  return {
    enabled: false,
    notifyOnIpChange: true,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

function readConfig(): StoredTelegramBootConfig {
  ensureDir();
  if (!fs.existsSync(STORE_FILE)) {
    return defaultConfig();
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return defaultConfig();
    return {
      ...defaultConfig(),
      ...parsed,
      enabled: Boolean(parsed.enabled),
      notifyOnIpChange:
        parsed.notifyOnIpChange !== undefined ? Boolean(parsed.notifyOnIpChange) : true,
    };
  } catch {
    return defaultConfig();
  }
}

function writeConfig(cfg: StoredTelegramBootConfig): StoredTelegramBootConfig {
  ensureDir();
  const next: StoredTelegramBootConfig = {
    ...cfg,
    updatedAt: new Date().toISOString(),
  };
  const tmp = `${STORE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, STORE_FILE);
  try {
    fs.chmodSync(STORE_FILE, 0o600);
  } catch {
    // ignore chmod failures on Windows
  }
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

  saveConnection(params: {
    botToken: string;
    botUsername: string;
    botFirstName: string;
    chatId: string;
    accountName: string;
    accountUsername?: string;
    enabled?: boolean;
    notifyOnIpChange?: boolean;
  }): StoredTelegramBootConfig {
    const cur = readConfig();
    const now = new Date().toISOString();
    return writeConfig({
      ...cur,
      enabled: params.enabled !== undefined ? params.enabled : true,
      notifyOnIpChange:
        params.notifyOnIpChange !== undefined ? params.notifyOnIpChange : cur.notifyOnIpChange,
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
  }): StoredTelegramBootConfig {
    const cur = readConfig();
    return writeConfig({
      ...cur,
      enabled: input.enabled !== undefined ? Boolean(input.enabled) : cur.enabled,
      notifyOnIpChange:
        input.notifyOnIpChange !== undefined
          ? Boolean(input.notifyOnIpChange)
          : cur.notifyOnIpChange,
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
