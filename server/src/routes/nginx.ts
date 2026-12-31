import { Router } from 'express';
import { sshPool } from '../ssh/sshPool';
import {
  assertSafeUnixPath,
  assertValidSiteName,
  shellQuote,
} from '../utils/sanitize';

const router = Router();

export type NginxSiteSource = 'nginx' | 'conf.d' | 'aapanel';

export interface NginxEnvironment {
  flavor: 'aapanel' | 'system' | 'unknown';
  defaultSource: NginxSiteSource;
  defaultVhostDir: string;
  defaultWebRoot: string;
  phpInclude: string | null;
  phpSocket: string | null;
  phpIncludes: string[];
  phpSockets: string[];
}

const NGINX_BIN_SETUP =
  'NGINX_BIN=$(command -v nginx 2>/dev/null || ([ -x /www/server/nginx/sbin/nginx ] && echo /www/server/nginx/sbin/nginx) || echo nginx)';
const NGINX_RELOAD_CMD =
  'if systemctl is-active --quiet nginx 2>/dev/null; then systemctl reload nginx 2>&1; else "$NGINX_BIN" -s reload 2>&1; fi';

const NGINX_ENV_PROBE_LINES = [
  'echo "===ENV==="',
  'MASTER=$(ps -eo args 2>/dev/null | grep "[n]ginx: master process" | head -n 1 || true)',
  'FLAVOR="unknown"',
  'if echo "$MASTER" | grep -q "/www/server/nginx"; then',
  '  FLAVOR="aapanel"',
  'elif [ -f /www/server/nginx/conf/nginx.conf ] && grep -qs "/www/server/panel/vhost/nginx" /www/server/nginx/conf/nginx.conf; then',
  '  FLAVOR="aapanel"',
  'elif [ -d /etc/nginx/sites-available ] || command -v nginx >/dev/null 2>&1; then',
  '  FLAVOR="system"',
  'fi',
  'echo "flavor=$FLAVOR"',
  'echo "phpIncludes=$(ls -1 /www/server/nginx/conf/enable-php-*.conf 2>/dev/null | xargs -r -n1 basename | grep -v "^enable-php-00\\.conf$" | sort -V | paste -sd, - || true)"',
  'echo "phpSockets=$(ls -1 /tmp/php-cgi-*.sock /run/php/php*-fpm.sock 2>/dev/null | sort -V | paste -sd, - || true)"',
];

function parseNginxEnvironment(raw: string): NginxEnvironment {
  const kv: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  const flavorRaw = kv.flavor;
  const flavor: NginxEnvironment['flavor'] =
    flavorRaw === 'aapanel' || flavorRaw === 'system' ? flavorRaw : 'unknown';
  const phpIncludes = (kv.phpIncludes || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^enable-php-\d{2,3}\.conf$/.test(s));
  const phpSockets = (kv.phpSockets || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('/') && s.endsWith('.sock'));

  const isAaPanel = flavor === 'aapanel';
  return {
    flavor,
    defaultSource: isAaPanel ? 'aapanel' : 'nginx',
    defaultVhostDir: isAaPanel ? '/www/server/panel/vhost/nginx' : '/etc/nginx/sites-available',
    defaultWebRoot: isAaPanel ? '/www/wwwroot' : '/var/www',
    phpInclude: phpIncludes.length > 0 ? phpIncludes[phpIncludes.length - 1] : null,
    phpSocket: phpSockets.length > 0 ? phpSockets[phpSockets.length - 1] : null,
    phpIncludes,
    phpSockets,
  };
}

function isAaPanelStopRoot(target: string): boolean {
  return /^\/www\/server\/stop(?:\/|$)/.test(target.trim());
}

interface NginxSiteSummary {
  name: string;
  source: NginxSiteSource;
  configPath: string;
  enabled: boolean;
  stopped: boolean;
  hasBackup: boolean;
  serverNames: string[];
  listenPorts: string[];
  mode: 'proxy' | 'php' | 'static' | 'unknown';
  target: string;
  publicUrl: string | null;
  sizeBytes: number;
  modifiedAt: string;
}

interface NginxWwwrootDir {
  name: string;
  path: string;
  modifiedAt: string;
}

function assertValidSiteSource(raw: unknown): NginxSiteSource {
  const val = String(raw || 'nginx').trim();
  if (val === 'nginx' || val === 'conf.d' || val === 'aapanel') {
    return val;
  }
  throw new Error(`Sumber config Nginx tidak valid: ${val}`);
}

function resolveSitePaths(name: string, source: NginxSiteSource): {
  dir: string;
  activePath: string;
  disabledPath: string | null;
  enabledLink: string | null;
} {
  if (source === 'conf.d') {
    const dir = '/etc/nginx/conf.d';
    return {
      dir,
      activePath: `${dir}/${name}`,
      disabledPath: `${dir}/${name}.disabled`,
      enabledLink: null,
    };
  }
  if (source === 'aapanel') {
    const dir = '/www/server/panel/vhost/nginx';
    return {
      dir,
      activePath: `${dir}/${name}`,
      disabledPath: `${dir}/${name}.disabled`,
      enabledLink: null,
    };
  }
  const dir = '/etc/nginx/sites-available';
  return {
    dir,
    activePath: `${dir}/${name}`,
    disabledPath: null,
    enabledLink: `/etc/nginx/sites-enabled/${name}`,
  };
}

