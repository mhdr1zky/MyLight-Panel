import { Router } from 'express';
import { sshPool } from '../ssh/sshPool';
import { pluginStore } from '../store/pluginStore';
import { assertSafeWebSourcePath, shellQuote } from '../utils/sanitize';

const router = Router();

const DEFAULT_INSTALL_DIR = '/var/www/fluffychat';
const DEFAULT_PORT = 8088;
const SITES_AVAIL = '/etc/nginx/sites-available/fluffychat';
const SITES_ENABLED = '/etc/nginx/sites-enabled/fluffychat';
const CONF_D = '/etc/nginx/conf.d/fluffychat.conf';
const GH_LATEST_URL = 'https://api.github.com/repos/krille-chan/fluffychat/releases/latest';
const GH_FALLBACK_DOWNLOAD =
  'https://github.com/krille-chan/fluffychat/releases/latest/download/fluffychat-web.tar.gz';

interface StoredFluffyConfig {
  installDir?: string;
  port?: number;
  serverName?: string;
}

function parseBool(v: string | undefined): boolean {
  return v?.trim() === '1' || v?.trim() === 'yes' || v?.trim() === 'true';
}

function parseKeyValues(block: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of block.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return map;
}

function extractSection(stdout: string, name: string): string {
  const lines = stdout.split(/\r?\n/);
  const marker = `===${name}===`;
  const start = lines.findIndex((l) => l.trim() === marker);
  if (start < 0) return '';
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^===[A-Z0-9_]+===$/.test(lines[i].trim())) break;
    out.push(lines[i]);
  }
  return out.join('\n').trim();
}

function getInstallDir(deviceId: string, override?: unknown): string {
  const saved = pluginStore.get(deviceId, 'fluffychat');
  const savedCfg = (saved?.config || {}) as StoredFluffyConfig;
  const raw = String(override || savedCfg.installDir || DEFAULT_INSTALL_DIR).trim();
  const safe = assertSafeWebSourcePath(raw);
  if (!/^\/(var\/www|opt|srv|mnt)\//.test(safe)) {
    throw new Error('Folder instalasi FluffyChat harus berada di bawah /var/www/, /opt/, /srv/, atau /mnt/.');
  }
  return safe;
}

function assertValidListenPort(raw: unknown): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port harus berupa angka antara 1 sampai 65535.');
  }
  return port;
}

function assertValidServerName(raw: unknown): string {
  const clean = String(raw || '').trim();
  if (!clean) return '_';
  if (!/^[a-zA-Z0-9.*_ -]{1,253}$/.test(clean)) {
    throw new Error('Domain / server_name tidak valid.');
  }
  return clean;
}

function normalizeHomeserverUrl(raw: string): string {
  const clean = raw.trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) {
    return clean;
  }
  return `https://${clean}`;
}

function buildNginxConfig(installDir: string, port: number, serverName: string): string {
  return [
    '# Managed by MyLight Panel — FluffyChat Web Plugin',
    'server {',
    `    listen ${port};`,
    `    listen [::]:${port};`,
    `    server_name ${serverName || '_'};`,
    `    root ${installDir};`,
    '    index index.html;',
    '',
    '    client_max_body_size 20M;',
    '    gzip on;',
    '    gzip_vary on;',
    '    gzip_types text/plain text/css application/javascript application/json application/wasm image/svg+xml;',
    '',
    '    # Always reload config.json and index.html immediately when changed',
    '    location ~* ^/(config\\.json|index\\.html|flutter_service_worker\\.js)$ {',
    '        add_header Cache-Control "no-store, no-cache, must-revalidate";',
    '        try_files $uri =404;',
    '    }',
    '',
    '    location / {',
    '        try_files $uri $uri/ /index.html;',
    '    }',
    '}',
    '',
  ].join('\n');
}

