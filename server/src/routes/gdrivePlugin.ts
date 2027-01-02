import crypto from 'crypto';
import { Router, type Request } from 'express';
import { sshPool } from '../ssh/sshPool';
import { backupStore } from '../store/backupStore';
import { gdriveStore } from '../store/gdriveStore';
import { pluginStore } from '../store/pluginStore';
import { shellQuote } from '../utils/sanitize';

const router = Router();
export const gdrivePublicRouter = Router();

const RCLONE_AUTH_PID = '/tmp/mylight-rclone-auth.pid';
const RCLONE_AUTH_LOG = '/tmp/mylight-rclone-auth.log';
const RCLONE_AUTH_META = '/tmp/mylight-rclone-auth.remote';
const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GOOGLE_DRIVE_SCOPE =
  'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email';
const OAUTH_TTL_MS = 10 * 60 * 1000;

interface PendingOAuthSession {
  state: string;
  deviceId: string;
  remoteName: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
  createdAt: number;
  status: 'pending' | 'done' | 'error';
  email?: string;
  error?: string;
}

const pendingOauthMap = new Map<string, PendingOAuthSession>();

function cleanupExpiredOAuth(): void {
  const now = Date.now();
  for (const [k, s] of pendingOauthMap.entries()) {
    if (now - s.createdAt > OAUTH_TTL_MS) {
      pendingOauthMap.delete(k);
    }
  }
}

export function assertValidRemoteName(name: string): string {
  const clean = name.trim().replace(/:+$/, '');
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(clean)) {
    throw new Error(
      'Nama remote tidak valid (diawali huruf, hanya huruf/angka/-/_ , maks 32 karakter).'
    );
  }
  return clean;
}

export function assertValidDriveFolder(folder: string): string {
  const clean = folder.trim().replace(/^\/+|\/+$/g, '');
  if (!clean) return '';
  if (clean.includes('..') || !/^[a-zA-Z0-9._/-]{1,128}$/.test(clean)) {
    throw new Error('Nama folder Google Drive tidak valid.');
  }
  return clean;
}

export function assertValidRcloneCallbackUrl(url: string): string {
  const clean = url.trim();
  if (
    !/^http:\/\/(127\.0\.0\.1|localhost):53682\/(\?[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=%-]*)?$/.test(
      clean
    )
  ) {
    throw new Error(
      'URL callback harus berasal dari http://127.0.0.1:53682/?... hasil redirect login Google.'
    );
  }
  return clean;
}

function buildPublicOrigin(req: Request): string {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
    .split(',')[0]
    .trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1:4100')
    .split(',')[0]
    .trim();
  const prefix = String(req.headers['x-forwarded-prefix'] || process.env.MYLIGHT_BASE_PATH || '')
    .trim()
    .replace(/\/+$/, '');
  return `${proto}://${host}${prefix && prefix !== '/' ? prefix : ''}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderCallbackHtml(opts: {
  ok: boolean;
  title: string;
  message: string;
  remoteName?: string;
  email?: string;
}): string {
  const payloadJson = JSON.stringify({
    type: 'mylight-gdrive-oauth',
    ok: opts.ok,
    remoteName: opts.remoteName || '',
    email: opts.email || '',
    error: opts.ok ? '' : opts.message,
  });
  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(opts.title)}</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#020617;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px}
    .card{max-width:440px;width:100%;background:#0f172a;border:1px solid ${opts.ok ? '#10b98155' : '#f43f5e55'};border-radius:16px;padding:24px;text-align:center}
    h1{font-size:18px;margin:0 0 8px;color:${opts.ok ? '#6ee7b7' : '#fda4af'}}
    p{font-size:13px;color:#cbd5e1;line-height:1.5;margin:0 0 16px}
    button{background:#0891b2;color:#fff;border:0;border-radius:10px;padding:10px 18px;font-weight:600;cursor:pointer}
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(opts.title)}</h1>
    <p>${escapeHtml(opts.message)}</p>
    <button onclick="window.close()">Tutup Jendela</button>
  </div>
  <script>
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(${payloadJson}, '*');
      }
    } catch (e) {}
    ${opts.ok ? 'setTimeout(function(){ try { window.close(); } catch(e){} }, 1500);' : ''}
  </script>
</body>
</html>`;
}