function parseTailscaleFunnelPortMap(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  let currentBase = '';
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const baseMatch = trimmed.match(/^(https?:\/\/[^\s(]+)/i);
    if (baseMatch) {
      currentBase = baseMatch[1].replace(/\/+$/, '');
      continue;
    }
    if (!currentBase) continue;
    const routeMatch = trimmed.match(/^\|--\s+(\/\S*)\s+proxy\s+https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/i);
    if (routeMatch) {
      const routePath = routeMatch[1] === '/' ? '/' : routeMatch[1].replace(/\/+$/, '');
      const port = routeMatch[2];
      map.set(port, `${currentBase}${routePath}`);
    }
  }
  return map;
}

function extractPortNumber(listenPorts: string[]): string | null {
  for (const entry of listenPorts) {
    const colonMatch = entry.match(/:(\d{1,5})\b/);
    if (colonMatch) return colonMatch[1];
    const plainMatch = entry.match(/^\s*(\d{1,5})\b/);
    if (plainMatch) return plainMatch[1];
  }
  return null;
}

function resolvePublicUrl(
  listenPorts: string[],
  serverNames: string[],
  funnelMap: Map<string, string>
): string | null {
  const port = extractPortNumber(listenPorts);
  if (port && funnelMap.has(port)) {
    return funnelMap.get(port) || null;
  }
  const realDomain = serverNames.find(
    (s) => s && s !== '_' && s !== 'localhost' && !/^\d+\.\d+\.\d+\.\d+$/.test(s)
  );
  if (realDomain) {
    const isSsl = listenPorts.some((p) => /\bssl\b/i.test(p) || p.includes('443'));
    const scheme = isSsl ? 'https' : 'http';
    const showPort = port && port !== '80' && port !== '443' ? `:${port}` : '';
    return `${scheme}://${realDomain}${showPort}`;
  }
  return null;
}

function detectSiteMeta(content: string): {
  serverNames: string[];
  listenPorts: string[];
  mode: NginxSiteSummary['mode'];
  target: string;
} {
  const serverNames = Array.from(content.matchAll(/^\s*server_name\s+([^;]+);/gm))
    .flatMap((m) => m[1].trim().split(/\s+/))
    .filter(Boolean);

  const listenPorts = Array.from(content.matchAll(/^\s*listen\s+([^;]+);/gm))
    .map((m) => m[1].trim())
    .filter(Boolean);

  const proxyMatch = content.match(/^\s*proxy_pass\s+([^;]+);/m);
  if (proxyMatch) {
    return {
      serverNames: Array.from(new Set(serverNames)),
      listenPorts: Array.from(new Set(listenPorts)),
      mode: 'proxy',
      target: proxyMatch[1].trim(),
    };
  }

  const rootMatch = content.match(/^\s*root\s+([^;]+);/m);
  if (/^\s*fastcgi_pass\s+/m.test(content) || /^\s*include\s+.*enable-php/im.test(content)) {
    return {
      serverNames: Array.from(new Set(serverNames)),
      listenPorts: Array.from(new Set(listenPorts)),
      mode: 'php',
      target: rootMatch ? rootMatch[1].trim() : '-',
    };
  }

  if (rootMatch) {
    return {
      serverNames: Array.from(new Set(serverNames)),
      listenPorts: Array.from(new Set(listenPorts)),
      mode: 'static',
      target: rootMatch[1].trim(),
    };
  }

  return {
    serverNames: Array.from(new Set(serverNames)),
    listenPorts: Array.from(new Set(listenPorts)),
    mode: 'unknown',
    target: '-',
  };
}