async function fetchLatestRelease(): Promise<{
  latestVersion: string;
  downloadUrl: string;
  publishedAt: string | null;
  htmlUrl: string;
  releaseNotes: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const resp = await fetch(GH_LATEST_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'MyLight-Panel',
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        latestVersion: 'latest',
        downloadUrl: GH_FALLBACK_DOWNLOAD,
        publishedAt: null,
        htmlUrl: 'https://github.com/krille-chan/fluffychat/releases/latest',
        releaseNotes: '',
      };
    }
    const data = (await resp.json()) as {
      tag_name?: string;
      published_at?: string;
      html_url?: string;
      body?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };
    const webAsset = (data.assets || []).find(
      (a) =>
        a.name &&
        /fluffychat.*web.*\.(tar\.gz|tgz)$/i.test(a.name) &&
        typeof a.browser_download_url === 'string'
    );
    return {
      latestVersion: data.tag_name || 'latest',
      downloadUrl: webAsset?.browser_download_url || GH_FALLBACK_DOWNLOAD,
      publishedAt: data.published_at || null,
      htmlUrl: data.html_url || 'https://github.com/krille-chan/fluffychat/releases/latest',
      releaseNotes: String(data.body || '').slice(0, 1200),
    };
  } catch {
    return {
      latestVersion: 'latest',
      downloadUrl: GH_FALLBACK_DOWNLOAD,
      publishedAt: null,
      htmlUrl: 'https://github.com/krille-chan/fluffychat/releases/latest',
      releaseNotes: '',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function applyNginxVhost(
  deviceId: string,
  installDir: string,
  port: number,
  serverName: string,
  enable: boolean
): Promise<{ configPath: string; output: string }> {
  const nginxConf = buildNginxConfig(installDir, port, serverName);
  const b64 = Buffer.from(nginxConf, 'utf8').toString('base64');
  const cmd = [
    'set -e',
    'if ! command -v nginx >/dev/null 2>&1; then echo "ERROR:NO_NGINX"; exit 1; fi',
    'if [ -d /etc/nginx/sites-available ] && [ -d /etc/nginx/sites-enabled ]; then',
    `  TARGET=${shellQuote(SITES_AVAIL)}`,
    '  USE_SYMLINK=1',
    'else',
    `  TARGET=${shellQuote(CONF_D)}`,
    '  USE_SYMLINK=0',
    'fi',
    'if [ -f "$TARGET" ]; then cp "$TARGET" "${TARGET}.mylight.bak"; fi',
    `echo ${shellQuote(b64)} | base64 -d > "$TARGET"`,
    'if [ "$USE_SYMLINK" = "1" ]; then',
    enable
      ? `  ln -sf ${shellQuote(SITES_AVAIL)} ${shellQuote(SITES_ENABLED)}`
      : `  rm -f ${shellQuote(SITES_ENABLED)}`,
    'fi',
    'if ! nginx -t 2>&1; then',
    '  if [ -f "${TARGET}.mylight.bak" ]; then mv "${TARGET}.mylight.bak" "$TARGET"; else rm -f "$TARGET"; fi',
    enable ? `  [ "$USE_SYMLINK" = "1" ] && rm -f ${shellQuote(SITES_ENABLED)} || true` : '  true',
    '  echo "ERROR:NGINX_TEST_FAILED"; exit 1',
    'fi',
    'if systemctl is-active --quiet nginx 2>/dev/null; then',
    '  systemctl reload nginx 2>&1',
    'else',
    enable ? '  systemctl start nginx 2>&1 || true' : '  true',
    'fi',
    'echo "TARGET=$TARGET"',
    'echo "NGINX_OK"',
  ].join('\n');

  const out = await sshPool.exec(deviceId, cmd, 30000);
  if (out.stdout.includes('ERROR:NO_NGINX')) {
    throw new Error('Nginx belum terpasang di server. Aktifkan/pasang Web Stack (Nginx) terlebih dahulu.');
  }
  if (out.code !== 0 || !out.stdout.includes('NGINX_OK')) {
    throw new Error(`Konfigurasi Nginx gagal (di-rollback):\n${out.stdout.trim() || out.stderr.trim()}`);
  }
  const targetMatch = out.stdout.match(/^TARGET=(.+)$/m);
  return {
    configPath: targetMatch?.[1]?.trim() || SITES_AVAIL,
    output: out.stdout.trim(),
  };
}

// 1) Status overview
router.get('/:id/plugins/fluffychat/status', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const installDir = getInstallDir(deviceId);
    const cmd = [
      'echo "===INFO==="',
      `DIR=${shellQuote(installDir)}`,
      'echo "installDir=$DIR"',
      'echo "installed=$([ -f "$DIR/index.html" ] && echo 1 || echo 0)"',
      'echo "installedVersion=$([ -f "$DIR/.mylight-version" ] && head -n 1 "$DIR/.mylight-version" || true)"',
      'echo "diskUsage=$([ -d "$DIR" ] && du -sh "$DIR" 2>/dev/null | awk \'{print $1}\' || echo 0)"',
      'echo "nginxInstalled=$(command -v nginx >/dev/null 2>&1 && echo 1 || echo 0)"',
      'echo "nginxActive=$(systemctl is-active nginx 2>/dev/null | head -n 1 || echo inactive)"',
      'CFG_PATH=""',
      `if [ -f ${SITES_AVAIL} ]; then CFG_PATH="${SITES_AVAIL}"; elif [ -f ${CONF_D} ]; then CFG_PATH="${CONF_D}"; fi`,
      'echo "nginxConfigPath=$CFG_PATH"',
      'SITE_EN=0',
      `if [ -L ${SITES_ENABLED} ] || [ -f ${SITES_ENABLED} ] || [ -f ${CONF_D} ]; then SITE_EN=1; fi`,
      'echo "siteEnabled=$SITE_EN"',
      'if [ -n "$CFG_PATH" ]; then',
      '  PORT=$(grep -hE "^[[:space:]]*listen[[:space:]]+" "$CFG_PATH" 2>/dev/null | head -n 1 | grep -oE "[0-9]+" | head -n 1 || true)',
      '  SNAME=$(grep -hE "^[[:space:]]*server_name[[:space:]]+" "$CFG_PATH" 2>/dev/null | head -n 1 | sed -E "s/^[[:space:]]*server_name[[:space:]]+//; s/;.*//" | xargs || true)',
      '  echo "port=$PORT"',
      '  echo "serverName=$SNAME"',
      'else',
      '  echo "port="',
      '  echo "serverName="',
      'fi',
      'echo "===CONFIG_JSON==="',
      'if [ -f "$DIR/config.json" ]; then cat "$DIR/config.json"; fi',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 20000);
    const info = parseKeyValues(extractSection(out.stdout, 'INFO'));
    const rawConfig = extractSection(out.stdout, 'CONFIG_JSON');
    let parsedConfig: Record<string, unknown> = {};
    if (rawConfig) {
      try {
        const obj = JSON.parse(rawConfig);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsedConfig = obj as Record<string, unknown>;
        }
      } catch {
        parsedConfig = {};
      }
    }

    const saved = pluginStore.get(deviceId, 'fluffychat');
    const savedCfg = (saved?.config || {}) as StoredFluffyConfig;
    const port = Number(info.port) || savedCfg.port || DEFAULT_PORT;
    const serverName = (info.serverName || savedCfg.serverName || '_').trim() || '_';

    res.json({
      installDir: info.installDir || installDir,
      installed: parseBool(info.installed),
      installedVersion: (info.installedVersion || '').trim() || null,
      diskUsage: (info.diskUsage || '').trim() || '0',
      nginxInstalled: parseBool(info.nginxInstalled),
      nginxActive: (info.nginxActive || 'inactive').split(/\s+/)[0] || 'inactive',
      nginxConfigPath: (info.nginxConfigPath || '').trim() || null,
      siteEnabled: parseBool(info.siteEnabled),
      port,
      serverName,
      configJson: parsedConfig,
      rawConfigJson: rawConfig || JSON.stringify(
        {
          applicationName: 'FluffyChat',
          defaultHomeserver: 'matrix.org',
          presetHomeserver: '',
          welcomeText: '',
          privacyUrl: '',
        },
        null,
        2
      ),
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca status FluffyChat',
    });
  }
});