async function writeRcloneRemoteOnStb(
  deviceId: string,
  remoteName: string,
  tokenJson: string,
  clientId?: string,
  clientSecret?: string
): Promise<void> {
  const safeRemote = assertValidRemoteName(remoteName);
  const tmpFile = `/tmp/mylight-rclone-cfg-${crypto.randomBytes(8).toString('hex')}.json`;

  const payload = JSON.stringify({
    remoteName: safeRemote,
    token: tokenJson,
    clientId: clientId || '',
    clientSecret: clientSecret || '',
  });

  // Upload payload via SFTP with mode 0600 so secrets never appear in shell args or `ps`
  const client = await sshPool.getClient(deviceId);
  await new Promise<void>((resolve, reject) => {
    client.sftp((err, sftp) => {
      if (err) return reject(err);
      const stream = sftp.createWriteStream(tmpFile, { mode: 0o600 });
      stream.on('error', (sErr: Error) => {
        sftp.end();
        reject(sErr);
      });
      stream.on('close', () => {
        sftp.end();
        resolve();
      });
      stream.end(Buffer.from(payload, 'utf8'));
    });
  });

  const applyCmd = [
    'set -euo pipefail',
    `trap 'rm -f ${shellQuote(tmpFile)}' EXIT`,
    'if ! command -v rclone >/dev/null 2>&1; then echo "ERR:rclone belum terpasang"; exit 10; fi',
    'mkdir -p /root/.config/rclone "$HOME/.config/rclone"',
    `python3 - ${shellQuote(tmpFile)} <<'PY'`,
    'import configparser, json, os, sys',
    'data = json.load(open(sys.argv[1], "r", encoding="utf-8"))',
    'remote = data["remoteName"]',
    'token = data["token"]',
    'cid = data.get("clientId") or ""',
    'csec = data.get("clientSecret") or ""',
    'cfg_path = os.path.expanduser("~/.config/rclone/rclone.conf")',
    'os.makedirs(os.path.dirname(cfg_path), exist_ok=True)',
    'cp = configparser.RawConfigParser()',
    'cp.optionxform = str',
    'if os.path.exists(cfg_path):',
    '    cp.read(cfg_path, encoding="utf-8")',
    'if not cp.has_section(remote):',
    '    cp.add_section(remote)',
    'cp.set(remote, "type", "drive")',
    'cp.set(remote, "scope", "drive")',
    'if cid:',
    '    cp.set(remote, "client_id", cid)',
    'elif cp.has_option(remote, "client_id"):',
    '    cp.remove_option(remote, "client_id")',
    'if csec:',
    '    cp.set(remote, "client_secret", csec)',
    'elif cp.has_option(remote, "client_secret"):',
    '    cp.remove_option(remote, "client_secret")',
    'cp.set(remote, "token", token)',
    'cp.set(remote, "team_drive", "")',
    'with open(cfg_path, "w", encoding="utf-8") as fh:',
    '    cp.write(fh)',
    'os.chmod(cfg_path, 0o600)',
    'print("REMOTE_SAVED")',
    'PY',
  ].join('\n');

  const res = await sshPool.exec(deviceId, applyCmd, 20000);
  if (res.code !== 0 || !res.stdout.includes('REMOTE_SAVED')) {
    throw new Error(`Gagal menulis konfigurasi rclone: ${res.stderr || res.stdout}`.trim());
  }
}

async function fetchRemoteQuota(
  deviceId: string,
  remoteName: string
): Promise<{ total: number; used: number; free: number; trashed: number } | null> {
  const safeRemote = assertValidRemoteName(remoteName);
  const res = await sshPool.exec(
    deviceId,
    `timeout 15 rclone about ${shellQuote(`${safeRemote}:`)} --json 2>/dev/null || echo ""`,
    20000
  );
  const raw = res.stdout.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return {
      total: Number(parsed?.total) || 0,
      used: Number(parsed?.used) || 0,
      free: Number(parsed?.free) || 0,
      trashed: Number(parsed?.trashed) || 0,
    };
  } catch {
    return null;
  }
}

