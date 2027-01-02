import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream as WebReadableStream } from 'stream/web';
import { promisify } from 'util';
import { DATA_DIR } from './utils/crypto';

const execFileAsync = promisify(execFile);

const APP_ROOT = path.resolve(__dirname, '..', '..');
const UPDATES_CONFIG_PATH = path.join(DATA_DIR, 'updates.json');
const ASSET_NAME = 'mylight-panel-prebuilt.tar.gz';
const CHECKSUM_NAME = 'mylight-panel-prebuilt.tar.gz.sha256';
const CACHE_TTL_MS = 10 * 60 * 1000;
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface UpdateConfig {
  autoCheck: boolean;
  autoApply: boolean;
  lastCheckedAt: string | null;
  lastAutoUpdatedTo: string | null;
}

export interface UpdateCheckResult {
  repo: string;
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  noReleasesYet: boolean;
  releaseName: string | null;
  releaseUrl: string | null;
  releaseNotes: string;
  publishedAt: string | null;
  assetName: string | null;
  assetUrl: string | null;
  assetSizeBytes: number;
  checksumUrl: string | null;
  hasSha256: boolean;
  checkedAt: string;
  error: string | null;
}

export type UpdateState = 'idle' | 'downloading' | 'verifying' | 'installing' | 'restarting' | 'error';

export interface UpdateStatus {
  currentVersion: string;
  repo: string;
  autoRestartSupported: boolean;
  state: UpdateState;
  message: string;
  progressPercent: number;
  downloadedBytes: number;
  totalBytes: number;
  targetVersion: string | null;
  lastResult: {
    ok: boolean;
    fromVersion: string;
    toVersion: string;
    timestamp: string;
    message: string;
  } | null;
  config: UpdateConfig;
  cachedCheck: UpdateCheckResult | null;
}

let cachedCheck: UpdateCheckResult | null = null;
let cachedAtMs = 0;
let updateLock = false;
let currentState: UpdateState = 'idle';
let currentMessage = '';
let currentProgress = 0;
let currentDownloadedBytes = 0;
let currentTotalBytes = 0;
let currentTargetVersion: string | null = null;
let lastResult: UpdateStatus['lastResult'] = null;
let autoTimer: NodeJS.Timeout | null = null;

export function getRepoSlug(): string {
  return (process.env.MYLIGHT_GITHUB_REPO || 'mhdr1zky/MyLight-Panel').trim();
}

export function getCurrentVersion(): string {
  try {
    const pkgPath = path.join(APP_ROOT, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof parsed?.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim().replace(/^v/i, '');
      }
    }
  } catch {
    // ignore
  }
  return '1.0.0';
}

export function isAutoRestartSupported(): boolean {
  return Boolean(process.env.INVOCATION_ID || process.env.JOURNAL_STREAM);
}

export function loadUpdateConfig(): UpdateConfig {
  const defaults: UpdateConfig = {
    autoCheck: true,
    autoApply: false,
    lastCheckedAt: null,
    lastAutoUpdatedTo: null,
  };
  try {
    if (!fs.existsSync(UPDATES_CONFIG_PATH)) return defaults;
    const raw = JSON.parse(fs.readFileSync(UPDATES_CONFIG_PATH, 'utf8'));
    return {
      autoCheck: typeof raw?.autoCheck === 'boolean' ? raw.autoCheck : true,
      autoApply: typeof raw?.autoApply === 'boolean' ? raw.autoApply : false,
      lastCheckedAt: typeof raw?.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
      lastAutoUpdatedTo: typeof raw?.lastAutoUpdatedTo === 'string' ? raw.lastAutoUpdatedTo : null,
    };
  } catch {
    return defaults;
  }
}

