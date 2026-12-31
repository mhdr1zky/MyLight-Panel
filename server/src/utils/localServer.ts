import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { ConnectionStatus, PublicDeviceProfile } from '../types';
import { deviceStore } from '../store/deviceStore';
import { sshPool } from '../ssh/sshPool';
import { DATA_DIR } from './crypto';

const LOCAL_KEY_DIR = path.join(DATA_DIR, 'local_ssh');
const LOCAL_KEY_PATH = path.join(LOCAL_KEY_DIR, 'id_ed25519');
const LOCAL_PUB_PATH = `${LOCAL_KEY_PATH}.pub`;
const LOCAL_KEY_COMMENT = 'mylight-panel-local';
const ROOT_SSH_DIR = '/root/.ssh';
const ROOT_AUTHORIZED_KEYS = path.join(ROOT_SSH_DIR, 'authorized_keys');

export interface LocalServerInfo {
  isLinux: boolean;
  hostname: string;
  ips: string[];
  sshPort: number;
  currentUser: string;
  canAutoRegister: boolean;
  hasLocalDevice: boolean;
}

function isRunningAsRoot(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

function parseSshPortFromFile(filePath: string): number | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const match = /^Port\s+(\d+)\s*$/i.exec(line);
      if (match) {
        const port = Number(match[1]);
        if (Number.isInteger(port) && port >= 1 && port <= 65535) {
          return port;
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function detectLocalSshPort(): number {
  const dropInDir = '/etc/ssh/sshd_config.d';
  if (fs.existsSync(dropInDir)) {
    try {
      const files = fs
        .readdirSync(dropInDir)
        .filter((f) => f.endsWith('.conf'))
        .sort();
      for (const file of files) {
        const port = parseSshPortFromFile(path.join(dropInDir, file));
        if (port !== null) return port;
      }
    } catch {
      // ignore permission/read errors
    }
  }
  return parseSshPortFromFile('/etc/ssh/sshd_config') ?? 22;
}

export function detectLocalIps(): string[] {
  const ips: string[] = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        ips.push(entry.address);
      }
    }
  }
  return Array.from(new Set(ips));
}

export function isLoopbackAddress(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

export function findLocalDevice(devices: PublicDeviceProfile[]): PublicDeviceProfile | null {
  return devices.find((d) => isLoopbackAddress(d.host)) || null;
}

function hasSshKeygen(): boolean {
  try {
    execFileSync('ssh-keygen', ['-V'], { stdio: 'ignore' });
    return true;
  } catch {
    // Some OpenSSH versions exit non-zero on -V, check binary directly
    return (
      fs.existsSync('/usr/bin/ssh-keygen') ||
      fs.existsSync('/bin/ssh-keygen')
    );
  }
}

export function getLocalServerInfo(statusFn: (id: string) => ConnectionStatus): LocalServerInfo {
  const isLinux = process.platform === 'linux';
  const devices = deviceStore.listPublic(statusFn);
  const currentUser = (() => {
    try {
      return os.userInfo().username || 'root';
    } catch {
      return 'root';
    }
  })();

  const hasLocalDevice = Boolean(findLocalDevice(devices));
  const canAutoRegister =
    isLinux &&
    isRunningAsRoot() &&
    fs.existsSync('/etc/ssh/sshd_config') &&
    hasSshKeygen();

  return {
    isLinux,
    hostname: os.hostname() || 'localhost',
    ips: detectLocalIps(),
    sshPort: isLinux ? detectLocalSshPort() : 22,
    currentUser,
    canAutoRegister,
    hasLocalDevice,
  };
}

function ensureLocalSshKey(): { privateKey: string; publicKey: string } {
  fs.mkdirSync(LOCAL_KEY_DIR, { recursive: true, mode: 0o700 });

  if (!fs.existsSync(LOCAL_KEY_PATH) || !fs.existsSync(LOCAL_PUB_PATH)) {
    if (fs.existsSync(LOCAL_KEY_PATH)) fs.unlinkSync(LOCAL_KEY_PATH);
    if (fs.existsSync(LOCAL_PUB_PATH)) fs.unlinkSync(LOCAL_PUB_PATH);

    execFileSync(
      'ssh-keygen',
      ['-t', 'ed25519', '-N', '', '-C', LOCAL_KEY_COMMENT, '-f', LOCAL_KEY_PATH],
      { stdio: 'pipe' }
    );
    fs.chmodSync(LOCAL_KEY_PATH, 0o600);
    fs.chmodSync(LOCAL_PUB_PATH, 0o644);
  }

  const privateKey = fs.readFileSync(LOCAL_KEY_PATH, 'utf8');
  const publicKey = fs.readFileSync(LOCAL_PUB_PATH, 'utf8').trim();

  fs.mkdirSync(ROOT_SSH_DIR, { recursive: true, mode: 0o700 });
  const existingKeys = fs.existsSync(ROOT_AUTHORIZED_KEYS)
    ? fs.readFileSync(ROOT_AUTHORIZED_KEYS, 'utf8')
    : '';

  const keyBody = publicKey.split(/\s+/)[1] || publicKey;
  if (!existingKeys.includes(keyBody)) {
    const prefix = existingKeys.length > 0 && !existingKeys.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(ROOT_AUTHORIZED_KEYS, `${existingKeys}${prefix}${publicKey}\n`, {
      mode: 0o600,
    });
  } else {
    fs.chmodSync(ROOT_AUTHORIZED_KEYS, 0o600);
  }

  return { privateKey, publicKey };
}

export async function registerLocalDevice(
  statusFn: (id: string) => ConnectionStatus
): Promise<{ device: PublicDeviceProfile; created: boolean }> {
  const existing = findLocalDevice(deviceStore.listPublic(statusFn));
  if (existing) {
    return { device: existing, created: false };
  }

  if (process.platform !== 'linux') {
    throw new Error('Deteksi otomatis server lokal hanya tersedia di Linux.');
  }
  if (!isRunningAsRoot()) {
    throw new Error(
      'MyLight Panel tidak berjalan sebagai root. Tambahkan server 127.0.0.1 secara manual dengan kredensial SSH.'
    );
  }
  if (!hasSshKeygen()) {
    throw new Error(
      'Perintah ssh-keygen tidak ditemukan. Tambahkan server 127.0.0.1 secara manual.'
    );
  }

  const sshPort = detectLocalSshPort();
  const hostname = os.hostname() || 'Server Lokal';
  const { privateKey } = ensureLocalSshKey();

  try {
    await sshPool.testConnection({
      host: '127.0.0.1',
      port: sshPort,
      username: 'root',
      authType: 'privateKey',
      secret: privateKey,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Gagal terhubung ke SSH lokal (127.0.0.1:${sshPort}): ${reason}. Pastikan layanan sshd aktif dan PermitRootLogin diizinkan (prohibit-password/yes), atau tambahkan server secara manual.`
    );
  }

  const device = deviceStore.create(
    {
      name: `${hostname} (Local)`,
      host: '127.0.0.1',
      port: sshPort,
      username: 'root',
      useSudo: false,
      authType: 'privateKey',
      secret: privateKey,
      group: 'Local',
      notes: 'Server lokal tempat MyLight Panel berjalan (terdeteksi otomatis)',
    },
    statusFn
  );

  return { device, created: true };
}