async function listDriveRemotesOnStb(deviceId: string): Promise<{
  rcloneInstalled: boolean;
  rcloneVersion: string;
  remotes: string[];
}> {
  const cmd = [
    'if ! command -v rclone >/dev/null 2>&1; then echo "INSTALLED=0"; exit 0; fi',
    'echo "INSTALLED=1"',
    'echo "VERSION=$(rclone version 2>/dev/null | head -n 1 | tr -d "\\r")"',
    'echo "===REMOTES==="',
    'rclone listremotes --long 2>/dev/null || true',
  ].join('\n');
  const res = await sshPool.exec(deviceId, cmd, 15000);
  if (res.stdout.includes('INSTALLED=0')) {
    return { rcloneInstalled: false, rcloneVersion: '', remotes: [] };
  }
  const version = (res.stdout.match(/VERSION=([^\r\n]*)/)?.[1] || '').trim();
  const remBlock = res.stdout.split('===REMOTES===')[1] || '';
  const remotes: string[] = [];
  for (const line of remBlock.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Format: "remote_name: drive"
    const m = trimmed.match(/^([^:\s]+):\s+(\S+)$/);
    if (m && m[2].toLowerCase() === 'drive') {
      remotes.push(m[1]);
    }
  }
  return { rcloneInstalled: true, rcloneVersion: version, remotes };
}

async function finalizeRcloneAuthSession(
  deviceId: string,
  remoteName: string
): Promise<{ saved: boolean; quota: { total: number; used: number; free: number; trashed: number } | null; error?: string }> {
  const safeRemote = assertValidRemoteName(remoteName);
  const finalizeCmd = [
    'set -euo pipefail',
    `if [ ! -f ${shellQuote(RCLONE_AUTH_LOG)} ]; then echo "NO_LOG"; exit 0; fi`,
    `if ! grep -q "End paste" ${shellQuote(RCLONE_AUTH_LOG)}; then echo "WAITING"; exit 0; fi`,
    `python3 - ${shellQuote(RCLONE_AUTH_LOG)} ${shellQuote(safeRemote)} <<'PY'`,
    'import configparser, json, os, re, sys',
    'log_path, remote = sys.argv[1], sys.argv[2]',
    'text = open(log_path, "r", encoding="utf-8", errors="ignore").read()',
    'm = re.search(r"Paste the following into your remote machine --->\\s*(\\{.*?\\})\\s*<---End paste", text, re.S)',
    'if not m:',
    '    print("TOKEN_NOT_FOUND")',
    '    sys.exit(0)',
    'token_str = m.group(1).strip()',
    'json.loads(token_str)  # validate JSON',
    'cfg_path = os.path.expanduser("~/.config/rclone/rclone.conf")',
    'os.makedirs(os.path.dirname(cfg_path), exist_ok=True)',
    'cp = configparser.RawConfigParser()',
    'cp.optionxform = str',
    'if os.path.exists(cfg_path):',
    '    cp.read(cfg_path, encoding="utf-8")',
    'if not cp.has_section(remote):',
    '    cp.add_section(remote)',
    'cp.set(remote, "type", "drive")',
    'cp.set(remote, "scope", "drive")',
    'cp.set(remote, "token", token_str)',
    'cp.set(remote, "team_drive", "")',
    'with open(cfg_path, "w", encoding="utf-8") as fh:',
    '    cp.write(fh)',
    'os.chmod(cfg_path, 0o600)',
    'print("SAVED_OK")',
    'PY',
  ].join('\n');

  const res = await sshPool.exec(deviceId, finalizeCmd, 20000);
  if (res.stdout.includes('WAITING')) {
    return { saved: false, quota: null };
  }
  if (res.stdout.includes('SAVED_OK')) {
    // Cleanup temporary auth files and ensure daemon exited
    await sshPool.exec(
      deviceId,
      `if [ -f ${shellQuote(RCLONE_AUTH_PID)} ]; then kill "$(cat ${shellQuote(RCLONE_AUTH_PID)} 2>/dev/null)" 2>/dev/null || true; fi; rm -f ${shellQuote(RCLONE_AUTH_PID)} ${shellQuote(RCLONE_AUTH_LOG)} ${shellQuote(RCLONE_AUTH_META)}`,
      8000
    ).catch(() => undefined);

    gdriveStore.recordRemote(deviceId, safeRemote, {
      connectedAt: new Date().toISOString(),
      authMode: 'rclone_web',
    });
    pluginStore.upsert({
      deviceId,
      pluginId: 'gdrive-backup',
      installed: true,
      enabled: true,
      version: '1.0.0',
      config: { defaultRemote: safeRemote },
    });

    const quota = await fetchRemoteQuota(deviceId, safeRemote).catch(() => null);
    return { saved: true, quota };
  }
  if (res.stdout.includes('TOKEN_NOT_FOUND')) {
    return { saved: false, quota: null, error: 'Token OAuth belum ditemukan di log rclone.' };
  }
  return { saved: false, quota: null };
}