export function saveUpdateConfig(patch: Partial<UpdateConfig>): UpdateConfig {
  const next: UpdateConfig = { ...loadUpdateConfig(), ...patch };
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
  fs.writeFileSync(UPDATES_CONFIG_PATH, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

const PANEL_TAG_REGEX = /^v?\d+\.\d+\.\d+$/i;

function parseSemver(ver: string): [number, number, number] | null {
  const clean = ver.trim().replace(/^v/i, '').split('-')[0];
  if (!/^\d+\.\d+\.\d+$/.test(clean)) return null;
  const parts = clean.split('.').map((n) => Number.parseInt(n, 10));
  return [
    Number.isFinite(parts[0]) ? parts[0] : 0,
    Number.isFinite(parts[1]) ? parts[1] : 0,
    Number.isFinite(parts[2]) ? parts[2] : 0,
  ];
}

export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return false;
}

interface GitHubReleaseAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface GitHubRelease {
  tag_name?: string;
  name?: string;
  html_url?: string;
  body?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
}

function pickLatestPanelRelease(releases: GitHubRelease[]): GitHubRelease | null {
  const candidates = releases.filter((rel) => {
    if (!rel || rel.draft || rel.prerelease) return false;
    const tag = String(rel.tag_name || '').trim();
    return PANEL_TAG_REGEX.test(tag);
  });

  if (candidates.length === 0) return null;

  const pickHighest = (list: GitHubRelease[]): GitHubRelease | null => {
    let best: GitHubRelease | null = null;
    for (const rel of list) {
      const tag = String(rel.tag_name || '').trim();
      if (!best || isNewerVersion(tag, String(best.tag_name || ''))) {
        best = rel;
      }
    }
    return best;
  };

  // Prefer the newest panel release that already has the prebuilt tarball attached
  const withAsset = candidates.filter(
    (rel) => Array.isArray(rel.assets) && rel.assets.some((a) => a.name === ASSET_NAME)
  );
  return pickHighest(withAsset) || pickHighest(candidates);
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `MyLight-Panel/${getCurrentVersion()}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const token = (process.env.GITHUB_TOKEN || process.env.MYLIGHT_GITHUB_TOKEN || '').trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function describeNetworkError(err: unknown): string {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && err.trim() ? err.trim() : 'Gagal menghubungi GitHub Releases';
  }
  const e = err as {
    name?: string;
    message?: string;
    code?: string;
    cause?: unknown;
    errors?: unknown[];
  };

  if (e.name === 'AbortError' || e.name === 'TimeoutError') {
    return 'Koneksi ke GitHub timeout (waktu tunggu habis). Periksa koneksi internet server.';
  }

  const parts: string[] = [];
  let code = typeof e.code === 'string' ? e.code : '';
  const collectCause = (c: unknown): void => {
    if (!c || typeof c !== 'object') return;
    const ce = c as { code?: string; message?: string; errors?: unknown[] };
    if (!code && typeof ce.code === 'string') code = ce.code;
    if (Array.isArray(ce.errors) && ce.errors.length > 0) {
      for (const sub of ce.errors) {
        const se = sub as { code?: string; message?: string };
        if (!code && typeof se?.code === 'string') code = se.code;
        if (typeof se?.message === 'string' && se.message.trim()) {
          parts.push(se.message.trim());
        } else if (typeof se?.code === 'string') {
          parts.push(se.code);
        }
      }
      return;
    }
    if (typeof ce.message === 'string' && ce.message.trim()) {
      parts.push(ce.message.trim());
    } else if (typeof ce.code === 'string') {
      parts.push(ce.code);
    }
  };
  collectCause(e.cause);
  if (Array.isArray(e.errors)) {
    collectCause(e);
  }

  const baseMsg = typeof e.message === 'string' && e.message.trim() ? e.message.trim() : 'fetch failed';
  const detail = parts.length > 0 ? Array.from(new Set(parts)).join('; ') : '';

  const hints: Record<string, string> = {
    ENOTFOUND: 'DNS tidak dapat menemukan api.github.com (periksa DNS/internet server).',
    EAI_AGAIN: 'Resolusi DNS sementara gagal (periksa DNS/internet server).',
    UND_ERR_CONNECT_TIMEOUT: 'Koneksi ke api.github.com timeout.',
    ETIMEDOUT: 'Koneksi ke api.github.com timeout.',
    ECONNREFUSED: 'Koneksi ke GitHub ditolak (cek firewall/proxy).',
    ECONNRESET: 'Koneksi ke GitHub terputus di tengah jalan.',
    EHOSTUNREACH: 'Server GitHub tidak dapat dijangkau (cek routing/gateway).',
    ENETUNREACH: 'Jaringan internet tidak tersedia (cek gateway/IPv4/IPv6).',
    CERT_HAS_EXPIRED: 'Sertifikat SSL gagal diverifikasi (cek tanggal & jam sistem server).',
    CERT_NOT_YET_VALID: 'Sertifikat SSL belum valid (cek tanggal & jam sistem server).',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'Sertifikat SSL tidak dikenal (kemungkinan terhalang proxy/ISP).',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'Sertifikat SSL gagal diverifikasi (cek ca-certificates / jam sistem).',
  };

  const hint = code ? hints[code] : '';
  const suffix = [code && !detail.includes(code) ? code : '', detail].filter(Boolean).join(': ');
  if (hint) {
    return `${hint}${suffix ? ` (${suffix})` : ''}`;
  }
  return suffix ? `${baseMsg} (${suffix})` : baseMsg;
}

function httpsGetTextIPv4(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  redirectsLeft = 5
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'GET',
        headers,
        family: 4,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = res.headers.location;
        if (
          location &&
          [301, 302, 303, 307, 308].includes(status) &&
          redirectsLeft > 0
        ) {
          res.resume();
          const nextUrl = new URL(location, url).toString();
          httpsGetTextIPv4(nextUrl, headers, timeoutMs, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          resolve({ status, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', reject);
      }
    );
    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('Koneksi ke GitHub timeout'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', reject);
    req.end();
  });
}

export async function checkForUpdates(force = false): Promise<UpdateCheckResult> {
  const now = Date.now();
  if (!force && cachedCheck && now - cachedAtMs < CACHE_TTL_MS) {
    return cachedCheck;
  }

  const repo = getRepoSlug();
  const currentVersion = getCurrentVersion();
  const checkedAt = new Date().toISOString();

  try {
    const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=50`;
    const headers = githubHeaders();
    let status = 0;
    let bodyText = '';

    // Fetch recent releases list instead of /releases/latest so android-v* releases
    // cannot mask MyLight Panel releases (vX.Y.Z).
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      const res = await fetch(apiUrl, {
        headers,
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));
      status = res.status;
      bodyText = await res.text();
    } catch (fetchErr) {
      // Fallback to Node https over IPv4 (avoids undici IPv6 / Happy Eyeballs "fetch failed" on Linux/STB)
      try {
        const fallback = await httpsGetTextIPv4(apiUrl, headers, 20000);
        status = fallback.status;
        bodyText = fallback.body;
      } catch (fallbackErr) {
        console.warn(
          '[MyLight Panel] Update check fetch failed:',
          describeNetworkError(fetchErr),
          '| IPv4 fallback:',
          describeNetworkError(fallbackErr)
        );
        throw fallbackErr;
      }
    }

    if (status === 404) {
      const result: UpdateCheckResult = {
        repo,
        currentVersion,
        latestVersion: null,
        hasUpdate: false,
        noReleasesYet: true,
        releaseName: null,
        releaseUrl: `https://github.com/${repo}/releases`,
        releaseNotes: '',
        publishedAt: null,
        assetName: null,
        assetUrl: null,
        assetSizeBytes: 0,
        checksumUrl: null,
        hasSha256: false,
        checkedAt,
        error: null,
      };
      cachedCheck = result;
      cachedAtMs = now;
      saveUpdateConfig({ lastCheckedAt: checkedAt });
      return result;
    }

    if (status < 200 || status >= 300) {
      throw new Error(`GitHub API merespons HTTP ${status}`);
    }

    const rawList = JSON.parse(bodyText) as unknown;
    const releases = Array.isArray(rawList) ? (rawList as GitHubRelease[]) : [];
    const data = pickLatestPanelRelease(releases);

    if (!data) {
      const result: UpdateCheckResult = {
        repo,
        currentVersion,
        latestVersion: null,
        hasUpdate: false,
        noReleasesYet: true,
        releaseName: null,
        releaseUrl: `https://github.com/${repo}/releases`,
        releaseNotes: '',
        publishedAt: null,
        assetName: null,
        assetUrl: null,
        assetSizeBytes: 0,
        checksumUrl: null,
        hasSha256: false,
        checkedAt,
        error: null,
      };
      cachedCheck = result;
      cachedAtMs = now;
      saveUpdateConfig({ lastCheckedAt: checkedAt });
      return result;
    }

    const rawTag = String(data.tag_name || '').trim();
    const latestVersion = rawTag.replace(/^v/i, '') || null;
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const bundleAsset = assets.find((a) => a.name === ASSET_NAME) || null;
    const checksumAsset = assets.find((a) => a.name === CHECKSUM_NAME) || null;
    const hasUpdate = latestVersion ? isNewerVersion(latestVersion, currentVersion) : false;

    const result: UpdateCheckResult = {
      repo,
      currentVersion,
      latestVersion,
      hasUpdate,
      noReleasesYet: false,
      releaseName: data.name || rawTag || null,
      releaseUrl: data.html_url || `https://github.com/${repo}/releases`,
      releaseNotes: typeof data.body === 'string' ? data.body.slice(0, 6000) : '',
      publishedAt: data.published_at || null,
      assetName: bundleAsset?.name || null,
      assetUrl: bundleAsset?.browser_download_url || null,
      assetSizeBytes: typeof bundleAsset?.size === 'number' ? bundleAsset.size : 0,
      checksumUrl: checksumAsset?.browser_download_url || null,
      hasSha256: Boolean(checksumAsset?.browser_download_url),
      checkedAt,
      error: null,
    };

    cachedCheck = result;
    cachedAtMs = now;
    saveUpdateConfig({ lastCheckedAt: checkedAt });
    return result;
  } catch (err) {
    const result: UpdateCheckResult = {
      repo,
      currentVersion,
      latestVersion: cachedCheck?.latestVersion || null,
      hasUpdate: false,
      noReleasesYet: false,
      releaseName: null,
      releaseUrl: `https://github.com/${repo}/releases`,
      releaseNotes: '',
      publishedAt: null,
      assetName: null,
      assetUrl: null,
      assetSizeBytes: 0,
      checksumUrl: null,
      hasSha256: false,
      checkedAt,
      error: describeNetworkError(err),
    };
    return result;
  }
}

