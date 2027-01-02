import path from 'path';
import { DATA_DIR, decryptText, encryptText } from '../utils/crypto';
import { createJsonFileCache } from '../utils/jsonFileCache';

export interface GdriveRemoteMeta {
  email?: string;
  connectedAt: string;
  authMode?: 'rclone_web' | 'oauth_direct' | 'detected';
}

export interface StoredGdriveConfig {
  deviceId: string;
  clientId?: string;
  clientSecretEnc?: string;
  defaultRemote?: string;
  defaultFolder?: string;
  remotes: Record<string, GdriveRemoteMeta>;
  updatedAt: string;
}

export interface PublicGdriveConfig {
  clientId: string;
  hasClientId: boolean;
  hasClientSecret: boolean;
  usingEnvCredentials: boolean;
  defaultRemote: string;
  defaultFolder: string;
  remotes: Record<string, GdriveRemoteMeta>;
  updatedAt: string | null;
}

const STORE_FILE = path.join(DATA_DIR, 'gdrive.json');
const gdriveCache = createJsonFileCache<StoredGdriveConfig[]>(STORE_FILE, () => []);

function readAll(): StoredGdriveConfig[] {
  const parsed = gdriveCache.read();
  return Array.isArray(parsed) ? parsed : [];
}

function writeAll(items: StoredGdriveConfig[]): void {
  gdriveCache.write(items);
}

export const gdriveStore = {
  get(deviceId: string): StoredGdriveConfig | null {
    return readAll().find((x) => x.deviceId === deviceId) || null;
  },

  getPublic(deviceId: string): PublicGdriveConfig {
    const rec = this.get(deviceId);
    const envClientId = (process.env.GOOGLE_DRIVE_CLIENT_ID || '').trim();
    const envClientSecret = (process.env.GOOGLE_DRIVE_CLIENT_SECRET || '').trim();
    const savedClientId = (rec?.clientId || '').trim();
    const hasSavedSecret = Boolean(rec?.clientSecretEnc);
    const usingEnvCredentials =
      !savedClientId && !hasSavedSecret && Boolean(envClientId && envClientSecret);

    return {
      clientId: savedClientId || '',
      hasClientId: Boolean(savedClientId || envClientId),
      hasClientSecret: hasSavedSecret || Boolean(envClientSecret),
      usingEnvCredentials,
      defaultRemote: rec?.defaultRemote || 'gdrive',
      defaultFolder: rec?.defaultFolder || 'MyLight-Backups',
      remotes: rec?.remotes || {},
      updatedAt: rec?.updatedAt || null,
    };
  },

  getOAuthCredentials(deviceId: string): { clientId: string; clientSecret: string } | null {
    const rec = this.get(deviceId);
    let clientId = (rec?.clientId || '').trim();
    let clientSecret = '';
    if (rec?.clientSecretEnc) {
      try {
        clientSecret = decryptText(rec.clientSecretEnc).trim();
      } catch {
        clientSecret = '';
      }
    }
    if (!clientId) clientId = (process.env.GOOGLE_DRIVE_CLIENT_ID || '').trim();
    if (!clientSecret) clientSecret = (process.env.GOOGLE_DRIVE_CLIENT_SECRET || '').trim();
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret };
  },

  saveOAuthConfig(
    deviceId: string,
    payload: {
      clientId?: string;
      clientSecret?: string;
      clearCredentials?: boolean;
      defaultRemote?: string;
      defaultFolder?: string;
    }
  ): StoredGdriveConfig {
    const items = [...readAll()];
    const idx = items.findIndex((x) => x.deviceId === deviceId);
    const existing = idx >= 0 ? items[idx] : null;
    const now = new Date().toISOString();

    const next: StoredGdriveConfig = {
      deviceId,
      clientId: payload.clearCredentials
        ? undefined
        : payload.clientId !== undefined
          ? payload.clientId.trim() || undefined
          : existing?.clientId,
      clientSecretEnc: payload.clearCredentials
        ? undefined
        : payload.clientSecret && payload.clientSecret.trim()
          ? encryptText(payload.clientSecret.trim())
          : existing?.clientSecretEnc,
      defaultRemote:
        payload.defaultRemote !== undefined
          ? payload.defaultRemote.trim() || 'gdrive'
          : existing?.defaultRemote || 'gdrive',
      defaultFolder:
        payload.defaultFolder !== undefined
          ? payload.defaultFolder.trim() || 'MyLight-Backups'
          : existing?.defaultFolder || 'MyLight-Backups',
      remotes: existing?.remotes || {},
      updatedAt: now,
    };

    if (idx >= 0) items[idx] = next;
    else items.push(next);
    writeAll(items);
    return next;
  },

  recordRemote(deviceId: string, remoteName: string, meta: GdriveRemoteMeta): void {
    const items = [...readAll()];
    const idx = items.findIndex((x) => x.deviceId === deviceId);
    const existing = idx >= 0 ? items[idx] : null;
    const now = new Date().toISOString();
    const remotes = { ...(existing?.remotes || {}), [remoteName]: meta };
    const next: StoredGdriveConfig = {
      deviceId,
      clientId: existing?.clientId,
      clientSecretEnc: existing?.clientSecretEnc,
      defaultRemote: existing?.defaultRemote || remoteName,
      defaultFolder: existing?.defaultFolder || 'MyLight-Backups',
      remotes,
      updatedAt: now,
    };
    if (idx >= 0) items[idx] = next;
    else items.push(next);
    writeAll(items);
  },

  removeRemote(deviceId: string, remoteName: string): void {
    const items = [...readAll()];
    const idx = items.findIndex((x) => x.deviceId === deviceId);
    if (idx < 0) return;
    const remotes = { ...(items[idx].remotes || {}) };
    delete remotes[remoteName];
    items[idx] = {
      ...items[idx],
      remotes,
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
