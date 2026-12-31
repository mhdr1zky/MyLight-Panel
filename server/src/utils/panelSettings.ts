import { execFile } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { promisify } from 'util';
import { getConfiguredBasePath, normalizeBasePath } from './basePath';
import { detectLocalIps, detectLocalSshPort } from './localServer';

const execFileAsync = promisify(execFile);

export const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
export const ENV_FILE_PATH = path.join(APP_ROOT, '.env');

const UFW_CANDIDATES = ['/usr/sbin/ufw', '/sbin/ufw', '/usr/bin/ufw', '/bin/ufw'];
const FROM_SAFE_REGEX = /^[0-9a-fA-F.:/]{1,45}$/;
const PORT_SPEC_REGEX = /^(\d{1,5})(?::(\d{1,5}))?$/;

export type UfwProto = 'tcp' | 'udp' | 'any';
export type UfwAction = 'ALLOW' | 'DENY' | 'REJECT' | 'LIMIT';

export interface UfwRule {
  index: number;
  to: string;
  action: string;
  from: string;
  v6: boolean;
  comment: string;
  raw: string;
}

export interface UfwStatusInfo {
  available: boolean;
  active: boolean;
  canManage: boolean;
  isRoot: boolean;
  port: number;
  portAllowed: boolean;
  sshPort: number;
  rules: UfwRule[];
  raw: string;
  error: string | null;
}

export interface EnvSummary {
  path: string;
  exists: boolean;
  writable: boolean;
  values: Record<string, string>;
}

function isRunningAsRoot(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

export function findUfwBinary(): string | null {
  if (process.platform !== 'linux') return null;
  for (const candidate of UFW_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }
  return null;
}

async function runUfw(
  args: string[],
  timeout = 15000
): Promise<{ stdout: string; stderr: string; code: number }> {
  const bin = findUfwBinary();
  if (!bin) {
    throw new Error('Perintah UFW tidak ditemukan di server ini.');
  }

  const useSudo = !isRunningAsRoot();
  const cmd = useSudo ? 'sudo' : bin;
  const fullArgs = useSudo ? ['-n', bin, ...args] : args;

  try {
    const { stdout, stderr } = await execFileAsync(cmd, fullArgs, {
      timeout,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    });
    return { stdout: String(stdout || ''), stderr: String(stderr || ''), code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
    return {
      stdout: String(e.stdout || ''),
      stderr: String(e.stderr || e.message || ''),
      code: typeof e.code === 'number' ? e.code : 1,
    };
  }
}

export function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function readEnvSummary(): EnvSummary {
  const exists = fs.existsSync(ENV_FILE_PATH);
  let writable = false;
  try {
    if (exists) {
      fs.accessSync(ENV_FILE_PATH, fs.constants.W_OK);
      writable = true;
    } else {
      fs.accessSync(APP_ROOT, fs.constants.W_OK);
      writable = true;
    }
  } catch {
    writable = false;
  }

  let values: Record<string, string> = {};
  if (exists) {
    try {
      values = parseEnvFile(fs.readFileSync(ENV_FILE_PATH, 'utf8'));
    } catch {
      values = {};
    }
  }

  return {
    path: ENV_FILE_PATH,
    exists,
    writable,
    values,
  };
}

export function updateEnvValues(updates: Record<string, string | null>): void {
  const existingContent = fs.existsSync(ENV_FILE_PATH)
    ? fs.readFileSync(ENV_FILE_PATH, 'utf8')
    : '';
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  const handled = new Set<string>();
  const nextLines: string[] = [];

  for (const line of lines) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (!match) {
      nextLines.push(line);
      continue;
    }
    const key = match[1];
    if (!(key in updates)) {
      nextLines.push(line);
      continue;
    }
    handled.add(key);
    const val = updates[key];
    if (val === null) {
      continue;
    }
    nextLines.push(`${key}=${val}`);
  }

  for (const [key, val] of Object.entries(updates)) {
    if (handled.has(key) || val === null) continue;
    nextLines.push(`${key}=${val}`);
  }

  while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
    nextLines.pop();
  }

  const finalContent = `${nextLines.join('\n')}\n`;
  const tmpPath = `${ENV_FILE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, finalContent, { mode: 0o600 });
  fs.renameSync(tmpPath, ENV_FILE_PATH);
  try {
    fs.chmodSync(ENV_FILE_PATH, 0o600);
  } catch {
    // ignore on Windows
  }
}

export function validatePortNumber(raw: unknown): number | null {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return null;
  return num;
}

export function validatePortSpec(raw: unknown): { ok: true; spec: string } | { ok: false; error: string } {
  const spec = String(raw ?? '').trim();
  const match = PORT_SPEC_REGEX.exec(spec);
  if (!match) {
    return { ok: false, error: 'Format port tidak valid. Gunakan angka (mis. 8888) atau rentang (mis. 3000:3010).' };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  if (start < 1 || start > 65535 || end < 1 || end > 65535 || end < start) {
    return { ok: false, error: 'Rentang port harus antara 1 sampai 65535.' };
  }
  return { ok: true, spec: match[2] ? `${start}:${end}` : `${start}` };
}

export function sanitizeComment(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\r\n"'`\\;]/g, '')
    .trim()
    .slice(0, 60);
}