export function getUpdateStatus(): UpdateStatus {
  return {
    currentVersion: getCurrentVersion(),
    repo: getRepoSlug(),
    autoRestartSupported: isAutoRestartSupported(),
    state: currentState,
    message: currentMessage,
    progressPercent: currentProgress,
    downloadedBytes: currentDownloadedBytes,
    totalBytes: currentTotalBytes,
    targetVersion: currentTargetVersion,
    lastResult,
    config: loadUpdateConfig(),
    cachedCheck,
  };
}

async function downloadToFile(
  url: string,
  destPath: string,
  onProgress?: (downloadedBytes: number, totalBytes: number) => void
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': `MyLight-Panel/${getCurrentVersion()}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Gagal mengunduh file rilis (HTTP ${res.status})`);
    }
    if (!res.body) {
      throw new Error('Respons unduhan kosong dari server rilis.');
    }
    const contentLength = Number(res.headers.get('content-length')) || 0;
    const readable = Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>);
    if (onProgress) {
      let downloaded = 0;
      onProgress(0, contentLength);
      readable.on('data', (chunk: Buffer) => {
        downloaded += chunk.length;
        onProgress(downloaded, contentLength);
      });
    }
    await pipeline(readable, fs.createWriteStream(destPath));
  } catch (err) {
    throw new Error(describeNetworkError(err));
  } finally {
    clearTimeout(timer);
  }
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

