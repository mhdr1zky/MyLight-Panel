import { Router } from 'express';
import { sshPool } from '../ssh/sshPool';
import {
  assertSafeUnixPath,
  assertValidSiteName,
  shellQuote,
} from '../utils/sanitize';

const router = Router();

const VHOST_DIR = '/www/server/panel/vhost/nginx';
const WWWROOT_DIR = '/www/wwwroot';
const WWWLOGS_DIR = '/www/wwwlogs';
const AAPANEL_NGINX_BIN =
  'NGINX_BIN=$([ -x /www/server/nginx/sbin/nginx ] && echo /www/server/nginx/sbin/nginx || command -v nginx 2>/dev/null || echo nginx)';
const AAPANEL_RELOAD_CMD =
  'if [ -x /etc/init.d/nginx ]; then /etc/init.d/nginx reload 2>&1; elif systemctl is-active --quiet nginx 2>/dev/null; then systemctl reload nginx 2>&1; else "$NGINX_BIN" -s reload 2>&1; fi';

function isAaPanelStopRoot(target: string): boolean {
  return /^\/www\/server\/stop(?:\/|$)/.test(target.trim());
}

function normalizeConfName(raw: string): string {
  const cleaned = assertValidSiteName(raw);
  return cleaned.endsWith('.conf') ? cleaned : assertValidSiteName(`${cleaned}.conf`);
}