// =========================================================================
// PUBLIC OAUTH CALLBACK (mounted BEFORE requireAuth at /api/plugins/gdrive)
// =========================================================================
gdrivePublicRouter.get('/oauth/callback', async (req, res) => {
  cleanupExpiredOAuth();
  const state = String(req.query.state || '').trim();
  const code = String(req.query.code || '').trim();
  const oauthError = String(req.query.error || '').trim();

  const session = pendingOauthMap.get(state);
  if (!session) {
    res
      .status(400)
      .type('html')
      .send(
        renderCallbackHtml({
          ok: false,
          title: 'Sesi OAuth Kedaluwarsa',
          message: 'Sesi login Google tidak ditemukan atau sudah kedaluwarsa. Ulangi dari panel.',
        })
      );
    return;
  }

  if (oauthError) {
    session.status = 'error';
    session.error = `Login Google dibatalkan atau ditolak: ${oauthError}`;
    res
      .status(400)
      .type('html')
      .send(
        renderCallbackHtml({
          ok: false,
          title: 'Login Google Dibatalkan',
          message: session.error,
        })
      );
    return;
  }

  if (!code) {
    session.status = 'error';
    session.error = 'Kode otorisasi Google tidak ditemukan.';
    res
      .status(400)
      .type('html')
      .send(
        renderCallbackHtml({
          ok: false,
          title: 'Login Google Gagal',
          message: session.error,
        })
      );
    return;
  }

  try {
    const body = new URLSearchParams({
      code,
      client_id: session.clientId,
      client_secret: session.clientSecret,
      redirect_uri: session.redirectUri,
      grant_type: 'authorization_code',
    });

    const tokenResp = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const tokenData = (await tokenResp.json()) as {
      access_token?: string;
      refresh_token?: string;
      token_type?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(
        tokenData.error_description || tokenData.error || `Google token HTTP ${tokenResp.status}`
      );
    }

    let email = '';
    try {
      const uiResp = await fetch(GOOGLE_USERINFO_ENDPOINT, {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      if (uiResp.ok) {
        const ui = (await uiResp.json()) as { email?: string };
        email = ui.email || '';
      }
    } catch {
      email = '';
    }

    const expiryIso = new Date(
      Date.now() + Math.max(60, Number(tokenData.expires_in) || 3599) * 1000
    ).toISOString();

    const rcloneTokenJson = JSON.stringify({
      access_token: tokenData.access_token,
      token_type: tokenData.token_type || 'Bearer',
      refresh_token: tokenData.refresh_token || '',
      expiry: expiryIso,
    });

    await writeRcloneRemoteOnStb(
      session.deviceId,
      session.remoteName,
      rcloneTokenJson,
      session.clientId,
      session.clientSecret
    );

    gdriveStore.recordRemote(session.deviceId, session.remoteName, {
      email: email || undefined,
      connectedAt: new Date().toISOString(),
      authMode: 'oauth_direct',
    });
    pluginStore.upsert({
      deviceId: session.deviceId,
      pluginId: 'gdrive-backup',
      installed: true,
      enabled: true,
      version: '1.0.0',
      config: { defaultRemote: session.remoteName },
    });

    session.status = 'done';
    session.email = email || undefined;

    res.type('html').send(
      renderCallbackHtml({
        ok: true,
        title: 'Google Drive Terhubung!',
        message: `Remote "${session.remoteName}"${email ? ` (${email})` : ''} berhasil disimpan ke STB. Jendela ini akan tertutup otomatis.`,
        remoteName: session.remoteName,
        email,
      })
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal menghubungkan Google Drive';
    session.status = 'error';
    session.error = msg;
    res.status(500).type('html').send(
      renderCallbackHtml({
        ok: false,
        title: 'Gagal Menghubungkan Google Drive',
        message: msg,
      })
    );
  }
});

// =========================================================================
// AUTHENTICATED DEVICE ROUTES (mounted at /api/devices with requireAuth)
// =========================================================================

// 1) Status
router.get('/:id/plugins/gdrive/status', async (req, res) => {
  try {
    const deviceId = req.params.id;
    const [{ rcloneInstalled, rcloneVersion, remotes }, authCheck] = await Promise.all([
      listDriveRemotesOnStb(deviceId),
      sshPool
        .exec(
          deviceId,
          `if [ -f ${shellQuote(RCLONE_AUTH_PID)} ] && kill -0 "$(cat ${shellQuote(RCLONE_AUTH_PID)} 2>/dev/null)" 2>/dev/null; then echo "RUNNING=1"; cat ${shellQuote(RCLONE_AUTH_META)} 2>/dev/null || true; else echo "RUNNING=0"; fi`,
          8000
        )
        .catch(() => ({ stdout: 'RUNNING=0', stderr: '', code: 0 })),
    ]);

    const pub = gdriveStore.getPublic(deviceId);
    const remoteItems = remotes.map((name) => ({
      name,
      email: pub.remotes[name]?.email || null,
      connectedAt: pub.remotes[name]?.connectedAt || null,
      authMode: pub.remotes[name]?.authMode || 'detected',
    }));

    const rcloneAuthRunning = authCheck.stdout.includes('RUNNING=1');
    const rcloneAuthRemote = rcloneAuthRunning
      ? authCheck.stdout
          .split(/\r?\n/)
          .find((l) => l && !l.startsWith('RUNNING='))
          ?.trim() || null
      : null;

    const redirectUri = `${buildPublicOrigin(req)}/api/plugins/gdrive/oauth/callback`;
    const backups = backupStore.listByDevice(deviceId);

    res.json({
      rcloneInstalled,
      rcloneVersion,
      remotes: remoteItems,
      oauth: {
        clientId: pub.clientId,
        hasClientId: pub.hasClientId,
        hasClientSecret: pub.hasClientSecret,
        usingEnvCredentials: pub.usingEnvCredentials,
        redirectUri,
      },
      defaultRemote: pub.defaultRemote,
      defaultFolder: pub.defaultFolder,
      rcloneAuthSession: {
        running: rcloneAuthRunning,
        remoteName: rcloneAuthRemote,
      },
      backups,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca status Google Drive',
    });
  }
});

// 2) Install rclone 1-click
router.post('/:id/plugins/gdrive/install-rclone', async (req, res) => {
  try {
    const cmd = [
      'set -e',
      'if command -v rclone >/dev/null 2>&1; then rclone version | head -n 1; exit 0; fi',
      'export DEBIAN_FRONTEND=noninteractive',
      'apt-get update -qq 2>&1',
      'apt-get install -y rclone 2>&1',
      'rclone version | head -n 1',
    ].join('\n');
    const result = await sshPool.exec(req.params.id, cmd, 180000);
    if (result.code !== 0) {
      res.status(400).json({
        error: `Gagal menginstall rclone:\n${result.stdout}\n${result.stderr}`.trim(),
      });
      return;
    }
    res.json({ ok: true, output: result.stdout.trim() });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal menginstall rclone',
    });
  }
});

// 3) Save custom Google OAuth app credentials
router.post('/:id/plugins/gdrive/oauth-config', (req, res) => {
  try {
    const clearCredentials = Boolean(req.body?.clearCredentials);
    const clientId = req.body?.clientId !== undefined ? String(req.body.clientId) : undefined;
    const clientSecret =
      req.body?.clientSecret !== undefined ? String(req.body.clientSecret) : undefined;
    const defaultFolder =
      req.body?.defaultFolder !== undefined
        ? assertValidDriveFolder(String(req.body.defaultFolder))
        : undefined;
    const defaultRemote =
      req.body?.defaultRemote !== undefined && String(req.body.defaultRemote).trim()
        ? assertValidRemoteName(String(req.body.defaultRemote))
        : undefined;

    gdriveStore.saveOAuthConfig(req.params.id, {
      clientId,
      clientSecret,
      clearCredentials,
      defaultFolder,
      defaultRemote,
    });
    res.json({ ok: true, oauth: gdriveStore.getPublic(req.params.id) });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi OAuth Google',
    });
  }
});

