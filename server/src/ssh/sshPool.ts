import { spawn } from 'child_process';
import { Client, type ClientChannel, type ConnectConfig } from 'ssh2';
import type { AuthType, ConnectionStatus, DecryptedDeviceProfile } from '../types';
import { deviceStore } from '../store/deviceStore';
import { assertValidHost, assertValidPort, assertValidUsername, shellQuote } from '../utils/sanitize';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const DEFAULT_SSH_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const SSH_REAPER_INTERVAL_MS = 60 * 1000;

interface PoolEntry {
  client: Client;
  ready: boolean;
  username: string;
  useSudo: boolean;
  lastUsedAt: number;
  activeShells: number;
}

interface ExecResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface TestConnectionInput {
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  secret: string;
  passphrase?: string;
}

export interface TestConnectionResult {
  ok: true;
  latencyMs: number;
  hostname: string;
  os: string;
  model: string;
}

function buildConnectConfig(target: {
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  secret: string;
  passphrase?: string;
}): ConnectConfig {
  const base: ConnectConfig = {
    host: assertValidHost(target.host),
    port: assertValidPort(target.port),
    username: assertValidUsername(target.username),
    readyTimeout: 12000,
    keepaliveInterval: 15000,
    keepaliveCountMax: 3,
  };

  if (target.authType === 'privateKey') {
    base.privateKey = target.secret;
    if (target.passphrase) {
      base.passphrase = target.passphrase;
    }
  } else {
    base.password = target.secret;
  }

  return base;
}

function execOnClient(
  client: Client,
  command: string,
  timeoutMs = 15000,
  onChunk?: (chunk: string, isStderr: boolean) => void
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`SSH command timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    client.exec(command, (err, stream) => {
      if (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
        return;
      }

      stream.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stdout += text;
        onChunk?.(text, false);
      });

      stream.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderr += text;
        onChunk?.(text, true);
      });

      stream.on('close', (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ stdout, stderr, code: code ?? 0 });
      });

      stream.on('error', (streamErr: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(streamErr);
      });
    });
  });
}

function isLocalFastPathDevice(deviceId: string): boolean {
  if (process.env.MYLIGHT_DISABLE_LOCAL_FASTPATH === '1') return false;
  if (process.platform !== 'linux') return false;
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return false;
  const meta = deviceStore.getConnectionMeta(deviceId);
  if (!meta) return false;
  return LOOPBACK_HOSTS.has(meta.host.trim().toLowerCase()) && meta.username === 'root';
}

function getIdleTimeoutMs(): number {
  const raw = Number(process.env.SSH_IDLE_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.max(60_000, Math.floor(raw));
  }
  return DEFAULT_SSH_IDLE_TIMEOUT_MS;
}

function execLocal(
  command: string,
  timeoutMs = 15000,
  onChunk?: (chunk: string, isStderr: boolean) => void
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let killTimer: NodeJS.Timeout | null = null;

    const child = spawn('bash', ['-c', command], {
      env: {
        ...process.env,
        HOME: process.env.HOME || '/root',
        PATH:
          process.env.PATH ||
          '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1000);
      killTimer.unref?.();
      reject(new Error(`Local command timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout += text;
      onChunk?.(text, false);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr += text;
      onChunk?.(text, true);
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ stdout, stderr, code: code ?? 0 });
    });
  });
}

class SshPool {
  private pool = new Map<string, PoolEntry>();
  private pending = new Map<string, Promise<Client>>();
  private reaperTimer: NodeJS.Timeout | null = null;

  private ensureReaper(): void {
    if (this.reaperTimer) return;
    this.reaperTimer = setInterval(() => {
      const idleMs = getIdleTimeoutMs();
      const now = Date.now();
      for (const [deviceId, entry] of this.pool.entries()) {
        if (entry.activeShells === 0 && now - entry.lastUsedAt > idleMs) {
          this.disconnect(deviceId);
        }
      }
      if (this.pool.size === 0 && this.reaperTimer) {
        clearInterval(this.reaperTimer);
        this.reaperTimer = null;
      }
    }, SSH_REAPER_INTERVAL_MS);
    this.reaperTimer.unref?.();
  }

  private stopReaperIfEmpty(): void {
    if (this.pool.size === 0 && this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = null;
    }
  }

  isLocalFastPath(deviceId: string): boolean {
    return isLocalFastPathDevice(deviceId);
  }

  getStatus(deviceId: string): ConnectionStatus {
    if (this.isLocalFastPath(deviceId)) return 'connected';
    const entry = this.pool.get(deviceId);
    if (entry?.ready) return 'connected';
    if (this.pending.has(deviceId)) return 'connecting';
    return 'disconnected';
  }