// 2) Check latest GitHub release
router.get('/:id/plugins/fluffychat/check-update', async (_req, res) => {
  try {
    const info = await fetchLatestRelease();
    res.json(info);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memeriksa versi terbaru FluffyChat',
    });
  }
});

// 3) Install / Update FluffyChat Web
router.post('/:id/plugins/fluffychat/install', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const installDir = getInstallDir(deviceId, req.body?.installDir);
    const port = assertValidListenPort(req.body?.port ?? DEFAULT_PORT);
    const serverName = assertValidServerName(req.body?.serverName);
    const startNow = req.body?.startNow !== false;
    const isUpdate = Boolean(req.body?.isUpdate);

    const release = await fetchLatestRelease();
    const safeUrl = release.downloadUrl;
    if (!/^https:\/\/github\.com\/krille-chan\/fluffychat\//i.test(safeUrl)) {
      throw new Error('URL unduhan FluffyChat tidak valid.');
    }

    const defaultCfgObj = {
      applicationName: String(req.body?.applicationName || 'FluffyChat').trim() || 'FluffyChat',
      defaultHomeserver: String(req.body?.defaultHomeserver || 'matrix.org').trim() || 'matrix.org',
      presetHomeserver: String(req.body?.presetHomeserver || '').trim(),
      welcomeText: String(req.body?.welcomeText || '').trim(),
      privacyUrl: String(req.body?.privacyUrl || '').trim(),
    };
    const cfgB64 = Buffer.from(JSON.stringify(defaultCfgObj, null, 2), 'utf8').toString('base64');

    const cmd = [
      'set -e',
      'TMP_DIR=$(mktemp -d /tmp/mylight-fluffychat.XXXXXX)',
      'trap "rm -rf $TMP_DIR" EXIT',
      `URL=${shellQuote(safeUrl)}`,
      `DIR=${shellQuote(installDir)}`,
      'echo "Mengunduh FluffyChat Web ($URL)..."',
      'if command -v curl >/dev/null 2>&1; then',
      '  curl -fsSL "$URL" -o "$TMP_DIR/fluffychat-web.tar.gz"',
      'elif command -v wget >/dev/null 2>&1; then',
      '  wget -qO "$TMP_DIR/fluffychat-web.tar.gz" "$URL"',
      'else',
      '  echo "ERROR:NO_CURL_WGET"; exit 1',
      'fi',
      'mkdir -p "$TMP_DIR/extracted"',
      'tar -xzf "$TMP_DIR/fluffychat-web.tar.gz" -C "$TMP_DIR/extracted"',
      'INDEX_FILE=$(find "$TMP_DIR/extracted" -maxdepth 4 -name "index.html" | head -n 1 || true)',
      'if [ -z "$INDEX_FILE" ]; then echo "ERROR:NO_INDEX_HTML"; exit 1; fi',
      'SRC_DIR=$(dirname "$INDEX_FILE")',
      'if [ -f "$DIR/config.json" ]; then cp "$DIR/config.json" "$TMP_DIR/config.json.keep"; fi',
      'mkdir -p "$DIR"',
      'find "$DIR" -mindepth 1 -maxdepth 1 ! -name "config.json" -exec rm -rf {} +',
      'cp -r "$SRC_DIR"/. "$DIR"/',
      isUpdate
        ? 'if [ -f "$TMP_DIR/config.json.keep" ]; then cp "$TMP_DIR/config.json.keep" "$DIR/config.json"; fi'
        : `if [ -f "$TMP_DIR/config.json.keep" ]; then cp "$TMP_DIR/config.json.keep" "$DIR/config.json"; else echo ${shellQuote(cfgB64)} | base64 -d > "$DIR/config.json"; fi`,
      `if [ ! -f "$DIR/config.json" ]; then echo ${shellQuote(cfgB64)} | base64 -d > "$DIR/config.json"; fi`,
      `echo ${shellQuote(release.latestVersion)} > "$DIR/.mylight-version"`,
      'if id -u www-data >/dev/null 2>&1; then chown -R www-data:www-data "$DIR" || true; fi',
      'chmod -R a+rX "$DIR"',
      'echo "FILES_OK"',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 180000);
    if (out.code !== 0 || !out.stdout.includes('FILES_OK')) {
      throw new Error(out.stderr.trim() || out.stdout.trim() || 'Gagal memasang FluffyChat Web.');
    }

    const logs: string[] = [
      `FluffyChat Web (${release.latestVersion}) berhasil dipasang di ${installDir}.`,
    ];

    let enabled = false;
    if (!isUpdate) {
      try {
        const ng = await applyNginxVhost(deviceId, installDir, port, serverName, startNow);
        logs.push(`Konfigurasi Nginx disimpan di ${ng.configPath} (port :${port}, server_name: ${serverName}).`);
        enabled = startNow;
      } catch (ngErr) {
        logs.push(
          `Catatan Nginx: ${ngErr instanceof Error ? ngErr.message : 'belum dikonfigurasi otomatis'}`
        );
      }
    } else {
      const saved = pluginStore.get(deviceId, 'fluffychat');
      enabled = Boolean(saved?.enabled);
      logs.push('config.json lama tetap dipertahankan.');
    }

    pluginStore.upsert({
      deviceId,
      pluginId: 'fluffychat',
      installed: true,
      enabled,
      version: '1.0.0',
      config: { installDir, port, serverName },
    });

    res.json({
      ok: true,
      version: release.latestVersion,
      installDir,
      port,
      serverName,
      output: logs.join('\n'),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menginstall FluffyChat Web',
    });
  }
});

