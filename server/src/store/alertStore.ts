import crypto from 'crypto';
import path from 'path';
import { DATA_DIR, decryptText, encryptText } from '../utils/crypto';
import { createJsonFileCache } from '../utils/jsonFileCache';
import { assertValidServiceName } from '../utils/sanitize';

export interface AlertEventEntry {
  id: string;
  timestamp: string;
  deviceId: string;
  severity: 'warning' | 'critical' | 'recovery';
  kind: 'temp' | 'disk' | 'varlog' | 'service' | 'test';
  message: string;
  sentTo: string[];
}

export interface StoredAlertConfig {
  deviceId: string;
  enabled: boolean;
  intervalSec: number;
  cooldownMin: number;
  maxTempC: number;
  maxDiskPercent: number;
  maxVarLogPercent: number;
  watchedServices: string[];
  autoRestartServices: boolean;
  encryptedTelegramToken?: string;
  telegramChatId?: string;
  encryptedDiscordWebhook?: string;
  events: AlertEventEntry[];
  lastSentByKey: Record<string, string>;
  updatedAt: string;
}

export interface PublicAlertConfig {
  deviceId: string;
  enabled: boolean;
  intervalSec: number;
  cooldownMin: number;
  maxTempC: number;
  maxDiskPercent: number;
  maxVarLogPercent: number;
  watchedServices: string[];
  autoRestartServices: boolean;
  hasTelegramToken: boolean;
  telegramChatId: string;
  hasDiscordWebhook: boolean;
  events: AlertEventEntry[];
  updatedAt: string;
}

const ALERT_FILE = path.join(DATA_DIR, 'alerts.json');
const MAX_EVENTS = 40;
const DEFAULT_WATCHED = ['nginx.service', 'mariadb.service', 'php8.2-fpm.service'];

const alertsCache = createJsonFileCache<StoredAlertConfig[]>(ALERT_FILE, () => []);

function readAll(): StoredAlertConfig[] {
  const parsed = alertsCache.read();
  return Array.isArray(parsed) ? parsed : [];
}

function writeAll(items: StoredAlertConfig[]): void {
  alertsCache.write(items);
}

function defaultConfig(deviceId: string): StoredAlertConfig {
  return {
    deviceId,
    enabled: false,
    intervalSec: 120,
    cooldownMin: 30,
    maxTempC: 75,
    maxDiskPercent: 85,
    maxVarLogPercent: 80,
    watchedServices: [...DEFAULT_WATCHED],
    autoRestartServices: false,
    events: [],
    lastSentByKey: {},
    updatedAt: new Date().toISOString(),
  };
}

export function toPublicAlertConfig(cfg: StoredAlertConfig): PublicAlertConfig {
  return {
    deviceId: cfg.deviceId,
    enabled: cfg.enabled,
    intervalSec: cfg.intervalSec,
    cooldownMin: cfg.cooldownMin,
    maxTempC: cfg.maxTempC,
    maxDiskPercent: cfg.maxDiskPercent,
    maxVarLogPercent: cfg.maxVarLogPercent,
    watchedServices: cfg.watchedServices,
    autoRestartServices: cfg.autoRestartServices,
    hasTelegramToken: Boolean(cfg.encryptedTelegramToken),
    telegramChatId: cfg.telegramChatId || '',
    hasDiscordWebhook: Boolean(cfg.encryptedDiscordWebhook),
    events: cfg.events || [],
    updatedAt: cfg.updatedAt,
  };
}