// 4) Start Direct Web OAuth 2.0 flow
router.post('/:id/plugins/gdrive/oauth/start', (req, res) => {
  try {
    cleanupExpiredOAuth();
    const deviceId = req.params.id;
    const creds = gdriveStore.getOAuthCredentials(deviceId);
    if (!creds) {
      res.status(400).json({
        error:
          'Google OAuth Client ID & Client Secret belum diisi. Gunakan tab "Login Web Cepat (Tanpa Setup)" atau isi Client ID/Secret terlebih dahulu.',
      });
      return;
    }

    const remoteName = assertValidRemoteName(String(req.body?.remoteName || 'gdrive'));
    const redirectUri = `${buildPublicOrigin(req)}/api/plugins/gdrive/oauth/callback`;
    const state = crypto.randomBytes(24).toString('hex');

    pendingOauthMap.set(state, {
      state,
      deviceId,
      remoteName,
      redirectUri,
      clientId: creds.clientId,
      clientSecret: creds.clientSecret,
      createdAt: Date.now(),
      status: 'pending',
    });

    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: GOOGLE_DRIVE_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });

    res.json({
      ok: true,
      state,
      redirectUri,
      authUrl: `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memulai login OAuth Google',
    });
  }
});

// 5) Poll Direct Web OAuth session
router.get('/:id/plugins/gdrive/oauth/session/:state', (req, res) => {
  cleanupExpiredOAuth();
  const session = pendingOauthMap.get(String(req.params.state || ''));
  if (!session || session.deviceId !== req.params.id) {
    res.json({ status: 'expired' });
    return;
  }
  res.json({
    status: session.status,
    remoteName: session.remoteName,
    email: session.email || null,
    error: session.error || null,
  });
});

// 6) Start Zero-Setup rclone Web Login (`rclone authorize "drive" --auth-no-open-browser`)
router.post('/:id/plugins/gdrive/rclone-login/start', async (req, res) => {
  try {
    const deviceId = req.params.id;
    const remoteName = assertValidRemoteName(String(req.body?.remoteName || 'gdrive'));

    const startCmd = [
      'set -e',
      'if ! command -v rclone >/dev/null 2>&1; then echo "ERR:rclone belum terpasang"; exit 10; fi',
      `if [ -f ${shellQuote(RCLONE_AUTH_PID)} ]; then`,
      `  OLD_PID=$(cat ${shellQuote(RCLONE_AUTH_PID)} 2>/dev/null || true)`,
      '  [ -n "$OLD_PID" ] && kill "$OLD_PID" 2>/dev/null || true',
      'fi',
      `rm -f ${shellQuote(RCLONE_AUTH_PID)} ${shellQuote(RCLONE_AUTH_LOG)} ${shellQuote(RCLONE_AUTH_META)}`,
      `umask 077`,
      `printf "%s\\n" ${shellQuote(remoteName)} > ${shellQuote(RCLONE_AUTH_META)}`,
      `: > ${shellQuote(RCLONE_AUTH_LOG)}`,
      `nohup rclone authorize "drive" --auth-no-open-browser > ${shellQuote(RCLONE_AUTH_LOG)} 2>&1 < /dev/null &`,
      `RPID=$!`,
      `echo "$RPID" > ${shellQuote(RCLONE_AUTH_PID)}`,
      'LOCAL_URL=""',
      'for i in $(seq 1 20); do',
      `  LOCAL_URL=$(grep -oE 'http://(127\\.0\\.0\\.1|localhost):53682/auth\\?state=[A-Za-z0-9._~-]+' ${shellQuote(RCLONE_AUTH_LOG)} 2>/dev/null | head -n 1 || true)`,
      '  [ -n "$LOCAL_URL" ] && break',
      '  sleep 0.4',
      'done',
      'echo "LOCAL_URL:$LOCAL_URL"',
      'if [ -n "$LOCAL_URL" ]; then',
      '  GOOGLE_URL=""',
      '  if command -v curl >/dev/null 2>&1; then',
      '    GOOGLE_URL=$(curl -sS -m 5 -D - -o /dev/null "$LOCAL_URL" 2>/dev/null | grep -i "^location:" | head -n 1 | sed -E "s/^[Ll]ocation:[[:space:]]*//" | tr -d "\\r\\n" || true)',
      '  fi',
      '  echo "GOOGLE_URL:$GOOGLE_URL"',
      'fi',
    ].join('\n');

    const result = await sshPool.exec(deviceId, startCmd, 25000);
    if (result.code !== 0) {
      res.status(400).json({
        error: `Gagal memulai rclone authorize:\n${result.stdout}\n${result.stderr}`.trim(),
      });
      return;
    }

    const localAuthUrl = (result.stdout.match(/LOCAL_URL:([^\r\n]*)/)?.[1] || '').trim() || null;
    const googleAuthUrl = (result.stdout.match(/GOOGLE_URL:([^\r\n]*)/)?.[1] || '').trim() || null;

    if (!localAuthUrl) {
      res.status(400).json({
        error: 'Tidak berhasil mendapatkan URL login dari rclone authorize. Pastikan rclone terbaru terpasang.',
      });
      return;
    }

    res.json({
      ok: true,
      remoteName,
      localAuthUrl,
      googleAuthUrl,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memulai Login Web Cepat Google Drive',
    });
  }
});

// 7) Complete Zero-Setup rclone Web Login by forwarding the redirect callback URL to STB localhost:53682
router.post('/:id/plugins/gdrive/rclone-login/complete', async (req, res) => {
  try {
    const deviceId = req.params.id;
    const remoteName = assertValidRemoteName(String(req.body?.remoteName || 'gdrive'));
    const callbackUrl = assertValidRcloneCallbackUrl(String(req.body?.callbackUrl || ''));

    // Forward callback strictly to local rclone listener on STB
    const forwardRes = await sshPool.exec(
      deviceId,
      `curl -sS -m 15 ${shellQuote(callbackUrl)} >/dev/null 2>&1 || true; sleep 1`,
      20000
    );
    if (forwardRes.code !== 0) {
      res.status(400).json({ error: `Gagal mengirim callback ke rclone di STB: ${forwardRes.stderr}` });
      return;
    }

    // Retry briefly while rclone finishes exchanging the token
    for (let i = 0; i < 6; i++) {
      const fin = await finalizeRcloneAuthSession(deviceId, remoteName);
      if (fin.saved) {
        res.json({ ok: true, remoteName, quota: fin.quota });
        return;
      }
      if (fin.error) {
        res.status(400).json({ error: fin.error });
        return;
      }
      await new Promise((r) => setTimeout(r, 800));
    }

    res.status(400).json({
      error:
        'rclone belum menerima token dari Google. Pastikan URL yang ditempel lengkap dari browser setelah menyetujui akses Google.',
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menyelesaikan login Google Drive',
    });
  }
});

// 8) Poll Zero-Setup rclone Web Login (in case browser is on the same machine as STB)
router.get('/:id/plugins/gdrive/rclone-login/poll', async (req, res) => {
  try {
    const deviceId = req.params.id;
    const metaRes = await sshPool.exec(
      deviceId,
      `cat ${shellQuote(RCLONE_AUTH_META)} 2>/dev/null || echo "gdrive"`,
      6000
    );
    const remoteName = assertValidRemoteName(metaRes.stdout.trim() || 'gdrive');
    const fin = await finalizeRcloneAuthSession(deviceId, remoteName);
    if (fin.saved) {
      res.json({ status: 'done', remoteName, quota: fin.quota });
      return;
    }
    if (fin.error) {
      res.json({ status: 'error', error: fin.error });
      return;
    }
    res.json({ status: 'pending', remoteName });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memeriksa status login rclone',
    });
  }
});

// 9) Cancel rclone Web Login session
router.post('/:id/plugins/gdrive/rclone-login/cancel', async (req, res) => {
  try {
    await sshPool.exec(
      req.params.id,
      `if [ -f ${shellQuote(RCLONE_AUTH_PID)} ]; then kill "$(cat ${shellQuote(RCLONE_AUTH_PID)} 2>/dev/null)" 2>/dev/null || true; fi; rm -f ${shellQuote(RCLONE_AUTH_PID)} ${shellQuote(RCLONE_AUTH_LOG)} ${shellQuote(RCLONE_AUTH_META)}`,
      8000
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal membatalkan sesi login rclone',
    });
  }
});

// 10) Test remote & get quota
router.post('/:id/plugins/gdrive/remotes/:remote/test', async (req, res) => {
  try {
    const remoteName = assertValidRemoteName(req.params.remote);
    const quota = await fetchRemoteQuota(req.params.id, remoteName);
    if (!quota) {
      const checkRes = await sshPool.exec(
        req.params.id,
        `timeout 15 rclone lsd ${shellQuote(`${remoteName}:`)} 2>&1 | head -n 10`,
        20000
      );
      if (checkRes.code !== 0) {
        res.status(400).json({
          error: `Koneksi ke ${remoteName}: gagal:\n${checkRes.stdout}\n${checkRes.stderr}`.trim(),
        });
        return;
      }
      res.json({ ok: true, remoteName, quota: null });
      return;
    }
    res.json({ ok: true, remoteName, quota });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menguji remote Google Drive',
    });
  }
});

// 11) List files in remote folder
router.get('/:id/plugins/gdrive/remotes/:remote/files', async (req, res) => {
  try {
    const remoteName = assertValidRemoteName(req.params.remote);
    const folder = assertValidDriveFolder(String(req.query.folder || 'MyLight-Backups'));
    const target = folder ? `${remoteName}:${folder}` : `${remoteName}:`;
    const result = await sshPool.exec(
      req.params.id,
      `timeout 20 rclone lsjson ${shellQuote(target)} --max-depth 1 2>&1 || echo "__ERR__"`,
      25000
    );
    const raw = result.stdout.trim();
    if (!raw || raw.includes('directory not found')) {
      res.json({ target, files: [] });
      return;
    }
    if (raw.includes('__ERR__') && !raw.startsWith('[')) {
      res.status(400).json({ error: `Gagal membaca isi folder ${target}` });
      return;
    }
    let parsed: Array<{
      Name?: string;
      Size?: number;
      ModTime?: string;
      IsDir?: boolean;
      MimeType?: string;
    }> = [];
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = [];
    }
    const files = (Array.isArray(parsed) ? parsed : [])
      .map((f) => ({
        name: String(f.Name || ''),
        sizeBytes: Number(f.Size) || 0,
        modTime: String(f.ModTime || ''),
        isDir: Boolean(f.IsDir),
        mimeType: String(f.MimeType || ''),
      }))
      .sort((a, b) => (b.modTime || '').localeCompare(a.modTime || ''));

    res.json({ target, files });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memuat file Google Drive',
    });
  }
});

// 12) Delete remote
router.delete('/:id/plugins/gdrive/remotes/:remote', async (req, res) => {
  try {
    const remoteName = assertValidRemoteName(req.params.remote);
    const resDel = await sshPool.exec(
      req.params.id,
      `rclone config delete ${shellQuote(remoteName)} 2>&1`,
      12000
    );
    if (resDel.code !== 0) {
      res.status(400).json({
        error: `Gagal menghapus remote ${remoteName}: ${resDel.stderr || resDel.stdout}`.trim(),
      });
      return;
    }
    gdriveStore.removeRemote(req.params.id, remoteName);
    res.json({ ok: true, deleted: remoteName });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus remote Google Drive',
    });
  }
});

export default router;