export function isPortAvailable(port: number, host = '0.0.0.0'): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => {
      resolve(false);
    });
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, host);
  });
}

export async function suggestFreePort(host = '0.0.0.0'): Promise<number> {
  for (let i = 0; i < 30; i++) {
    const candidate = 10000 + Math.floor(Math.random() * 40000);
    if (await isPortAvailable(candidate, host)) {
      return candidate;
    }
  }
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 8888;
      srv.close(() => resolve(port));
    });
  });
}

export function parseUfwNumbered(raw: string): { active: boolean; rules: UfwRule[] } {
  const active = /Status:\s*active/i.test(raw);
  const rules: UfwRule[] = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('[')) continue;

    // Extract optional comment after '#'
    let body = line;
    let comment = '';
    const hashIdx = line.indexOf('#');
    if (hashIdx >= 0) {
      comment = line.slice(hashIdx + 1).trim();
      body = line.slice(0, hashIdx).trim();
    }

    const match = /^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW IN|DENY IN|REJECT IN|LIMIT IN|ALLOW OUT|DENY OUT|REJECT OUT|LIMIT OUT|ALLOW|DENY|REJECT|LIMIT)\s+(.+)$/i.exec(
      body
    );
    if (!match) continue;

    const index = Number(match[1]);
    const to = match[2].trim();
    const action = match[3].trim().toUpperCase();
    const from = match[4].trim();
    const v6 = /\(v6\)/i.test(to) || /\(v6\)/i.test(from);

    rules.push({ index, to, action, from, v6, comment, raw: line });
  }

  return { active, rules };
}

function ruleMatchesPort(rule: UfwRule, port: number, proto: 'tcp' | 'udp' = 'tcp'): boolean {
  const cleanedTo = rule.to.replace(/\(v6\)/gi, '').trim().toLowerCase();
  const base = cleanedTo.split(/\s+/)[0] || '';
  const [portPart, protoPart] = base.split('/');

  if (protoPart && protoPart !== proto) return false;
  if (!portPart) return false;

  if (/^\d+$/.test(portPart)) {
    return Number(portPart) === port;
  }
  const rangeMatch = /^(\d+):(\d+)$/.exec(portPart);
  if (rangeMatch) {
    const start = Number(rangeMatch[1]);
    const end = Number(rangeMatch[2]);
    return port >= start && port <= end;
  }
  return false;
}