export const alertStore = {
  listAllRaw(): StoredAlertConfig[] {
    return readAll();
  },

  getRaw(deviceId: string): StoredAlertConfig {
    return readAll().find((a) => a.deviceId === deviceId) || defaultConfig(deviceId);
  },

  getPublic(deviceId: string): PublicAlertConfig {
    return toPublicAlertConfig(this.getRaw(deviceId));
  },

  getTelegramToken(cfg: StoredAlertConfig): string | undefined {
    return cfg.encryptedTelegramToken ? decryptText(cfg.encryptedTelegramToken) : undefined;
  },

  getDiscordWebhook(cfg: StoredAlertConfig): string | undefined {
    return cfg.encryptedDiscordWebhook ? decryptText(cfg.encryptedDiscordWebhook) : undefined;
  },

  save(
    deviceId: string,
    input: {
      enabled?: boolean;
      intervalSec?: number;
      cooldownMin?: number;
      maxTempC?: number;
      maxDiskPercent?: number;
      maxVarLogPercent?: number;
      watchedServices?: string[];
      autoRestartServices?: boolean;
      telegramToken?: string;
      clearTelegramToken?: boolean;
      telegramChatId?: string;
      discordWebhook?: string;
      clearDiscordWebhook?: boolean;
    }
  ): PublicAlertConfig {
    const all = readAll();
    const idx = all.findIndex((a) => a.deviceId === deviceId);
    const cur = idx >= 0 ? all[idx] : defaultConfig(deviceId);

    let nextTgToken = cur.encryptedTelegramToken;
    if (input.clearTelegramToken) nextTgToken = undefined;
    else if (input.telegramToken?.trim()) nextTgToken = encryptText(input.telegramToken.trim());

    let nextDiscord = cur.encryptedDiscordWebhook;
    if (input.clearDiscordWebhook) nextDiscord = undefined;
    else if (input.discordWebhook?.trim()) {
      const url = input.discordWebhook.trim();
      if (!/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//i.test(url)) {
        throw new Error('URL Discord Webhook tidak valid');
      }
      nextDiscord = encryptText(url);
    }

    const updated: StoredAlertConfig = {
      ...cur,
      enabled: input.enabled !== undefined ? Boolean(input.enabled) : cur.enabled,
      intervalSec:
        input.intervalSec !== undefined
          ? Math.max(30, Math.min(3600, Math.floor(Number(input.intervalSec))))
          : cur.intervalSec,
      cooldownMin:
        input.cooldownMin !== undefined
          ? Math.max(1, Math.min(1440, Math.floor(Number(input.cooldownMin))))
          : cur.cooldownMin,
      maxTempC:
        input.maxTempC !== undefined
          ? Math.max(40, Math.min(100, Number(input.maxTempC)))
          : cur.maxTempC,
      maxDiskPercent:
        input.maxDiskPercent !== undefined
          ? Math.max(30, Math.min(99, Number(input.maxDiskPercent)))
          : cur.maxDiskPercent,
      maxVarLogPercent:
        input.maxVarLogPercent !== undefined
          ? Math.max(30, Math.min(99, Number(input.maxVarLogPercent)))
          : cur.maxVarLogPercent,
      watchedServices: Array.isArray(input.watchedServices)
        ? Array.from(new Set(input.watchedServices.filter(Boolean).map(assertValidServiceName)))
        : cur.watchedServices,
      autoRestartServices:
        input.autoRestartServices !== undefined
          ? Boolean(input.autoRestartServices)
          : cur.autoRestartServices,
      encryptedTelegramToken: nextTgToken,
      telegramChatId:
        input.telegramChatId !== undefined ? input.telegramChatId.trim() : cur.telegramChatId,
      encryptedDiscordWebhook: nextDiscord,
      updatedAt: new Date().toISOString(),
    };

    const nextAll = [...all];
    if (idx >= 0) nextAll[idx] = updated;
    else nextAll.push(updated);
    writeAll(nextAll);
    return toPublicAlertConfig(updated);
  },

  recordEvent(
    deviceId: string,
    key: string | null,
    event: Omit<AlertEventEntry, 'id' | 'timestamp' | 'deviceId'>
  ): void {
    const all = readAll();
    const idx = all.findIndex((a) => a.deviceId === deviceId);
    const cur = idx >= 0 ? all[idx] : defaultConfig(deviceId);
    const now = new Date().toISOString();
    const entry: AlertEventEntry = {
      id: crypto.randomUUID(),
      timestamp: now,
      deviceId,
      ...event,
    };
    const nextAll = [...all];
    const nextCur: StoredAlertConfig = {
      ...cur,
      events: [entry, ...(cur.events || [])].slice(0, MAX_EVENTS),
      lastSentByKey: key ? { ...(cur.lastSentByKey || {}), [key]: now } : cur.lastSentByKey || {},
      updatedAt: now,
    };
    if (idx >= 0) nextAll[idx] = nextCur;
    else nextAll.push(nextCur);
    writeAll(nextAll);
  },
};