// 4) Toggle Enable / Disable Nginx vhost
router.post('/:id/plugins/fluffychat/toggle', async (req, res) => {
  const deviceId = req.params.id;
  const enable = Boolean(req.body?.enable);
  try {
    const installDir = getInstallDir(deviceId);
    const saved = pluginStore.get(deviceId, 'fluffychat');
    const savedCfg = (saved?.config || {}) as StoredFluffyConfig;
    const port = savedCfg.port || DEFAULT_PORT;
    const serverName = savedCfg.serverName || '_';

    const cmd = enable
      ? [
          'set -e',
          'if ! command -v nginx >/dev/null 2>&1; then echo "ERROR:NO_NGINX"; exit 1; fi',
          `if [ ! -f ${shellQuote(SITES_AVAIL)} ] && [ ! -f ${shellQuote(CONF_D)} ]; then echo "NEED_CREATE"; exit 0; fi`,
          `if [ -f ${shellQuote(SITES_AVAIL)} ] && [ -d /etc/nginx/sites-enabled ]; then ln -sf ${shellQuote(SITES_AVAIL)} ${shellQuote(SITES_ENABLED)}; fi`,
          'nginx -t 2>&1',
          'if systemctl is-active --quiet nginx 2>/dev/null; then systemctl reload nginx 2>&1; else systemctl start nginx 2>&1; fi',
          'echo "TOGGLED_OK"',
        ].join('\n')
      : [
          'set -e',
          `rm -f ${shellQuote(SITES_ENABLED)}`,
          'if command -v nginx >/dev/null 2>&1 && systemctl is-active --quiet nginx 2>/dev/null; then nginx -t 2>&1 && systemctl reload nginx 2>&1; fi',
          'echo "TOGGLED_OK"',
        ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 30000);
    if (out.stdout.includes('ERROR:NO_NGINX')) {
      res.status(400).json({ error: 'Nginx belum terpasang di server.' });
      return;
    }
    if (out.stdout.includes('NEED_CREATE')) {
      await applyNginxVhost(deviceId, installDir, port, serverName, true);
    } else if (out.code !== 0) {
      res.status(400).json({ error: out.stderr.trim() || out.stdout.trim() || 'Gagal mengubah status FluffyChat.' });
      return;
    }

    pluginStore.upsert({
      deviceId,
      pluginId: 'fluffychat',
      installed: true,
      enabled: enable,
      version: '1.0.0',
      config: { installDir, port, serverName },
    });

    res.json({
      ok: true,
      enabled: enable,
      output: enable ? 'FluffyChat Web diaktifkan.' : 'FluffyChat Web dinonaktifkan.',
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal mengubah status FluffyChat',
    });
  }
});