export function isPortAllowedInUfw(rules: UfwRule[], port: number, proto: 'tcp' | 'udp' = 'tcp'): boolean {
  return rules.some((rule) => {
    if (rule.v6) return false;
    if (!rule.action.startsWith('ALLOW')) return false;
    return ruleMatchesPort(rule, port, proto);
  });
}

export function getSshPortSafe(): number {
  return process.platform === 'linux' ? detectLocalSshPort() : 22;
}

export async function getUfwStatus(checkPort: number): Promise<UfwStatusInfo> {
  const sshPort = getSshPortSafe();
  const isRoot = isRunningAsRoot();
  const bin = findUfwBinary();

  if (!bin) {
    return {
      available: false,
      active: false,
      canManage: false,
      isRoot,
      port: checkPort,
      portAllowed: false,
      sshPort,
      rules: [],
      raw: '',
      error: process.platform !== 'linux' ? 'UFW hanya tersedia di server Linux.' : null,
    };
  }

  const res = await runUfw(['status', 'numbered']);
  if (res.code !== 0) {
    const errText = (res.stderr || res.stdout || 'Gagal membaca status UFW.').trim();
    const isPerm = /permission|root|sudo|password/i.test(errText);
    return {
      available: true,
      active: false,
      canManage: false,
      isRoot,
      port: checkPort,
      portAllowed: false,
      sshPort,
      rules: [],
      raw: '',
      error: isPerm
        ? 'Izin root/sudo diperlukan untuk membaca dan mengubah UFW.'
        : errText,
    };
  }

  const { active, rules } = parseUfwNumbered(res.stdout);
  const portAllowed = !active || isPortAllowedInUfw(rules, checkPort, 'tcp');

  return {
    available: true,
    active,
    canManage: true,
    isRoot,
    port: checkPort,
    portAllowed,
    sshPort,
    rules,
    raw: res.stdout.trim(),
    error: null,
  };
}

export async function applyUfwRule(params: {
  action: 'allow' | 'deny';
  port: string;
  proto?: UfwProto;
  from?: string;
  comment?: string;
  force?: boolean;
}): Promise<{ ok: true; output: string }> {
  const specCheck = validatePortSpec(params.port);
  if (!specCheck.ok) {
    throw new Error(specCheck.error);
  }

  const proto: UfwProto =
    params.proto === 'udp' || params.proto === 'any' ? params.proto : 'tcp';
  const fromRaw = String(params.from || '').trim();
  const comment = sanitizeComment(params.comment);

  if (fromRaw && fromRaw.toLowerCase() !== 'any' && !FROM_SAFE_REGEX.test(fromRaw)) {
    throw new Error('Alamat sumber (From IP/CIDR) tidak valid.');
  }

  if (params.action === 'deny' && !params.force) {
    const sshPort = getSshPortSafe();
    const [startStr, endStr] = specCheck.spec.split(':');
    const start = Number(startStr);
    const end = endStr ? Number(endStr) : start;
    if (sshPort >= start && sshPort <= end && proto !== 'udp') {
      throw new Error(
        `Aksi diblokir untuk keamanan: port ${sshPort} adalah port SSH aktif. Memblokirnya dapat mengunci akses server.`
      );
    }
  }

  const args: string[] = [params.action];
  if (fromRaw && fromRaw.toLowerCase() !== 'any') {
    args.push('from', fromRaw, 'to', 'any', 'port', specCheck.spec);
    if (proto !== 'any') {
      args.push('proto', proto);
    }
  } else {
    args.push(proto === 'any' ? specCheck.spec : `${specCheck.spec}/${proto}`);
  }
  if (comment) {
    args.push('comment', comment);
  }

  const res = await runUfw(args);
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || 'Gagal mengubah aturan UFW.').trim());
  }
  return { ok: true, output: (res.stdout || res.stderr || 'Rule UFW berhasil diperbarui.').trim() };
}