function buildNginxConfig(opts: {
  name: string;
  source?: NginxSiteSource;
  mode: 'proxy' | 'php' | 'static';
  serverName: string;
  listenPort: number;
  rootPath?: string;
  proxyPass?: string;
  phpInclude?: string | null;
  phpSocket?: string | null;
}): string {
  const safeServerName = opts.serverName.trim() || '_';
  const port = Math.max(1, Math.min(65535, Math.floor(opts.listenPort || 80)));
  const isAaPanel = opts.source === 'aapanel';
  const logBase = opts.name.replace(/\.conf$/i, '');
  const accessLog = isAaPanel
    ? `/www/wwwlogs/${logBase}.log`
    : `/var/log/nginx/${logBase}_access.log`;
  const errorLog = isAaPanel
    ? `/www/wwwlogs/${logBase}.error.log`
    : `/var/log/nginx/${logBase}_error.log`;
  const defaultWebRoot = isAaPanel ? '/www/wwwroot' : '/var/www';

  if (opts.mode === 'proxy') {
    const proxyUrl = (opts.proxyPass || 'http://127.0.0.1:8080').trim();
    if (!/^https?:\/\/[^\s;]+$/i.test(proxyUrl)) {
      throw new Error('URL proxy_pass tidak valid (harus diawali http:// atau https://)');
    }
    const rootComment = opts.rootPath?.trim()
      ? `    # project_root ${assertSafeUnixPath(opts.rootPath.trim())}\n`
      : '';
    return `server {
    listen ${port};
    server_name ${safeServerName};
${rootComment}
    access_log ${accessLog};
    error_log ${errorLog};

    location / {
        proxy_pass ${proxyUrl};
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
`;
  }

  const root = assertSafeUnixPath(opts.rootPath || `${defaultWebRoot}/${logBase}`);
  if (opts.mode === 'php') {
    const safePhpInclude =
      opts.phpInclude && /^enable-php-\d{2,3}\.conf$/.test(opts.phpInclude)
        ? opts.phpInclude
        : null;
    const safePhpSocket =
      opts.phpSocket && /^\/[a-zA-Z0-9._/-]+\.sock$/.test(opts.phpSocket)
        ? opts.phpSocket
        : null;

    const phpBlock =
      isAaPanel && safePhpInclude
        ? `    include ${safePhpInclude};`
        : isAaPanel && safePhpSocket
          ? `    location ~ \\.php$ {
        fastcgi_pass unix:${safePhpSocket};
        fastcgi_index index.php;
        include fastcgi.conf;
    }`
          : `    location ~ \\.php$ {
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:${safePhpSocket || '/run/php/php8.2-fpm.sock'};
    }`;

    return `server {
    listen ${port};
    server_name ${safeServerName};
    root ${root};
    index index.php index.html index.htm;

    access_log ${accessLog};
    error_log ${errorLog};

    location / {
        try_files $uri $uri/ /index.php?$query_string;
    }

${phpBlock}

    location ~ /\\.ht {
        deny all;
    }
}
`;
  }

  return `server {
    listen ${port};
    server_name ${safeServerName};
    root ${root};
    index index.html index.htm;

    access_log ${accessLog};
    error_log ${errorLog};

    location / {
        try_files $uri $uri/ =404;
    }
}
`;
}

async function writeFileViaSsh(deviceId: string, remotePath: string, content: string): Promise<void> {
  const client = await sshPool.getClient(deviceId);
  await new Promise<void>((resolve, reject) => {
    client.sftp((err, sftp) => {
      if (err) return reject(err);
      const stream = sftp.createWriteStream(remotePath, { mode: 0o644 });
      stream.on('error', (sErr: Error) => {
        sftp.end();
        reject(sErr);
      });
      stream.on('close', () => {
        sftp.end();
        resolve();
      });
      stream.end(Buffer.from(content, 'utf8'));
    });
  });
}