// 5) Update Nginx routing (port / domain server_name)
router.put('/:id/plugins/fluffychat/routing', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const installDir = getInstallDir(deviceId, req.body?.installDir);
    const port = assertValidListenPort(req.body?.port ?? DEFAULT_PORT);
    const serverName = assertValidServerName(req.body?.serverName);
    const enable = req.body?.enable !== false;

    const ng = await applyNginxVhost(deviceId, installDir, port, serverName, enable);

    pluginStore.upsert({
      deviceId,
      pluginId: 'fluffychat',
      installed: true,
      enabled: enable,
      version: '1.0.0',
      config: { installDir, port, serverName },
    });

    res.json({
      ok: true,
      port,
      serverName,
      configPath: ng.configPath,
      output: `Routing FluffyChat diperbarui (port :${port}, server_name: ${serverName}).`,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memperbarui routing Nginx FluffyChat',
    });
  }
});

// 6) Update config.json (homeserver, preset, branding, or raw JSON)
router.put('/:id/plugins/fluffychat/config', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const installDir = getInstallDir(deviceId, req.body?.installDir);
    let jsonObj: Record<string, unknown>;

    if (typeof req.body?.rawConfigJson === 'string' && req.body.rawConfigJson.trim()) {
      const parsed = JSON.parse(req.body.rawConfigJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('config.json harus berupa objek JSON yang valid.');
      }
      jsonObj = parsed as Record<string, unknown>;
    } else {
      jsonObj = (req.body?.config && typeof req.body.config === 'object')
        ? { ...(req.body.config as Record<string, unknown>) }
        : {};
    }

    const formatted = `${JSON.stringify(jsonObj, null, 2)}\n`;
    const b64 = Buffer.from(formatted, 'utf8').toString('base64');
    const cmd = [
      'set -e',
      `DIR=${shellQuote(installDir)}`,
      'if [ ! -d "$DIR" ]; then echo "ERROR:NO_DIR"; exit 1; fi',
      'if [ -f "$DIR/config.json" ]; then cp "$DIR/config.json" "$DIR/config.json.bak"; fi',
      `echo ${shellQuote(b64)} | base64 -d > "$DIR/config.json"`,
      'if id -u www-data >/dev/null 2>&1; then chown www-data:www-data "$DIR/config.json" || true; fi',
      'chmod 644 "$DIR/config.json"',
      'echo "CONFIG_SAVED"',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 15000);
    if (out.stdout.includes('ERROR:NO_DIR')) {
      res.status(400).json({ error: `Folder ${installDir} belum ada. Install FluffyChat terlebih dahulu.` });
      return;
    }
    if (out.code !== 0 || !out.stdout.includes('CONFIG_SAVED')) {
      res.status(400).json({ error: out.stderr.trim() || out.stdout.trim() || 'Gagal menyimpan config.json.' });
      return;
    }

    res.json({
      ok: true,
      configJson: jsonObj,
      rawConfigJson: formatted,
      output: 'config.json FluffyChat berhasil disimpan (refresh browser tanpa cache untuk melihat perubahan).',
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menyimpan config.json FluffyChat',
    });
  }
});