export async function deleteUfwRule(
  ruleNumber: number,
  force = false
): Promise<{ ok: true; output: string }> {
  if (!Number.isInteger(ruleNumber) || ruleNumber < 1) {
    throw new Error('Nomor rule UFW tidak valid.');
  }

  const status = await getUfwStatus(Number(process.env.PORT) || 4100);
  const target = status.rules.find((r) => r.index === ruleNumber);
  if (!target) {
    throw new Error(`Rule UFW #${ruleNumber} tidak ditemukan.`);
  }

  if (
    !force &&
    target.action.startsWith('ALLOW') &&
    ruleMatchesPort(target, status.sshPort, 'tcp')
  ) {
    throw new Error(
      `Rule #${ruleNumber} mengizinkan port SSH (${status.sshPort}). Hapus hanya jika Anda yakin memiliki rule SSH cadangan.`
    );
  }

  const res = await runUfw(['--force', 'delete', String(ruleNumber)]);
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || 'Gagal menghapus rule UFW.').trim());
  }
  return { ok: true, output: (res.stdout || res.stderr || `Rule #${ruleNumber} dihapus.`).trim() };
}

export async function setUfwEnabled(
  enable: boolean,
  panelPort: number,
  panelHost: string
): Promise<{ ok: true; output: string }> {
  if (enable) {
    // Always protect SSH access and panel port before turning UFW on
    const sshPort = getSshPortSafe();
    await applyUfwRule({
      action: 'allow',
      port: String(sshPort),
      proto: 'tcp',
      comment: 'SSH',
    }).catch(() => null);

    if (panelHost === '0.0.0.0') {
      await applyUfwRule({
        action: 'allow',
        port: String(panelPort),
        proto: 'tcp',
        comment: 'MyLight Panel',
      }).catch(() => null);
    }

    const res = await runUfw(['--force', 'enable']);
    if (res.code !== 0) {
      throw new Error((res.stderr || res.stdout || 'Gagal mengaktifkan UFW.').trim());
    }
    return { ok: true, output: (res.stdout || 'UFW diaktifkan.').trim() };
  }

  const res = await runUfw(['disable']);
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || 'Gagal menonaktifkan UFW.').trim());
  }
  return { ok: true, output: (res.stdout || 'UFW dinonaktifkan.').trim() };
}

export async function ensurePanelPortOpenInUfw(
  port: number,
  comment = 'MyLight Panel'
): Promise<{ changed: boolean; skippedReason?: string; error?: string }> {
  const status = await getUfwStatus(port);
  if (!status.available) {
    return { changed: false, skippedReason: 'UFW tidak terpasang.' };
  }
  if (!status.canManage) {
    return { changed: false, skippedReason: status.error || 'Tidak memiliki izin mengelola UFW.' };
  }
  if (!status.active) {
    return { changed: false, skippedReason: 'UFW tidak aktif.' };
  }
  if (status.portAllowed) {
    return { changed: false, skippedReason: `Port ${port}/tcp sudah diizinkan di UFW.` };
  }

  try {
    await applyUfwRule({
      action: 'allow',
      port: String(port),
      proto: 'tcp',
      comment,
    });
    return { changed: true };
  } catch (err) {
    return {
      changed: false,
      error: err instanceof Error ? err.message : 'Gagal membuka port di UFW.',
    };
  }
}

export function getSuggestedPanelUrls(
  port: number,
  host: string,
  gateCode: string,
  basePath?: string
): string[] {
  const normalizedBase =
    basePath !== undefined ? normalizeBasePath(basePath) : getConfiguredBasePath();
  const suffix = gateCode
    ? `${normalizedBase}/${gateCode}`
    : normalizedBase
      ? `${normalizedBase}/`
      : '';
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
    return [`http://127.0.0.1:${port}${suffix}`];
  }
  const ips = detectLocalIps();
  if (ips.length === 0) {
    return [`http://127.0.0.1:${port}${suffix}`];
  }
  return ips.map((ip) => `http://${ip}:${port}${suffix}`);
}