// List all Nginx sites (sites-available, conf.d, and aaPanel vhosts)
router.get('/:id/nginx/sites', async (req, res) => {
  try {
    const cmd = [
      'echo "===ENABLED==="',
      'ls -1 /etc/nginx/sites-enabled 2>/dev/null || true',
      'echo "===AVAILABLE==="',
      'for f in /etc/nginx/sites-available/*; do',
      '  [ -f "$f" ] || continue',
      '  base=$(basename "$f")',
      '  echo "===SITE_START:nginx|$base|$f==="',
      '  stat -c "%s|%Y" "$f" 2>/dev/null || echo "0|0"',
      '  echo "---CONTENT---"',
      '  cat "$f"',
      '  echo ""',
      '  echo "===SITE_END==="',
      'done',
      'for f in /etc/nginx/conf.d/*.conf /etc/nginx/conf.d/*.conf.disabled /etc/nginx/conf.d/*.bak; do',
      '  [ -f "$f" ] || continue',
      '  if [ -L "$f" ]; then',
      '    tgt=$(readlink -f "$f" 2>/dev/null || true)',
      '    case "$tgt" in /etc/nginx/sites-available/*) continue;; esac',
      '  fi',
      '  base=$(basename "$f")',
      '  echo "===SITE_START:conf.d|$base|$f==="',
      '  stat -c "%s|%Y" "$f" 2>/dev/null || echo "0|0"',
      '  echo "---CONTENT---"',
      '  cat "$f"',
      '  echo ""',
      '  echo "===SITE_END==="',
      'done',
      'for f in /www/server/panel/vhost/nginx/*.conf /www/server/panel/vhost/nginx/*.conf.disabled /www/server/panel/vhost/nginx/*.bak; do',
      '  [ -f "$f" ] || continue',
      '  base=$(basename "$f")',
      '  echo "===SITE_START:aapanel|$base|$f==="',
      '  stat -c "%s|%Y" "$f" 2>/dev/null || echo "0|0"',
      '  echo "---CONTENT---"',
      '  cat "$f"',
      '  echo ""',
      '  echo "===SITE_END==="',
      'done',
      'echo "===WWWROOT==="',
      'for d in /www/wwwroot/*; do',
      '  [ -d "$d" ] || continue',
      '  base=$(basename "$d")',
      '  case "$base" in *.bak-migrated-*) continue;; esac',
      '  mt=$(stat -c "%Y" "$d" 2>/dev/null || echo 0)',
      '  echo "$base|$d|$mt"',
      'done',
      'echo "===STATUS==="',
      'st=$(systemctl is-active nginx 2>/dev/null || echo inactive)',
      'if [ "$st" != "active" ] && pgrep -x nginx >/dev/null 2>&1; then st="active"; fi',
      'echo "$st"',
      ...NGINX_ENV_PROBE_LINES,
      'echo "===TS_SERVE==="',
      'command -v tailscale >/dev/null 2>&1 && tailscale serve status 2>/dev/null || true',
    ].join('\n');

    const result = await sshPool.exec(req.params.id, cmd, 15000);
    const enabledMatch = result.stdout.match(/===ENABLED===\n([\s\S]*?)===AVAILABLE===/);
    const enabledSet = new Set(
      (enabledMatch?.[1] || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    );

    const wwwrootRaw = result.stdout.match(/===WWWROOT===\n([\s\S]*?)===STATUS===/)?.[1] || '';
    const statusMatch = result.stdout.match(/===STATUS===\n([^\n]+)/);
    const nginxStatus = statusMatch?.[1]?.trim() || 'unknown';
    const envRaw = result.stdout.match(/===ENV===\n([\s\S]*?)===TS_SERVE===/)?.[1] || '';
    const env = parseNginxEnvironment(envRaw);
    const tsServeRaw = result.stdout.match(/===TS_SERVE===\n([\s\S]*)$/)?.[1] || '';
    const funnelMap = parseTailscaleFunnelPortMap(tsServeRaw);

    const rawKeys = new Set<string>();
    const activeConfKeys = new Set<string>();
    const siteBlocks: Array<{
      source: NginxSiteSource;
      rawName: string;
      name: string;
      configPath: string;
      isDisabledFile: boolean;
      statLine: string;
      content: string;
    }> = [];

    const blockRegex = /===SITE_START:([^|]+)\|([^|]+)\|([^=]+)===\n([\s\S]*?)\n?===SITE_END===/g;
    let m: RegExpExecArray | null;
    while ((m = blockRegex.exec(result.stdout)) !== null) {
      const srcRaw = m[1].trim();
      if (srcRaw !== 'nginx' && srcRaw !== 'conf.d' && srcRaw !== 'aapanel') continue;
      const source: NginxSiteSource = srcRaw;
      const rawName = m[2].trim();
      const configPath = m[3].trim();
      rawKeys.add(`${source}:${rawName}`);
      const isDisabledFile = source !== 'nginx' && rawName.endsWith('.disabled');
      const name = isDisabledFile ? rawName.slice(0, -'.disabled'.length) : rawName;
      if (source !== 'nginx' && !rawName.endsWith('.bak') && !isDisabledFile) {
        activeConfKeys.add(`${source}:${name}`);
      }
      const body = m[4];
      const sepIdx = body.indexOf('---CONTENT---\n');
      const statLine = sepIdx >= 0 ? body.slice(0, sepIdx).trim() : '0|0';
      const content = sepIdx >= 0 ? body.slice(sepIdx + '---CONTENT---\n'.length) : '';
      siteBlocks.push({ source, rawName, name, configPath, isDisabledFile, statLine, content });
    }

    const referencedRoots = new Set<string>();
    const sites: NginxSiteSummary[] = siteBlocks
      .filter((b) => {
        if (b.rawName.endsWith('.bak')) return false;
        if (b.isDisabledFile && activeConfKeys.has(`${b.source}:${b.name}`)) return false;
        if (b.source !== 'nginx' && !/\bserver\s*\{/.test(b.content)) return false;
        return true;
      })
      .map((b) => {
        const [sizeStr, mtimeStr] = b.statLine.split('|');
        const meta = detectSiteMeta(b.content);
        if (meta.target.startsWith('/')) {
          referencedRoots.add(meta.target.replace(/\/+$/, '') || '/');
        }
        const mtimeSec = Number(mtimeStr) || 0;
        const stopped = b.source === 'aapanel' && isAaPanelStopRoot(meta.target);
        const enabled =
          b.source === 'nginx'
            ? enabledSet.has(b.name)
            : !b.isDisabledFile && !stopped;
        return {
          name: b.name,
          source: b.source,
          configPath: b.configPath,
          enabled,
          stopped,
          hasBackup: rawKeys.has(`${b.source}:${b.name}.bak`),
          serverNames: meta.serverNames,
          listenPorts: meta.listenPorts,
          mode: meta.mode,
          target: meta.target,
          publicUrl: stopped ? null : resolvePublicUrl(meta.listenPorts, meta.serverNames, funnelMap),
          sizeBytes: Number(sizeStr) || 0,
          modifiedAt: mtimeSec > 0 ? new Date(mtimeSec * 1000).toISOString() : '',
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.source.localeCompare(b.source));

    const wwwrootDirs: NginxWwwrootDir[] = wwwrootRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, fullPath, mt] = line.split('|');
        const mtimeSec = Number(mt) || 0;
        return {
          name: name || '',
          path: (fullPath || '').replace(/\/+$/, ''),
          modifiedAt: mtimeSec > 0 ? new Date(mtimeSec * 1000).toISOString() : '',
        };
      })
      .filter((d) => d.name && d.path && !referencedRoots.has(d.path))
      .sort((a, b) => a.name.localeCompare(b.name));

    res.json({ nginxStatus, sites, wwwrootDirs, env });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Gagal memuat site Nginx' });
  }
});

// Get single site config
router.get('/:id/nginx/sites/:name', async (req, res) => {
  try {
    const name = assertValidSiteName(req.params.name);
    const source = assertValidSiteSource(req.query.source);
    const paths = resolveSitePaths(name, source);
    const qActive = shellQuote(paths.activePath);
    const qDisabled = paths.disabledPath ? shellQuote(paths.disabledPath) : "''";
    const qEnabled = paths.enabledLink ? shellQuote(paths.enabledLink) : "''";
    const cmd =
      source === 'nginx'
        ? `if [ ! -f ${qActive} ]; then echo "NOT_FOUND"; exit 44; fi; echo "PATH:${paths.activePath}"; echo "ENABLED:$( [ -e ${qEnabled} ] && echo 1 || echo 0 )"; echo "---CONTENT---"; cat ${qActive}`
        : `if [ -f ${qActive} ]; then echo "PATH:${paths.activePath}"; echo "ENABLED:1"; echo "---CONTENT---"; cat ${qActive}; elif [ -f ${qDisabled} ]; then echo "PATH:${paths.disabledPath}"; echo "ENABLED:0"; echo "---CONTENT---"; cat ${qDisabled}; else echo "NOT_FOUND"; exit 44; fi`;
    const result = await sshPool.exec(req.params.id, cmd, 10000);
    if (result.code === 44) {
      res.status(404).json({ error: `Site ${name} tidak ditemukan` });
      return;
    }
    const idx = result.stdout.indexOf('---CONTENT---\n');
    const header = idx >= 0 ? result.stdout.slice(0, idx) : '';
    const content = idx >= 0 ? result.stdout.slice(idx + '---CONTENT---\n'.length) : result.stdout;
    const configPath = header.match(/^PATH:(.+)$/m)?.[1]?.trim() || paths.activePath;
    res.json({
      name,
      source,
      configPath,
      enabled: /ENABLED:1/.test(header),
      content,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membaca config Nginx' });
  }
});

// Create new site (auto-detects aaPanel vs system Nginx & PHP handler)
router.post('/:id/nginx/sites', async (req, res) => {
  try {
    const rawName = assertValidSiteName(String(req.body?.name || ''));
    const mode = req.body?.mode as 'proxy' | 'php' | 'static';
    if (!['proxy', 'php', 'static'].includes(mode)) {
      res.status(400).json({ error: 'Mode site harus proxy, php, atau static' });
      return;
    }
    const serverName = String(req.body?.serverName || '_').trim();
    if (/[\n\r;]/.test(serverName)) {
      res.status(400).json({ error: 'server_name mengandung karakter tidak valid' });
      return;
    }
    const listenPort = Number(req.body?.listenPort) || 80;
    const enabled = req.body?.enabled !== false;
    const rawSource = String(req.body?.source || 'auto').trim();
    const replaceStopped = Boolean(req.body?.replaceStopped);
    const requestedPhpHandler = req.body?.phpHandler ? String(req.body.phpHandler).trim() : '';

    const envRes = await sshPool.exec(req.params.id, NGINX_ENV_PROBE_LINES.join('\n'), 10000);
    const envRaw = envRes.stdout.match(/===ENV===\n([\s\S]*)$/)?.[1] || envRes.stdout;
    const env = parseNginxEnvironment(envRaw);

    const effectiveSource: NginxSiteSource =
      rawSource === 'auto' ? env.defaultSource : assertValidSiteSource(rawSource);

    const effectiveName =
      effectiveSource !== 'nginx' && !rawName.endsWith('.conf')
        ? assertValidSiteName(`${rawName}.conf`)
        : rawName;
    const logBase = effectiveName.replace(/\.conf$/i, '');

    const rawRootPath = req.body?.rootPath ? String(req.body.rootPath).trim() : '';
    const createRootDir = req.body?.createRootDir !== false;
    const resolvedRootPath =
      rawRootPath || (mode !== 'proxy' ? `${env.defaultWebRoot}/${logBase}` : '');
    const safeRootPath = resolvedRootPath ? assertSafeUnixPath(resolvedRootPath) : '';

    const chosenPhpInclude =
      requestedPhpHandler && /^enable-php-\d{2,3}\.conf$/.test(requestedPhpHandler)
        ? requestedPhpHandler
        : env.phpInclude;
    const chosenPhpSocket =
      requestedPhpHandler && requestedPhpHandler.startsWith('/') && requestedPhpHandler.endsWith('.sock')
        ? requestedPhpHandler
        : env.phpSocket;

    const content =
      typeof req.body?.content === 'string' && req.body.content.trim().length > 0
        ? req.body.content
        : buildNginxConfig({
            name: effectiveName,
            source: effectiveSource,
            mode,
            serverName,
            listenPort,
            rootPath: safeRootPath || undefined,
            proxyPass: req.body?.proxyPass ? String(req.body.proxyPass) : undefined,
            phpInclude: chosenPhpInclude,
            phpSocket: chosenPhpSocket,
          });

    const paths = resolveSitePaths(effectiveName, effectiveSource);
    const targetPath =
      effectiveSource !== 'nginx' && !enabled && paths.disabledPath
        ? paths.disabledPath
        : paths.activePath;
    const qTarget = shellQuote(targetPath);
    const qBak = shellQuote(`${paths.activePath}.bak`);
    const qEnabled = paths.enabledLink ? shellQuote(paths.enabledLink) : "''";

    const existsCheck = await sshPool.exec(
      req.params.id,
      `if [ -e ${qTarget} ]; then if grep -Eq '^[[:space:]]*root[[:space:]]+/www/server/stop([;/[:space:]]|$)' ${qTarget} 2>/dev/null; then echo STOPPED; else echo EXISTS; fi; else echo OK; fi`,
      8000
    );
    const existsState = existsCheck.stdout.trim();
    const backedUpStopped = existsState === 'STOPPED' && replaceStopped;
    if (existsState === 'EXISTS' || (existsState === 'STOPPED' && !replaceStopped)) {
      res.status(409).json({
        error:
          existsState === 'STOPPED'
            ? `Site "${effectiveName}" sudah ada dalam status Stopped (aaPanel). Gunakan "Aktifkan / Atur Ulang" untuk menggantinya dengan aman.`
            : `Site "${effectiveName}" sudah ada di ${paths.dir}`,
      });
      return;
    }

    if (safeRootPath && createRootDir) {
      const qRoot = shellQuote(safeRootPath);
      const mkdirRes = await sshPool.exec(
        req.params.id,
        `if [ ! -d ${qRoot} ]; then mkdir -p ${qRoot} && (id -u www >/dev/null 2>&1 && chown www:www ${qRoot} 2>/dev/null || chown www-data:www-data ${qRoot} 2>/dev/null || true); fi`,
        10000
      );
      if (mkdirRes.code !== 0) {
        res.status(400).json({
          error: `Gagal membuat folder root "${safeRootPath}": ${(mkdirRes.stderr || mkdirRes.stdout).trim()}`,
        });
        return;
      }
    }

    if (effectiveSource === 'aapanel') {
      await sshPool.exec(req.params.id, 'mkdir -p /www/wwwlogs 2>/dev/null || true', 6000);
    }
    if (backedUpStopped) {
      await sshPool.exec(req.params.id, `cp -f ${qTarget} ${qBak}`, 8000);
    }

    await writeFileViaSsh(req.params.id, targetPath, content);
    if (effectiveSource === 'nginx' && enabled && paths.enabledLink) {
      await sshPool.exec(req.params.id, `ln -sf ${qTarget} ${qEnabled}`, 8000);
    }

    const testRes = await sshPool.exec(req.params.id, `${NGINX_BIN_SETUP}; "$NGINX_BIN" -t 2>&1`, 10000);
    if (testRes.code !== 0) {
      if (backedUpStopped) {
        await sshPool.exec(req.params.id, `cp -f ${qBak} ${qTarget}`, 8000);
      } else {
        const rmCmd =
          effectiveSource === 'nginx' ? `rm -f ${qEnabled} ${qTarget}` : `rm -f ${qTarget}`;
        await sshPool.exec(req.params.id, rmCmd, 8000);
      }
      res.status(400).json({
        error: `Validasi nginx -t gagal (rollback otomatis):\n${testRes.stdout}${testRes.stderr}`,
      });
      return;
    }

    await sshPool.exec(req.params.id, `${NGINX_BIN_SETUP}; ${NGINX_RELOAD_CMD}`, 10000);
    res.status(201).json({
      ok: true,
      name: effectiveName,
      source: effectiveSource,
      configPath: targetPath,
      enabled,
      testOutput: testRes.stdout.trim(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuat site Nginx' });
  }
});

// Update site config (with automatic .bak + nginx -t validation + rollback)
router.put('/:id/nginx/sites/:name', async (req, res) => {
  try {
    const name = assertValidSiteName(req.params.name);
    const source = assertValidSiteSource(req.query.source ?? req.body?.source);
    const content = req.body?.content;
    if (typeof content !== 'string' || !content.trim()) {
      res.status(400).json({ error: 'Isi config Nginx tidak boleh kosong' });
      return;
    }

    const paths = resolveSitePaths(name, source);
    const qActive = shellQuote(paths.activePath);
    const qDisabled = paths.disabledPath ? shellQuote(paths.disabledPath) : "''";
    const qBak = shellQuote(`${paths.activePath}.bak`);

    const bakRes = await sshPool.exec(
      req.params.id,
      source === 'nginx'
        ? `if [ ! -f ${qActive} ]; then exit 44; fi; cp -f ${qActive} ${qBak}; echo "TARGET:${paths.activePath}"`
        : `if [ -f ${qActive} ]; then cp -f ${qActive} ${qBak}; echo "TARGET:${paths.activePath}"; elif [ -f ${qDisabled} ]; then cp -f ${qDisabled} ${qBak}; echo "TARGET:${paths.disabledPath}"; else exit 44; fi`,
      10000
    );
    if (bakRes.code === 44) {
      res.status(404).json({ error: `Site ${name} tidak ditemukan` });
      return;
    }
    const targetPath = bakRes.stdout.match(/^TARGET:(.+)$/m)?.[1]?.trim() || paths.activePath;
    const qTarget = shellQuote(targetPath);

    await writeFileViaSsh(req.params.id, targetPath, content);
    const testRes = await sshPool.exec(req.params.id, `${NGINX_BIN_SETUP}; "$NGINX_BIN" -t 2>&1`, 10000);
    if (testRes.code !== 0) {
      await sshPool.exec(req.params.id, `cp -f ${qBak} ${qTarget}`, 8000);
      res.status(400).json({
        error: `Validasi nginx -t gagal (config dikembalikan ke backup .bak):\n${testRes.stdout}${testRes.stderr}`,
      });
      return;
    }

    await sshPool.exec(req.params.id, `${NGINX_BIN_SETUP}; ${NGINX_RELOAD_CMD}`, 10000);
    res.json({ ok: true, name, source, configPath: targetPath, testOutput: testRes.stdout.trim() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan config Nginx' });
  }
});

// Toggle site enable/disable
router.post('/:id/nginx/sites/:name/toggle', async (req, res) => {
  try {
    const name = assertValidSiteName(req.params.name);
    const source = assertValidSiteSource(req.query.source ?? req.body?.source);
    const enable = Boolean(req.body?.enable);
    const paths = resolveSitePaths(name, source);
    const qActive = shellQuote(paths.activePath);

    let cmd: string;
    let revert: string;
    if (source === 'nginx' && paths.enabledLink) {
      const qEnabled = shellQuote(paths.enabledLink);
      cmd = enable
        ? `if [ ! -f ${qActive} ]; then exit 44; fi; ln -sf ${qActive} ${qEnabled}`
        : `rm -f ${qEnabled}`;
      revert = enable ? `rm -f ${qEnabled}` : `ln -sf ${qActive} ${qEnabled}`;
    } else {
      const qDisabled = shellQuote(paths.disabledPath || `${paths.activePath}.disabled`);
      if (enable && source === 'aapanel') {
        const stopCheck = await sshPool.exec(
          req.params.id,
          `if [ -f ${qActive} ] && grep -Eq '^[[:space:]]*root[[:space:]]+/www/server/stop([;/[:space:]]|$)' ${qActive} 2>/dev/null; then echo STOPPED; fi`,
          8000
        );
        if (stopCheck.stdout.trim() === 'STOPPED') {
          res.status(400).json({
            error:
              'Site ini berstatus Stopped dari aaPanel (root /www/server/stop). Klik "Aktifkan / Atur Ulang" atau "Edit Config" untuk mengarahkannya ke folder web/PHP/proxy.',
          });
          return;
        }
      }
      cmd = enable
        ? `if [ -f ${qActive} ]; then exit 0; elif [ -f ${qDisabled} ]; then mv -f ${qDisabled} ${qActive}; else exit 44; fi`
        : `if [ -f ${qDisabled} ]; then exit 0; elif [ -f ${qActive} ]; then mv -f ${qActive} ${qDisabled}; else exit 44; fi`;
      revert = enable
        ? `if [ -f ${qActive} ]; then mv -f ${qActive} ${qDisabled}; fi`
        : `if [ -f ${qDisabled} ]; then mv -f ${qDisabled} ${qActive}; fi`;
    }

    const linkRes = await sshPool.exec(req.params.id, cmd, 8000);
    if (linkRes.code === 44) {
      res.status(404).json({ error: `Site ${name} tidak ditemukan` });
      return;
    }

    const testRes = await sshPool.exec(req.params.id, `${NGINX_BIN_SETUP}; "$NGINX_BIN" -t 2>&1`, 10000);
    if (testRes.code !== 0) {
      await sshPool.exec(req.params.id, revert, 8000);
      res.status(400).json({ error: `Validasi nginx -t gagal:\n${testRes.stdout}${testRes.stderr}` });
      return;
    }

    await sshPool.exec(req.params.id, `${NGINX_BIN_SETUP}; ${NGINX_RELOAD_CMD}`, 10000);
    res.json({ ok: true, name, source, enabled: enable });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengubah status site' });
  }
});

// Delete site
router.delete('/:id/nginx/sites/:name', async (req, res) => {
  try {
    const name = assertValidSiteName(req.params.name);
    const source = assertValidSiteSource(req.query.source);
    const paths = resolveSitePaths(name, source);
    const rmTargets = [shellQuote(paths.activePath)];
    if (paths.enabledLink) rmTargets.push(shellQuote(paths.enabledLink));
    if (paths.disabledPath) rmTargets.push(shellQuote(paths.disabledPath));
    await sshPool.exec(
      req.params.id,
      `rm -f ${rmTargets.join(' ')}; ${NGINX_BIN_SETUP}; "$NGINX_BIN" -t 2>&1 && ${NGINX_RELOAD_CMD}`,
      12000
    );
    res.json({ ok: true, name, source });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menghapus site Nginx' });
  }
});

// Test or reload Nginx
router.post('/:id/nginx/test', async (req, res) => {
  try {
    const result = await sshPool.exec(req.params.id, `${NGINX_BIN_SETUP}; "$NGINX_BIN" -t 2>&1`, 10000);
    res.json({ ok: result.code === 0, output: `${result.stdout}${result.stderr}`.trim() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menjalankan nginx -t' });
  }
});

router.post('/:id/nginx/reload', async (req, res) => {
  try {
    const testRes = await sshPool.exec(req.params.id, `${NGINX_BIN_SETUP}; "$NGINX_BIN" -t 2>&1`, 10000);
    if (testRes.code !== 0) {
      res.status(400).json({ error: `nginx -t gagal:\n${testRes.stdout}${testRes.stderr}` });
      return;
    }
    await sshPool.exec(req.params.id, `${NGINX_BIN_SETUP}; ${NGINX_RELOAD_CMD}`, 10000);
    res.json({ ok: true, output: `${testRes.stdout}\nNginx reloaded successfully.`.trim() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal reload Nginx' });
  }
});

// Nginx logs (global or per-site)
router.get('/:id/nginx/logs', async (req, res) => {
  try {
    const type = req.query.type === 'access' ? 'access' : 'error';
    const rawLines = Number(req.query.lines || 100);
    const lines = Number.isFinite(rawLines) ? Math.max(10, Math.min(500, Math.floor(rawLines))) : 100;
    const siteParam = req.query.site ? assertValidSiteName(String(req.query.site)) : null;
    const source = assertValidSiteSource(req.query.source);

    const candidates: string[] = [];
    if (siteParam) {
      const siteBase = siteParam.replace(/\.conf$/i, '');
      const paths = resolveSitePaths(siteParam, source);
      const qActive = shellQuote(paths.activePath);
      const qDisabled = paths.disabledPath ? shellQuote(paths.disabledPath) : "''";
      const cfgRes = await sshPool.exec(
        req.params.id,
        `if [ -f ${qActive} ]; then cat ${qActive}; elif [ -f ${qDisabled} ]; then cat ${qDisabled}; fi`,
        8000
      );
      const directive = type === 'access' ? 'access_log' : 'error_log';
      const logMatch = cfgRes.stdout.match(new RegExp(`^\\s*${directive}\\s+([^;\\s]+)`, 'm'));
      if (logMatch?.[1] && logMatch[1].startsWith('/') && logMatch[1] !== '/dev/null') {
        candidates.push(logMatch[1]);
      }
      if (source === 'aapanel') {
        candidates.push(
          type === 'access'
            ? `/www/wwwlogs/${siteBase}.log`
            : `/www/wwwlogs/${siteBase}.error.log`
        );
      }
      candidates.push(`/var/log/nginx/${siteBase}_${type}.log`);
      candidates.push(`/var/log/nginx/${siteParam}_${type}.log`);
    }
    candidates.push(`/var/log/nginx/${type}.log`);
    candidates.push(`/www/wwwlogs/nginx_${type}.log`);

    const uniqueCandidates = Array.from(new Set(candidates));
    const checkLoop = uniqueCandidates
      .map((p) => {
        const q = shellQuote(p);
        return `if [ -f ${q} ]; then echo "FILE:${p}"; tail -n ${lines} ${q} 2>&1; exit 0; fi`;
      })
      .join('; ');
    const cmd = `${checkLoop}; echo "FILE:none"; echo "Log file tidak ditemukan."`;
    const result = await sshPool.exec(req.params.id, cmd, 12000);
    const firstNewline = result.stdout.indexOf('\n');
    const fileLine = firstNewline >= 0 ? result.stdout.slice(0, firstNewline).trim() : '';
    const logs = firstNewline >= 0 ? result.stdout.slice(firstNewline + 1) : result.stdout;
    res.json({
      file: fileLine.replace(/^FILE:/, ''),
      logs,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membaca log Nginx' });
  }
});

export default router;
