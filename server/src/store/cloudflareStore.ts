import fs from 'fs';
import path from 'path';
import { DATA_DIR, decryptText, encryptText } from '../utils/crypto';

export interface StoredCloudflareAuth {
  deviceId: string;
  apiTokenEnc?: string;
  tokenLabel?: string;
  accountId?: string;
  accountName?: string;
  tokenStatus?: 'valid' | 'invalid' | 'unknown';
  selectedTunnelId?: string;
  selectedTunnelName?: string;
  updatedAt: string;
}

export interface PublicCloudflareAuth {
  connected: boolean;
  tokenLabel: string | null;
  accountId: string | null;
  accountName: string | null;
  tokenStatus: 'valid' | 'invalid' | 'unknown';
  selectedTunnelId: string | null;
  selectedTunnelName: string | null;
  updatedAt: string | null;
}

const STORE_FILE = path.join(DATA_DIR, 'cloudflare.json');

function ensureDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function readAll(): StoredCloudflareAuth[] {
  ensureDir();
  if (!fs.existsSync(STORE_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(items: StoredCloudflareAuth[]): void {
  ensureDir();
  const tmp = `${STORE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(items, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, STORE_FILE);
}

function maskToken(token: string): string {
  const clean = token.trim();
  if (clean.length <= 8) return '****';
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

export function toPublicCloudflareAuth(record: StoredCloudflareAuth | null): PublicCloudflareAuth {
  if (!record || !record.apiTokenEnc) {
    return {
      connected: false,
      tokenLabel: null,
      accountId: null,
      accountName: null,
      tokenStatus: 'unknown',
      selectedTunnelId: record?.selectedTunnelId || null,
      selectedTunnelName: record?.selectedTunnelName || null,
      updatedAt: record?.updatedAt || null,
    };
  }
  return {
    connected: true,
    tokenLabel: record.tokenLabel || '****',
    accountId: record.accountId || null,
    accountName: record.accountName || null,
    tokenStatus: record.tokenStatus || 'unknown',
    selectedTunnelId: record.selectedTunnelId || null,
    selectedTunnelName: record.selectedTunnelName || null,
    updatedAt: record.updatedAt,
  };
}

export const cloudflareStore = {
  get(deviceId: string): StoredCloudflareAuth | null {
    return readAll().find((x) => x.deviceId === deviceId) || null;
  },

  getPublic(deviceId: string): PublicCloudflareAuth {
    return toPublicCloudflareAuth(this.get(deviceId));
  },

  getApiToken(deviceId: string): string | null {
    const rec = this.get(deviceId);
    if (!rec?.apiTokenEnc) return null;
    try {
      return decryptText(rec.apiTokenEnc);
    } catch {
      return null;
    }
  },

  saveApiAuth(
    deviceId: string,
    payload: {
      apiToken?: string;
      accountId?: string;
      accountName?: string;
      tokenStatus?: 'valid' | 'invalid' | 'unknown';
      selectedTunnelId?: string;
      selectedTunnelName?: string;
    }
  ): StoredCloudflareAuth {
    const items = readAll();
    const idx = items.findIndex((x) => x.deviceId === deviceId);
    const existing = idx >= 0 ? items[idx] : null;
    const now = new Date().toISOString();

    const next: StoredCloudflareAuth = {
      deviceId,
      apiTokenEnc: payload.apiToken ? encryptText(payload.apiToken.trim()) : existing?.apiTokenEnc,
      tokenLabel: payload.apiToken ? maskToken(payload.apiToken) : existing?.tokenLabel,
      accountId: payload.accountId !== undefined ? payload.accountId : existing?.accountId,
      accountName: payload.accountName !== undefined ? payload.accountName : existing?.accountName,
      tokenStatus: payload.tokenStatus !== undefined ? payload.tokenStatus : existing?.tokenStatus || 'unknown',
      selectedTunnelId:
        payload.selectedTunnelId !== undefined ? payload.selectedTunnelId : existing?.selectedTunnelId,
      selectedTunnelName:
        payload.selectedTunnelName !== undefined ? payload.selectedTunnelName : existing?.selectedTunnelName,
      updatedAt: now,
    };

    if (idx >= 0) {
      items[idx] = next;
    } else {
      items.push(next);
    }
    writeAll(items);
    return next;
  },

  clearApiAuth(deviceId: string): void {
    const items = readAll();
    const idx = items.findIndex((x) => x.deviceId === deviceId);
    if (idx < 0) return;
    items[idx] = {
      deviceId,
      selectedTunnelId: undefined,
      selectedTunnelName: undefined,
      updatedAt: new Date().toISOString(),
    };
    writeAll(items);
  },

  removeDevice(deviceId: string): void {
    const items = readAll();
    const next = items.filter((x) => x.deviceId !== deviceId);
    if (next.length !== items.length) writeAll(next);
  },
};