  private connectDevice(profile: DecryptedDeviceProfile): Promise<Client> {
    return new Promise((resolve, reject) => {
      const client = new Client();
      let done = false;

      const cleanup = () => {
        const current = this.pool.get(profile.id);
        if (current && current.client === client) {
          this.pool.delete(profile.id);
          this.stopReaperIfEmpty();
        }
      };

      client.on('ready', () => {
        done = true;
        this.pool.set(profile.id, {
          client,
          ready: true,
          username: profile.username,
          useSudo: Boolean(profile.useSudo) && profile.username !== 'root',
          lastUsedAt: Date.now(),
          activeShells: 0,
        });
        this.ensureReaper();
        resolve(client);
      });

      client.on('error', (err) => {
        cleanup();
        if (!done) {
          done = true;
          reject(err);
        }
      });

      client.on('end', cleanup);
      client.on('close', cleanup);

      try {
        client.connect(buildConnectConfig(profile));
      } catch (err) {
        cleanup();
        if (!done) {
          done = true;
          reject(err);
        }
      }
    });
  }

  async getClient(deviceId: string): Promise<Client> {
    const existing = this.pool.get(deviceId);
    if (existing?.ready) {
      existing.lastUsedAt = Date.now();
      return existing.client;
    }

    const inFlight = this.pending.get(deviceId);
    if (inFlight) {
      return inFlight;
    }

    const profile = deviceStore.getById(deviceId);
    if (!profile) {
      throw new Error('Server profile tidak ditemukan');
    }

    const promise = this.connectDevice(profile).finally(() => {
      this.pending.delete(deviceId);
    });
    this.pending.set(deviceId, promise);
    return promise;
  }

  disconnect(deviceId: string): void {
    const entry = this.pool.get(deviceId);
    this.pool.delete(deviceId);
    this.stopReaperIfEmpty();
    if (entry) {
      try {
        entry.client.end();
      } catch {
        // ignore close errors
      }
    }
  }

  async exec(
    deviceId: string,
    command: string,
    timeoutMs = 15000,
    onChunk?: (chunk: string, isStderr: boolean) => void
  ): Promise<ExecResult> {
    if (this.isLocalFastPath(deviceId)) {
      return execLocal(command, timeoutMs, onChunk);
    }

    const client = await this.getClient(deviceId);
    const entry = this.pool.get(deviceId);
    if (entry) {
      entry.lastUsedAt = Date.now();
    }
    const wrappedCommand =
      entry?.useSudo && entry.username !== 'root'
        ? `sudo -n bash -c ${shellQuote(command)}`
        : command;
    try {
      return await execOnClient(client, wrappedCommand, timeoutMs, onChunk);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/Not connected|Channel open failure|closed|ECONNRESET/i.test(msg)) {
        this.disconnect(deviceId);
      }
      throw err;
    }
  }

  async openShell(deviceId: string, cols = 100, rows = 30): Promise<ClientChannel> {
    const client = await this.getClient(deviceId);
    const entry = this.pool.get(deviceId);
    if (entry) {
      entry.lastUsedAt = Date.now();
    }
    return new Promise((resolve, reject) => {
      client.shell(
        {
          term: 'xterm-256color',
          cols: Math.max(20, Math.min(300, Math.floor(cols))),
          rows: Math.max(10, Math.min(120, Math.floor(rows))),
        },
        (err, stream) => {
          if (err) return reject(err);
          const activeEntry = this.pool.get(deviceId);
          if (activeEntry && activeEntry.client === client) {
            activeEntry.activeShells += 1;
            activeEntry.lastUsedAt = Date.now();
            let decremented = false;
            const onDone = () => {
              if (decremented) return;
              decremented = true;
              activeEntry.activeShells = Math.max(0, activeEntry.activeShells - 1);
              activeEntry.lastUsedAt = Date.now();
            };
            stream.once('close', onDone);
            stream.once('end', onDone);
          }
          resolve(stream);
        }
      );
    });
  }

  async testConnection(input: TestConnectionInput): Promise<TestConnectionResult> {
    const started = Date.now();
    const client = new Client();

    try {
      await new Promise<void>((resolve, reject) => {
        client.on('ready', () => resolve());
        client.on('error', (err) => reject(err));
        client.connect(buildConnectConfig(input));
      });

      const latencyMs = Date.now() - started;
      const probeCmd = [
        'hostname 2>/dev/null || echo unknown',
        '(grep -m1 "^PRETTY_NAME=" /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d \'"\') || uname -s',
        'tr -d "\\0" < /proc/device-tree/model 2>/dev/null || uname -m',
      ].join('; echo "---SEP---"; ');

      const res = await execOnClient(client, probeCmd, 10000);
      const parts = res.stdout.split('---SEP---').map((s) => s.trim());

      return {
        ok: true,
        latencyMs,
        hostname: parts[0] || input.host,
        os: parts[1] || 'Linux',
        model: parts[2] || 'Generic Linux',
      };
    } finally {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
  }
}

export const sshPool = new SshPool();