// 7) Test Matrix homeserver connectivity (with .well-known auto-discovery)
router.post('/:id/plugins/fluffychat/test-homeserver', async (req, res) => {
  const raw = String(req.body?.homeserver || '').trim();
  if (!raw) {
    res.status(400).json({ error: 'Masukkan domain atau URL homeserver Matrix terlebih dahulu.' });
    return;
  }

  let baseUrl = normalizeHomeserverUrl(raw);
  const started = Date.now();
  const tryFetchJson = async (url: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const r = await fetch(url, { signal: controller.signal });
      if (!r.ok) return null;
      return (await r.json()) as Record<string, unknown>;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let resolvedUrl = baseUrl;
    let wellKnownUsed = false;

    const wk = await tryFetchJson(`${baseUrl}/.well-known/matrix/client`);
    const wkBase = (wk?.['m.homeserver'] as { base_url?: string } | undefined)?.base_url;
    if (typeof wkBase === 'string' && /^https?:\/\//i.test(wkBase)) {
      resolvedUrl = wkBase.replace(/\/+$/, '');
      wellKnownUsed = true;
    }

    const versionsData = await tryFetchJson(`${resolvedUrl}/_matrix/client/versions`);
    const versions = Array.isArray(versionsData?.versions)
      ? (versionsData!.versions as string[])
      : [];

    if (!versionsData || versions.length === 0) {
      res.json({
        ok: false,
        homeserver: raw,
        resolvedUrl,
        wellKnownUsed,
        latencyMs: Date.now() - started,
        error: `Tidak dapat menjangkau ${resolvedUrl}/_matrix/client/versions`,
      });
      return;
    }

    res.json({
      ok: true,
      homeserver: raw,
      resolvedUrl,
      wellKnownUsed,
      latencyMs: Date.now() - started,
      versions: versions.slice(-5),
    });
  } catch (err) {
    res.json({
      ok: false,
      homeserver: raw,
      resolvedUrl: baseUrl,
      wellKnownUsed: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : 'Gagal menghubungi homeserver Matrix',
    });
  }
});

// 8) Uninstall FluffyChat Web files & Nginx vhost
router.delete('/:id/plugins/fluffychat/uninstall', async (req, res) => {
  const deviceId = req.params.id;
  const removeFiles = Boolean(req.body?.removeFiles);
  try {
    const installDir = getInstallDir(deviceId);
    const cmd = [
      `rm -f ${shellQuote(SITES_ENABLED)} ${shellQuote(SITES_AVAIL)} ${shellQuote(CONF_D)}`,
      'if command -v nginx >/dev/null 2>&1 && systemctl is-active --quiet nginx 2>/dev/null; then nginx -t 2>&1 && systemctl reload nginx 2>&1 || true; fi',
      removeFiles ? `rm -rf ${shellQuote(installDir)}` : 'true',
      'echo "UNINSTALL_OK"',
    ].join('\n');

    await sshPool.exec(deviceId, cmd, 30000);
    pluginStore.remove(deviceId, 'fluffychat');
    res.json({
      ok: true,
      output: removeFiles
        ? `FluffyChat Web, folder ${installDir}, dan konfigurasi Nginx telah dihapus.`
        : 'Konfigurasi Nginx FluffyChat dihapus (file aplikasi tetap disimpan).',
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus FluffyChat Web',
    });
  }
});

export default router;