function copyIfExists(src: string, dst: string): void {
  if (!fs.existsSync(src)) return;
  fs.cpSync(src, dst, { recursive: true, force: true });
}

function swapDirectory(srcDir: string, targetDir: string): void {
  const backupDir = `${targetDir}.bak-upd`;
  if (fs.existsSync(backupDir)) {
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
  const hadOld = fs.existsSync(targetDir);
  if (hadOld) {
    fs.renameSync(targetDir, backupDir);
  }
  try {
    fs.cpSync(srcDir, targetDir, { recursive: true, force: true });
    if (fs.existsSync(backupDir)) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (err) {
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
    if (hadOld && fs.existsSync(backupDir)) {
      fs.renameSync(backupDir, targetDir);
    }
    throw err;
  }
}

export async function applyUpdate(opts?: { trigger?: 'manual' | 'auto' }): Promise<{
  ok: true;
  fromVersion: string;
  toVersion: string;
  restarting: boolean;
  autoRestartSupported: boolean;
  message: string;
}> {
  if (updateLock) {
    throw new Error('Proses pembaruan sedang berjalan. Mohon tunggu hingga selesai.');
  }

  updateLock = true;
  const fromVersion = getCurrentVersion();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mylight-upd-'));

  try {
    currentState = 'downloading';
    currentProgress = 5;
    currentDownloadedBytes = 0;
    currentTotalBytes = 0;
    currentMessage = 'Memeriksa rilis terbaru di GitHub...';
    const check = await checkForUpdates(true);

    if (check.error) {
      throw new Error(check.error);
    }
    if (check.noReleasesYet || !check.latestVersion) {
      throw new Error('Belum ada rilis resmi di GitHub Releases.');
    }
    if (!check.hasUpdate) {
      throw new Error(`MyLight Panel sudah menggunakan versi terbaru (v${fromVersion}).`);
    }
    if (!check.assetUrl) {
      throw new Error(
        `Rilis v${check.latestVersion} belum menyertakan file prebuilt "${ASSET_NAME}".`
      );
    }

    currentTargetVersion = check.latestVersion;
    currentProgress = 10;
    currentTotalBytes = check.assetSizeBytes || 0;
    currentMessage = `Mengunduh MyLight Panel v${check.latestVersion}...`;
    const tarPath = path.join(tmpDir, ASSET_NAME);
    await downloadToFile(check.assetUrl, tarPath, (downloaded, total) => {
      const effectiveTotal = total || check.assetSizeBytes || 0;
      currentDownloadedBytes = downloaded;
      currentTotalBytes = effectiveTotal;
      if (effectiveTotal > 0) {
        const ratio = Math.min(1, downloaded / effectiveTotal);
        currentProgress = Math.round(10 + ratio * 55);
      } else {
        currentProgress = 35;
      }
    });

    if (check.checksumUrl) {
      currentState = 'verifying';
      currentProgress = 70;
      currentMessage = 'Memverifikasi integritas file (SHA-256)...';
      const sumPath = path.join(tmpDir, CHECKSUM_NAME);
      await downloadToFile(check.checksumUrl, sumPath);
      const expected = fs.readFileSync(sumPath, 'utf8').trim().split(/\s+/)[0]?.toLowerCase() || '';
      const actual = await sha256File(tarPath);
      if (!expected || expected !== actual) {
        throw new Error('Verifikasi SHA-256 gagal! File unduhan tidak cocok atau rusak.');
      }
    }

    currentState = 'installing';
    currentProgress = 80;
    currentMessage = 'Mengekstrak & memasang pembaruan...';
    const stageDir = path.join(tmpDir, 'stage');
    fs.mkdirSync(stageDir, { recursive: true });
    await execFileAsync('tar', ['-xzf', tarPath, '-C', stageDir], { timeout: 60000 });

    const stageServerDist = path.join(stageDir, 'server', 'dist');
    const stageClientDist = path.join(stageDir, 'client', 'dist');
    if (
      !fs.existsSync(path.join(stageServerDist, 'index.js')) ||
      !fs.existsSync(path.join(stageClientDist, 'index.html'))
    ) {
      throw new Error('Isi paket rilis tidak lengkap (server/dist atau client/dist tidak ditemukan).');
    }

    // Detect if server dependencies changed
    const curLockPath = path.join(APP_ROOT, 'server', 'package-lock.json');
    const newLockPath = path.join(stageDir, 'server', 'package-lock.json');
    let lockChanged = false;
    if (fs.existsSync(newLockPath)) {
      if (!fs.existsSync(curLockPath)) {
        lockChanged = true;
      } else {
        lockChanged = (await sha256File(curLockPath)) !== (await sha256File(newLockPath));
      }
    }

    // Atomically swap dist folders (never touch server/data/ or .env)
    swapDirectory(stageServerDist, path.join(APP_ROOT, 'server', 'dist'));
    swapDirectory(stageClientDist, path.join(APP_ROOT, 'client', 'dist'));

    // Copy updated metadata & helper scripts
    copyIfExists(path.join(stageDir, 'package.json'), path.join(APP_ROOT, 'package.json'));
    copyIfExists(
      path.join(stageDir, 'server', 'package.json'),
      path.join(APP_ROOT, 'server', 'package.json')
    );
    copyIfExists(
      path.join(stageDir, 'server', 'package-lock.json'),
      path.join(APP_ROOT, 'server', 'package-lock.json')
    );
    copyIfExists(path.join(stageDir, 'deploy'), path.join(APP_ROOT, 'deploy'));

    for (const script of [
      'start-windows.bat',
      'start-windows-hidden.vbs',
      'stop-windows.bat',
      'update-windows.bat',
      'start-desktop.sh',
      'update.sh',
    ]) {
      copyIfExists(path.join(stageDir, script), path.join(APP_ROOT, script));
    }

    // Install/refresh short CLI command /usr/local/bin/mylight on Linux when running as root
    if (process.platform === 'linux') {
      const cliWrapper = path.join(APP_ROOT, 'deploy', 'mylight-cli.sh');
      if (fs.existsSync(cliWrapper)) {
        try {
          fs.chmodSync(cliWrapper, 0o755);
          if (typeof process.getuid === 'function' && process.getuid() === 0) {
            const binPath = '/usr/local/bin/mylight';
            fs.writeFileSync(
              binPath,
              `#!/usr/bin/env bash\nexec bash "${cliWrapper}" "$@"\n`,
              { mode: 0o755 }
            );
            fs.chmodSync(binPath, 0o755);
          }
        } catch {
          // Ignore if /usr/local/bin is not writable
        }
      }
    }

    if (lockChanged) {
      currentProgress = 88;
      currentMessage = 'Memperbarui dependensi produksi server (mode hemat RAM)...';
      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
      const lowMem = totalRamMb > 0 && totalRamMb < 2200;
      await execFileAsync(
        npmCmd,
        [
          '--prefix',
          path.join(APP_ROOT, 'server'),
          'install',
          '--omit=dev',
          '--no-audit',
          '--no-fund',
          '--prefer-offline',
          '--maxsockets=1',
        ],
        {
          timeout: 180000,
          env: {
            ...process.env,
            UV_THREADPOOL_SIZE: '1',
            npm_config_progress: 'false',
            npm_config_maxsockets: '1',
            NODE_OPTIONS: lowMem ? '--max-old-space-size=160' : process.env.NODE_OPTIONS || '',
          },
        }
      );
    }

    if (opts?.trigger === 'auto') {
      saveUpdateConfig({ lastAutoUpdatedTo: check.latestVersion });
    }

    cachedCheck = {
      ...check,
      currentVersion: check.latestVersion,
      hasUpdate: false,
    };
    cachedAtMs = Date.now();

    const autoRestart = isAutoRestartSupported();
    const message = autoRestart
      ? `Berhasil diperbarui dari v${fromVersion} ke v${check.latestVersion}. Layanan sedang restart otomatis (±5 detik)...`
      : `Berhasil diperbarui dari v${fromVersion} ke v${check.latestVersion}. Silakan restart MyLight Panel untuk memuat versi baru.`;

    currentState = autoRestart ? 'restarting' : 'idle';
    currentProgress = autoRestart ? 95 : 100;
    currentMessage = message;
    lastResult = {
      ok: true,
      fromVersion,
      toVersion: check.latestVersion,
      timestamp: new Date().toISOString(),
      message,
    };

    console.log(`[MyLight Panel] Updated v${fromVersion} -> v${check.latestVersion}`);

    if (autoRestart) {
      setTimeout(() => {
        console.log('[MyLight Panel] Exiting cleanly so systemd restarts into the new version...');
        process.exit(0);
      }, 900);
    }

    return {
      ok: true,
      fromVersion,
      toVersion: check.latestVersion,
      restarting: autoRestart,
      autoRestartSupported: autoRestart,
      message,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Gagal memperbarui MyLight Panel';
    currentState = 'error';
    currentProgress = 0;
    currentMessage = errMsg;
    lastResult = {
      ok: false,
      fromVersion,
      toVersion: currentTargetVersion || fromVersion,
      timestamp: new Date().toISOString(),
      message: errMsg,
    };
    throw err;
  } finally {
    updateLock = false;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

async function runAutoCheckCycle(): Promise<void> {
  if (updateLock) return;
  const cfg = loadUpdateConfig();
  if (!cfg.autoCheck) return;
  const res = await checkForUpdates(true);
  if (
    cfg.autoApply &&
    res.hasUpdate &&
    res.latestVersion &&
    res.assetUrl &&
    isAutoRestartSupported()
  ) {
    console.log(
      `[MyLight Panel] Auto-update enabled: applying v${res.currentVersion} -> v${res.latestVersion}...`
    );
    try {
      await applyUpdate({ trigger: 'auto' });
    } catch (err) {
      console.error(
        '[MyLight Panel] Auto-update failed:',
        err instanceof Error ? err.message : err
      );
    }
  }
}

export function startUpdateChecker(): void {
  if (autoTimer) return;
  // First gentle check 45s after boot
  setTimeout(() => {
    void runAutoCheckCycle();
  }, 45000).unref();
  autoTimer = setInterval(() => {
    void runAutoCheckCycle();
  }, AUTO_CHECK_INTERVAL_MS);
  autoTimer.unref();
}