function detectSiteMeta(content: string): {
  serverNames: string[];
  listenPorts: string[];
  mode: 'proxy' | 'php' | 'static' | 'unknown';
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

function buildAaPanelConfig(opts: {
  name: string;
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
  const logBase = opts.name.replace(/\.conf$/i, '');
  const accessLog = `${WWWLOGS_DIR}/${logBase}.log`;
  const errorLog = `${WWWLOGS_DIR}/${logBase}.error.log`;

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

  const root = assertSafeUnixPath(opts.rootPath || `${WWWROOT_DIR}/${logBase}`);
  if (opts.mode === 'php') {
    const safePhpInclude =
      opts.phpInclude && /^enable-php-\d{2,3}\.conf$/.test(opts.phpInclude)
        ? opts.phpInclude
        : null;
    const safePhpSocket =
      opts.phpSocket && /^\/[a-zA-Z0-9._/-]+\.sock$/.test(opts.phpSocket)
        ? opts.phpSocket
        : null;

    const phpBlock = safePhpInclude
      ? `    include ${safePhpInclude};`
      : `    location ~ \\.php$ {
        fastcgi_pass unix:${safePhpSocket || '/tmp/php-cgi-82.sock'};
        fastcgi_index index.php;
        include fastcgi.conf;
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

// 1) Status & list all aaPanel Nginx vhosts + unregistered /www/wwwroot folders
router.get('/:id/plugins/aapanel-legacy/status', async (req, res) => {
  try {
    const cmd = [
      'echo "===ENV==="',
      'echo "hasAaPanelNginx=$( [ -x /www/server/nginx/sbin/nginx ] && echo 1 || echo 0 )"',
      'echo "hasVhostDir=$( [ -d /www/server/panel/vhost/nginx ] && echo 1 || echo 0 )"',
      'echo "hasWwwroot=$( [ -d /www/wwwroot ] && echo 1 || echo 0 )"',
      'st=$(systemctl is-active nginx 2>/dev/null || echo inactive)',
      'if [ "$st" != "active" ] && pgrep -x nginx >/dev/null 2>&1; then st="active"; fi',
      'echo "nginxStatus=$st"',
      'echo "phpIncludes=$(ls -1 /www/server/nginx/conf/enable-php-*.conf 2>/dev/null | xargs -r -n1 basename | grep -v "^enable-php-00\\.conf$" | sort -V | paste -sd, - || true)"',
      'echo "phpSockets=$(ls -1 /tmp/php-cgi-*.sock /run/php/php*-fpm.sock 2>/dev/null | sort -V | paste -sd, - || true)"',
      'echo "===VHOSTS==="',
      `for f in ${VHOST_DIR}/*.conf ${VHOST_DIR}/*.conf.disabled ${VHOST_DIR}/*.bak; do`,
      '  [ -f "$f" ] || continue',
      '  base=$(basename "$f")',
      '  echo "===SITE_START:$base|$f==="',
      '  stat -c "%s|%Y" "$f" 2>/dev/null || echo "0|0"',
      '  echo "---CONTENT---"',
      '  cat "$f"',
      '  echo ""',
      '  echo "===SITE_END==="',
      'done',
      'echo "===WWWROOT==="',
      `for d in ${WWWROOT_DIR}/*; do`,
      '  [ -d "$d" ] || continue',
      '  base=$(basename "$d")',
      '  case "$base" in *.bak-migrated-*) continue;; esac',
      '  mt=$(stat -c "%Y" "$d" 2>/dev/null || echo 0)',
      '  echo "$base|$d|$mt"',
      'done',
    ].join('\n');

    const result = await sshPool.exec(req.params.id, cmd, 15000);
    const envBlock = result.stdout.match(/===ENV===\n([\s\S]*?)===VHOSTS===/)?.[1] || '';
    const vhostsBlock = result.stdout.match(/===VHOSTS===\n([\s\S]*?)===WWWROOT===/)?.[1] || '';
    const wwwrootBlock = result.stdout.match(/===WWWROOT===\n([\s\S]*)$/)?.[1] || '';

    const kv: Record<string, string> = {};
    for (const line of envBlock.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }

    const phpIncludes = (kv.phpIncludes || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^enable-php-\d{2,3}\.conf$/.test(s));
    const phpSockets = (kv.phpSockets || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.startsWith('/') && s.endsWith('.sock'));

    const rawNames = new Set<string>();
    const activeNames = new Set<string>();
    const blocks: Array<{
      rawName: string;
      name: string;
      configPath: string;
      isDisabledFile: boolean;
      statLine: string;
      content: string;
    }> = [];

    const blockRegex = /===SITE_START:([^|]+)\|([^=]+)===\n([\s\S]*?)\n?===SITE_END===/g;
    let m: RegExpExecArray | null;
    while ((m = blockRegex.exec(vhostsBlock)) !== null) {
      const rawName = m[1].trim();
      const configPath = m[2].trim();
      rawNames.add(rawName);
      const isDisabledFile = rawName.endsWith('.disabled');
      const name = isDisabledFile ? rawName.slice(0, -'.disabled'.length) : rawName;
      if (!rawName.endsWith('.bak') && !isDisabledFile) {
        activeNames.add(name);
      }
      const body = m[3];
      const sepIdx = body.indexOf('---CONTENT---\n');
      const statLine = sepIdx >= 0 ? body.slice(0, sepIdx).trim() : '0|0';
      const content = sepIdx >= 0 ? body.slice(sepIdx + '---CONTENT---\n'.length) : '';
      blocks.push({ rawName, name, configPath, isDisabledFile, statLine, content });
    }

    const referencedRoots = new Set<string>();
    const sites = blocks
      .filter((b) => {
        if (b.rawName.endsWith('.bak')) return false;
        if (b.isDisabledFile && activeNames.has(b.name)) return false;
        if (!/\bserver\s*\{/.test(b.content)) return false;
        return true;
      })
      .map((b) => {
        const [sizeStr, mtimeStr] = b.statLine.split('|');
        const meta = detectSiteMeta(b.content);
        if (meta.target.startsWith('/')) {
          referencedRoots.add(meta.target.replace(/\/+$/, '') || '/');
        }
        const mtimeSec = Number(mtimeStr) || 0;
        const stopped = isAaPanelStopRoot(meta.target);
        return {
          name: b.name,
          configPath: b.configPath,
          enabled: !b.isDisabledFile && !stopped,
          stopped,
          hasBackup: rawNames.has(`${b.name}.bak`),
          serverNames: meta.serverNames,
          listenPorts: meta.listenPorts,
          mode: meta.mode,
          target: meta.target,
          sizeBytes: Number(sizeStr) || 0,
          modifiedAt: mtimeSec > 0 ? new Date(mtimeSec * 1000).toISOString() : '',
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    const wwwrootDirs = wwwrootBlock
      .split(/\r?\n/)
      .map((l) => l.trim())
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

    res.json({
      hasAaPanelNginx: kv.hasAaPanelNginx === '1',
      hasVhostDir: kv.hasVhostDir === '1',
      hasWwwroot: kv.hasWwwroot === '1',
      nginxStatus: kv.nginxStatus || 'unknown',
      vhostDir: VHOST_DIR,
      wwwrootDir: WWWROOT_DIR,
      phpIncludes,
      phpSockets,
      sites,
      wwwrootDirs,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca status aaPanel Legacy',
    });
  }
});

// 2) Service control for aaPanel Nginx
router.post('/:id/plugins/aapanel-legacy/nginx/service', async (req, res) => {
  try {
    const action = String(req.body?.action || '').trim();
    if (!['start', 'stop', 'restart', 'reload', 'test'].includes(action)) {
      res.status(400).json({ error: 'Aksi harus start, stop, restart, reload, atau test.' });
      return;
    }

    if (action === 'test') {
      const testRes = await sshPool.exec(
        req.params.id,
        `${AAPANEL_NGINX_BIN}; "$NGINX_BIN" -t 2>&1`,
        10000
      );
      res.json({
        ok: testRes.code === 0,
        status: 'unknown',
        output: `${testRes.stdout}${testRes.stderr}`.trim(),
      });
      return;
    }

    if (action !== 'stop') {
      const testRes = await sshPool.exec(
        req.params.id,
        `${AAPANEL_NGINX_BIN}; "$NGINX_BIN" -t 2>&1`,
        10000
      );
      if (testRes.code !== 0) {
        res.status(400).json({
          error: `Validasi nginx -t gagal:\n${testRes.stdout}${testRes.stderr}`,
        });
        return;
      }
    }

    const opCmd =
      action === 'start'
        ? 'if [ -x /etc/init.d/nginx ]; then /etc/init.d/nginx start 2>&1; elif systemctl cat nginx >/dev/null 2>&1; then systemctl start nginx 2>&1; else "$NGINX_BIN" 2>&1; fi'
        : action === 'stop'
          ? 'if [ -x /etc/init.d/nginx ]; then /etc/init.d/nginx stop 2>&1; elif systemctl cat nginx >/dev/null 2>&1; then systemctl stop nginx 2>&1; else "$NGINX_BIN" -s stop 2>&1; fi'
          : action === 'restart'
            ? 'if [ -x /etc/init.d/nginx ]; then /etc/init.d/nginx restart 2>&1; elif systemctl cat nginx >/dev/null 2>&1; then systemctl restart nginx 2>&1; else "$NGINX_BIN" -s reload 2>&1; fi'
            : AAPANEL_RELOAD_CMD;

    const cmd = [
      AAPANEL_NGINX_BIN,
      `OUT=$(${opCmd})`,
      'RC=$?',
      'sleep 0.4',
      'st=$(systemctl is-active nginx 2>/dev/null || echo inactive)',
      'if [ "$st" != "active" ] && pgrep -x nginx >/dev/null 2>&1; then st="active"; fi',
      'echo "STATUS:$st"',
      'echo "RC:$RC"',
      'echo "$OUT"',
    ].join('\n');

    const result = await sshPool.exec(req.params.id, cmd, 15000);
    const status = result.stdout.match(/^STATUS:([^\n]+)/m)?.[1]?.trim() || 'unknown';
    const output = result.stdout
      .replace(/^STATUS:[^\n]*\n?/m, '')
      .replace(/^RC:\d+\n?/m, '')
      .trim();
    res.json({ ok: true, status, output: output || `Aksi ${action} selesai.` });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menjalankan aksi Nginx aaPanel',
    });
  }
});

// 3) Read single aaPanel vhost config
router.get('/:id/plugins/aapanel-legacy/sites/:name', async (req, res) => {
  try {
    const name = normalizeConfName(req.params.name);
    const activePath = `${VHOST_DIR}/${name}`;
    const disabledPath = `${activePath}.disabled`;
    const qActive = shellQuote(activePath);
    const qDisabled = shellQuote(disabledPath);
    const cmd = `if [ -f ${qActive} ]; then echo "PATH:${activePath}"; echo "ENABLED:1"; echo "---CONTENT---"; cat ${qActive}; elif [ -f ${qDisabled} ]; then echo "PATH:${disabledPath}"; echo "ENABLED:0"; echo "---CONTENT---"; cat ${qDisabled}; else echo "NOT_FOUND"; exit 44; fi`;
    const result = await sshPool.exec(req.params.id, cmd, 10000);
    if (result.code === 44) {
      res.status(404).json({ error: `Vhost ${name} tidak ditemukan.` });
      return;
    }
    const idx = result.stdout.indexOf('---CONTENT---\n');
    const header = idx >= 0 ? result.stdout.slice(0, idx) : '';
    const content = idx >= 0 ? result.stdout.slice(idx + '---CONTENT---\n'.length) : result.stdout;
    const configPath = header.match(/^PATH:(.+)$/m)?.[1]?.trim() || activePath;
    res.json({ name, configPath, enabled: /ENABLED:1/.test(header), content });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal membaca vhost aaPanel',
    });
  }
});

// 4) Create or restore Stopped aaPanel vhost
router.post('/:id/plugins/aapanel-legacy/sites', async (req, res) => {
  try {
    const name = normalizeConfName(String(req.body?.name || ''));
    const mode = req.body?.mode as 'proxy' | 'php' | 'static';
    if (!['proxy', 'php', 'static'].includes(mode)) {
      res.status(400).json({ error: 'Mode site harus proxy, php, atau static.' });
      return;
    }
    const serverName = String(req.body?.serverName || '_').trim();
    if (/[\n\r;]/.test(serverName)) {
      res.status(400).json({ error: 'server_name mengandung karakter tidak valid.' });
      return;
    }
    const listenPort = Number(req.body?.listenPort) || 80;
    const replaceStopped = Boolean(req.body?.replaceStopped);
    const createRootDir = req.body?.createRootDir !== false;
    const logBase = name.replace(/\.conf$/i, '');
    const rawRoot = req.body?.rootPath ? String(req.body.rootPath).trim() : '';
    const safeRoot =
      rawRoot || mode !== 'proxy' ? assertSafeUnixPath(rawRoot || `${WWWROOT_DIR}/${logBase}`) : '';
    const phpHandler = String(req.body?.phpHandler || '').trim();
    const phpInclude = /^enable-php-\d{2,3}\.conf$/.test(phpHandler) ? phpHandler : null;
    const phpSocket = phpHandler.startsWith('/') && phpHandler.endsWith('.sock') ? phpHandler : null;

    const content = buildAaPanelConfig({
      name,
      mode,
      serverName,
      listenPort,
      rootPath: safeRoot || undefined,
      proxyPass: req.body?.proxyPass ? String(req.body.proxyPass) : undefined,
      phpInclude,
      phpSocket,
    });

    const targetPath = `${VHOST_DIR}/${name}`;
    const bakPath = `${targetPath}.bak`;
    const qTarget = shellQuote(targetPath);
    const qBak = shellQuote(bakPath);

    await sshPool.exec(
      req.params.id,
      `mkdir -p ${shellQuote(VHOST_DIR)} ${shellQuote(WWWLOGS_DIR)} 2>/dev/null || true`,
      8000
    );

    const existsCheck = await sshPool.exec(
      req.params.id,
      `if [ -e ${qTarget} ]; then if grep -Eq '^[[:space:]]*root[[:space:]]+/www/server/stop([;/[:space:]]|$)' ${qTarget} 2>/dev/null; then echo STOPPED; else echo EXISTS; fi; else echo OK; fi`,
      8000
    );
    const state = existsCheck.stdout.trim();
    const backedUpStopped = state === 'STOPPED' && replaceStopped;
    if (state === 'EXISTS' || (state === 'STOPPED' && !replaceStopped)) {
      res.status(409).json({
        error:
          state === 'STOPPED'
            ? `Site "${name}" berstatus Stopped (/www/server/stop). Klik tombol Aktifkan untuk mengatur ulang.`
            : `Site "${name}" sudah ada di ${VHOST_DIR}.`,
      });
      return;
    }

    if (safeRoot && createRootDir) {
      const qRoot = shellQuote(safeRoot);
      await sshPool.exec(
        req.params.id,
        `if [ ! -d ${qRoot} ]; then mkdir -p ${qRoot} && (id -u www >/dev/null 2>&1 && chown www:www ${qRoot} 2>/dev/null || chown www-data:www-data ${qRoot} 2>/dev/null || true); fi`,
        10000
      );
    }

    if (backedUpStopped) {
      await sshPool.exec(req.params.id, `cp -f ${qTarget} ${qBak}`, 8000);
    }
    await writeFileViaSsh(req.params.id, targetPath, content);

    const testRes = await sshPool.exec(
      req.params.id,
      `${AAPANEL_NGINX_BIN}; "$NGINX_BIN" -t 2>&1`,
      10000
    );
    if (testRes.code !== 0) {
      await sshPool.exec(
        req.params.id,
        backedUpStopped ? `cp -f ${qBak} ${qTarget}` : `rm -f ${qTarget}`,
        8000
      );
      res.status(400).json({
        error: `Validasi nginx -t gagal (rollback otomatis):\n${testRes.stdout}${testRes.stderr}`,
      });
      return;
    }

    await sshPool.exec(req.params.id, `${AAPANEL_NGINX_BIN}; ${AAPANEL_RELOAD_CMD}`, 10000);
    res.status(201).json({ ok: true, name, configPath: targetPath });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal membuat vhost aaPanel',
    });
  }
});

// 5) Update aaPanel vhost config
router.put('/:id/plugins/aapanel-legacy/sites/:name', async (req, res) => {
  try {
    const name = normalizeConfName(req.params.name);
    const content = req.body?.content;
    if (typeof content !== 'string' || !content.trim()) {
      res.status(400).json({ error: 'Isi config tidak boleh kosong.' });
      return;
    }
    const activePath = `${VHOST_DIR}/${name}`;
    const disabledPath = `${activePath}.disabled`;
    const qActive = shellQuote(activePath);
    const qDisabled = shellQuote(disabledPath);
    const qBak = shellQuote(`${activePath}.bak`);

    const bakRes = await sshPool.exec(
      req.params.id,
      `if [ -f ${qActive} ]; then cp -f ${qActive} ${qBak}; echo "TARGET:${activePath}"; elif [ -f ${qDisabled} ]; then cp -f ${qDisabled} ${qBak}; echo "TARGET:${disabledPath}"; else exit 44; fi`,
      10000
    );
    if (bakRes.code === 44) {
      res.status(404).json({ error: `Vhost ${name} tidak ditemukan.` });
      return;
    }
    const targetPath = bakRes.stdout.match(/^TARGET:(.+)$/m)?.[1]?.trim() || activePath;
    const qTarget = shellQuote(targetPath);

    await writeFileViaSsh(req.params.id, targetPath, content);
    const testRes = await sshPool.exec(
      req.params.id,
      `${AAPANEL_NGINX_BIN}; "$NGINX_BIN" -t 2>&1`,
      10000
    );
    if (testRes.code !== 0) {
      await sshPool.exec(req.params.id, `cp -f ${qBak} ${qTarget}`, 8000);
      res.status(400).json({
        error: `Validasi nginx -t gagal (dikembalikan ke .bak):\n${testRes.stdout}${testRes.stderr}`,
      });
      return;
    }
    await sshPool.exec(req.params.id, `${AAPANEL_NGINX_BIN}; ${AAPANEL_RELOAD_CMD}`, 10000);
    res.json({ ok: true, name, configPath: targetPath });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menyimpan vhost aaPanel',
    });
  }
});

// 6) Toggle enable/disable aaPanel vhost
router.post('/:id/plugins/aapanel-legacy/sites/:name/toggle', async (req, res) => {
  try {
    const name = normalizeConfName(req.params.name);
    const enable = Boolean(req.body?.enable);
    const activePath = `${VHOST_DIR}/${name}`;
    const disabledPath = `${activePath}.disabled`;
    const qActive = shellQuote(activePath);
    const qDisabled = shellQuote(disabledPath);

    if (enable) {
      const stopCheck = await sshPool.exec(
        req.params.id,
        `if [ -f ${qActive} ] && grep -Eq '^[[:space:]]*root[[:space:]]+/www/server/stop([;/[:space:]]|$)' ${qActive} 2>/dev/null; then echo STOPPED; fi`,
        8000
      );
      if (stopCheck.stdout.trim() === 'STOPPED') {
        res.status(400).json({
          error:
            'Site ini berstatus Stopped (/www/server/stop). Klik tombol Aktifkan untuk mengatur ulang root & handler PHP.',
        });
        return;
      }
    }

    const cmd = enable
      ? `if [ -f ${qActive} ]; then exit 0; elif [ -f ${qDisabled} ]; then mv -f ${qDisabled} ${qActive}; else exit 44; fi`
      : `if [ -f ${qDisabled} ]; then exit 0; elif [ -f ${qActive} ]; then mv -f ${qActive} ${qDisabled}; else exit 44; fi`;
    const revert = enable
      ? `if [ -f ${qActive} ]; then mv -f ${qActive} ${qDisabled}; fi`
      : `if [ -f ${qDisabled} ]; then mv -f ${qDisabled} ${qActive}; fi`;

    const linkRes = await sshPool.exec(req.params.id, cmd, 8000);
    if (linkRes.code === 44) {
      res.status(404).json({ error: `Vhost ${name} tidak ditemukan.` });
      return;
    }
    const testRes = await sshPool.exec(
      req.params.id,
      `${AAPANEL_NGINX_BIN}; "$NGINX_BIN" -t 2>&1`,
      10000
    );
    if (testRes.code !== 0) {
      await sshPool.exec(req.params.id, revert, 8000);
      res.status(400).json({ error: `Validasi nginx -t gagal:\n${testRes.stdout}${testRes.stderr}` });
      return;
    }
    await sshPool.exec(req.params.id, `${AAPANEL_NGINX_BIN}; ${AAPANEL_RELOAD_CMD}`, 10000);
    res.json({ ok: true, name, enabled: enable });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal mengubah status vhost aaPanel',
    });
  }
});

// 7) Delete aaPanel vhost
router.delete('/:id/plugins/aapanel-legacy/sites/:name', async (req, res) => {
  try {
    const name = normalizeConfName(req.params.name);
    const activePath = `${VHOST_DIR}/${name}`;
    const disabledPath = `${activePath}.disabled`;
    await sshPool.exec(
      req.params.id,
      `rm -f ${shellQuote(activePath)} ${shellQuote(disabledPath)}; ${AAPANEL_NGINX_BIN}; "$NGINX_BIN" -t 2>&1 && ${AAPANEL_RELOAD_CMD}`,
      12000
    );
    res.json({ ok: true, name });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus vhost aaPanel',
    });
  }
});

// 8) Logs viewer for aaPanel vhost
router.get('/:id/plugins/aapanel-legacy/logs', async (req, res) => {
  try {
    const type = req.query.type === 'access' ? 'access' : 'error';
    const rawLines = Number(req.query.lines || 120);
    const lines = Number.isFinite(rawLines) ? Math.max(10, Math.min(500, Math.floor(rawLines))) : 120;
    const siteParam = req.query.site ? normalizeConfName(String(req.query.site)) : null;

    const candidates: string[] = [];
    if (siteParam) {
      const siteBase = siteParam.replace(/\.conf$/i, '');
      candidates.push(
        type === 'access' ? `${WWWLOGS_DIR}/${siteBase}.log` : `${WWWLOGS_DIR}/${siteBase}.error.log`
      );
    }
    candidates.push(`${WWWLOGS_DIR}/nginx_${type}.log`);
    candidates.push(`/var/log/nginx/${type}.log`);

    const checkLoop = candidates
      .map((p) => {
        const q = shellQuote(p);
        return `if [ -f ${q} ]; then echo "FILE:${p}"; tail -n ${lines} ${q} 2>&1; exit 0; fi`;
      })
      .join('; ');
    const result = await sshPool.exec(
      req.params.id,
      `${checkLoop}; echo "FILE:none"; echo "Log file tidak ditemukan."`,
      12000
    );
    const firstNewline = result.stdout.indexOf('\n');
    const fileLine = firstNewline >= 0 ? result.stdout.slice(0, firstNewline).trim() : '';
    const logs = firstNewline >= 0 ? result.stdout.slice(firstNewline + 1) : result.stdout;
    res.json({ file: fileLine.replace(/^FILE:/, ''), logs });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal membaca log aaPanel',
    });
  }
});

export default router;
