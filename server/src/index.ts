import cors from 'cors';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import zlib from 'zlib';
import {
  authRouter,
  ensureAutoGateIfEnabled,
  getActiveGateCode,
  handleGateEntry,
  isAuthEnabled,
  isGateEnabled,
  isUsingDefaultPassword,
  requireAuth,
  requireGateForFrontend,
} from './auth';
import aapanelPluginRouter from './routes/aapanelPlugin';
import alertsRouter from './routes/alerts';
import backupsRouter from './routes/backups';
import cloudflarePluginRouter from './routes/cloudflarePlugin';
import databasesRouter from './routes/databases';
import deployRouter from './routes/deploy';
import devicesRouter from './routes/devices';
import dockerRouter from './routes/docker';
import exportImportRouter from './routes/exportImport';
import filesRouter from './routes/files';
import fleetRouter from './routes/fleet';
import fluffychatPluginRouter from './routes/fluffychatPlugin';
import healthRouter from './routes/health';
import networkStorageRouter from './routes/networkStorage';
import nginxRouter from './routes/nginx';
import panelSettingsRouter from './routes/panelSettings';
import pluginsRouter from './routes/plugins';
import securityRouter from './routes/security';
import storageRouter from './routes/storage';
import systemRouter from './routes/system';
import telegramBootRouter from './routes/telegramBoot';
import updatesRouter from './routes/updates';
import { startWatchdog } from './alerts/watchdog';
import { startBackupScheduler } from './backups/runner';
import { startDeployPoller } from './deploy/poller';
import { startTelegramBootNotifier } from './notifications/telegramBootNotifier';
import { sshPool } from './ssh/sshPool';
import { deviceStore } from './store/deviceStore';
import { startUpdateChecker } from './updater';
import {
  getConfiguredBasePath,
  getConfiguredBasePathRaw,
  getEffectiveBasePath,
  injectBasePathIntoHtml,
  stripBasePathFromUrl,
} from './utils/basePath';
import { getLocalServerInfo, registerLocalDevice } from './utils/localServer';
import {
  ensurePanelPortOpenInUfw,
  getSuggestedPanelUrls,
  getUfwStatus,
} from './utils/panelSettings';
import { attachWebSocketServer } from './ws/wsServer';

const PORT = Number(process.env.PORT) || 4100;
const HOST = process.env.HOST || '127.0.0.1';
const CONFIGURED_BASE_PATH_RAW = getConfiguredBasePathRaw();
const CONFIGURED_BASE_PATH = getConfiguredBasePath();
const ALLOWED_ORIGINS = (process.env.MYLIGHT_ALLOWED_ORIGINS || process.env.STBPANEL_ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

const app = express();
app.set('trust proxy', 1);

// Support subpath hosting (e.g. MYLIGHT_BASE_PATH=/panel or X-Forwarded-Prefix: /panel).
// Also allows prefix-stripping proxies (e.g. `tailscale serve --set-path=/panel`) seamlessly.
app.use((req, res, next) => {
  const effectiveBasePath = getEffectiveBasePath(req);
  if (effectiveBasePath) {
    const stripped = stripBasePathFromUrl(req.url, effectiveBasePath);
    if (stripped.matched) {
      if (stripped.needsTrailingSlashRedirect && (req.method === 'GET' || req.method === 'HEAD')) {
        const qIdx = req.url.indexOf('?');
        const search = qIdx >= 0 ? req.url.slice(qIdx) : '';
        res.redirect(302, `${effectiveBasePath}/${search}`);
        return;
      }
      req.url = stripped.strippedUrl;
    }
  }
  next();
});

app.use(express.json({ limit: '15mb' }));
app.use(
  cors((req, cb) => {
    const origin = req.headers.origin;
    if (!origin) {
      cb(null, { origin: true, credentials: true });
      return;
    }
    const lowerOrigin = origin.toLowerCase();
    const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
    const matchesAllowedList = ALLOWED_ORIGINS.includes(lowerOrigin);
    let isSameHost = false;
    try {
      const forwardedHost = String(req.headers['x-forwarded-host'] || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      const reqHost = String(req.headers.host || '').toLowerCase();
      const originHost = new URL(origin).host.toLowerCase();
      isSameHost = Boolean(
        originHost &&
          ((reqHost && reqHost === originHost) || (forwardedHost && forwardedHost === originHost))
      );
    } catch {
      isSameHost = false;
    }

    if (isLocal || isSameHost || matchesAllowedList) {
      cb(null, { origin: true, credentials: true });
    } else {
      cb(new Error('Origin not allowed by MyLight Panel CORS policy'));
    }
  })
);

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'mylight-panel-server', timestamp: Date.now() });
});

app.use('/api/auth', authRouter);

app.use('/api/devices', requireAuth, devicesRouter);
app.use('/api/devices', requireAuth, systemRouter);
app.use('/api/devices', requireAuth, nginxRouter);
app.use('/api/devices', requireAuth, databasesRouter);
app.use('/api/devices', requireAuth, networkStorageRouter);
app.use('/api/devices', requireAuth, storageRouter);
app.use('/api/devices', requireAuth, deployRouter);
app.use('/api/devices', requireAuth, backupsRouter);
app.use('/api/devices', requireAuth, alertsRouter);
app.use('/api/devices', requireAuth, healthRouter);
app.use('/api/devices', requireAuth, filesRouter);
app.use('/api/devices', requireAuth, dockerRouter);
app.use('/api/devices', requireAuth, pluginsRouter);
app.use('/api/devices', requireAuth, aapanelPluginRouter);
app.use('/api/devices', requireAuth, cloudflarePluginRouter);
app.use('/api/devices', requireAuth, fluffychatPluginRouter);
app.use('/api/devices', requireAuth, securityRouter);
app.use('/api/fleet', requireAuth, fleetRouter);
app.use('/api/config', requireAuth, exportImportRouter);
app.use('/api/updates', requireAuth, updatesRouter);
app.use('/api/panel', requireAuth, panelSettingsRouter);
app.use('/api/panel/telegram-notify', requireAuth, telegramBootRouter);

const clientDistPath = path.resolve(__dirname, '..', '..', 'client', 'dist');
if (fs.existsSync(clientDistPath)) {
  const indexHtmlPath = path.join(clientDistPath, 'index.html');
  let cachedIndexHtml = '';
  let cachedIndexMtimeMs = -1;
  const indexGzipCache = new Map<string, Buffer>();
  const MAX_GZIP_CACHE_ENTRIES = 48;
  const MAX_GZIP_CACHE_BYTES = 4 * 1024 * 1024;
  let gzipCacheBytes = 0;
  const gzipCache = new Map<string, { mtimeMs: number; buf: Buffer }>();
  const COMPRESSIBLE_EXTS = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json', '.txt']);
  const MIME_TYPES: Record<string, string> = {
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.json': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
  };

  const setGzipCache = (key: string, entry: { mtimeMs: number; buf: Buffer }) => {
    const prev = gzipCache.get(key);
    if (prev) {
      gzipCacheBytes -= prev.buf.length;
      gzipCache.delete(key);
    }
    while (
      gzipCache.size > 0 &&
      (gzipCache.size >= MAX_GZIP_CACHE_ENTRIES ||
        gzipCacheBytes + entry.buf.length > MAX_GZIP_CACHE_BYTES)
    ) {
      const oldestKey = gzipCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = gzipCache.get(oldestKey);
      if (oldest) gzipCacheBytes -= oldest.buf.length;
      gzipCache.delete(oldestKey);
    }
    if (entry.buf.length <= MAX_GZIP_CACHE_BYTES) {
      gzipCache.set(key, entry);
      gzipCacheBytes += entry.buf.length;
    }
  };

  const sendIndexHtml = (req: express.Request, res: express.Response) => {
    try {
      const stat = fs.statSync(indexHtmlPath);
      if (!cachedIndexHtml || cachedIndexMtimeMs !== stat.mtimeMs) {
        cachedIndexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
        cachedIndexMtimeMs = stat.mtimeMs;
        indexGzipCache.clear();
      }
      const effectiveBasePath = getEffectiveBasePath(req);
      res.setHeader('Cache-Control', 'no-store');
      res.type('html');
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      if (acceptEnc.includes('gzip')) {
        let gz = indexGzipCache.get(effectiveBasePath);
        if (!gz) {
          const html = injectBasePathIntoHtml(cachedIndexHtml, effectiveBasePath);
          if (html.length <= 512) {
            res.send(html);
            return;
          }
          gz = zlib.gzipSync(Buffer.from(html, 'utf8'), { level: 6 });
          if (indexGzipCache.size > 16) indexGzipCache.clear();
          indexGzipCache.set(effectiveBasePath, gz);
        }
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.send(gz);
        return;
      }
      const html = injectBasePathIntoHtml(cachedIndexHtml, effectiveBasePath);
      res.send(html);
    } catch {
      res.status(500).send('Failed to load index.html');
    }
  };

  app.use(handleGateEntry);
  app.use(requireGateForFrontend);
  app.get(['/', '/index.html'], sendIndexHtml);

  // Serve pre-cached gzipped text assets + immutable cache for Vite hashed /assets/* files
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const reqPath = req.path;
    if (reqPath.startsWith('/api') || reqPath.startsWith('/ws')) return next();
    const ext = path.extname(reqPath).toLowerCase();
    if (!COMPRESSIBLE_EXTS.has(ext)) return next();

    const rel = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^[/\\]+/, '');
    const filePath = path.resolve(clientDistPath, rel);
    if (!filePath.startsWith(clientDistPath + path.sep)) return next();

    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (!acceptEnc.includes('gzip')) return next();

    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size < 1024) return next();
    } catch {
      return next();
    }

    let cached = gzipCache.get(filePath);
    if (!cached || cached.mtimeMs !== stat.mtimeMs) {
      try {
        const raw = fs.readFileSync(filePath);
        const gz = zlib.gzipSync(raw, { level: 6 });
        cached = { mtimeMs: stat.mtimeMs, buf: gz };
        setGzipCache(filePath, cached);
      } catch {
        return next();
      }
    }

    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader(
      'Cache-Control',
      reqPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=300'
    );
    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', cached.buf.length);
      res.status(200).end();
      return;
    }
    res.send(cached.buf);
  });

  app.use(
    express.static(clientDistPath, {
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    })
  );
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
    sendIndexHtml(req, res);
  });
}

const server = http.createServer(app);
attachWebSocketServer(server);

server.listen(PORT, HOST, () => {
  const autoGate = ensureAutoGateIfEnabled();
  const activeGate = getActiveGateCode();
  const urls = getSuggestedPanelUrls(PORT, HOST, activeGate, CONFIGURED_BASE_PATH);
  console.log(`[MyLight Panel] Listening on http://${HOST}:${PORT}`);
  if (CONFIGURED_BASE_PATH_RAW && !CONFIGURED_BASE_PATH && CONFIGURED_BASE_PATH_RAW !== '/') {
    console.warn(
      `[MyLight Panel] WARNING: MYLIGHT_BASE_PATH="${CONFIGURED_BASE_PATH_RAW}" tidak valid dan diabaikan. Gunakan format seperti /panel.`
    );
  }
  if (CONFIGURED_BASE_PATH) {
    console.log(`[MyLight Panel] Base path: ENABLED (${CONFIGURED_BASE_PATH})`);
  }
  if (autoGate.created) {
    console.log(`[MyLight Panel] Auto-generated security gate code: /${autoGate.gateCode}`);
  }
  if (urls.length > 0) {
    console.log(`[MyLight Panel] Access URL: ${urls.join(' | ')}`);
  }
  if (isAuthEnabled()) {
    console.log('[MyLight Panel] Dashboard login auth: ENABLED');
    if (isUsingDefaultPassword()) {
      const prefix = !isLoopbackHost(HOST) ? 'WARNING: ' : '';
      console.warn(
        `[MyLight Panel] ${prefix}Using default password (admin123). Please change it in Servers & Settings or set MYLIGHT_PASSWORD.`
      );
    }
  }
  if (isGateEnabled()) {
    console.log(`[MyLight Panel] Security access gate: ENABLED (/${activeGate})`);
  }
  if (!isLoopbackHost(HOST) && process.platform === 'linux') {
    const autoUfw = process.env.MYLIGHT_AUTO_UFW === '1';
    if (autoUfw) {
      ensurePanelPortOpenInUfw(PORT, 'MyLight Panel')
        .then((ufwRes) => {
          if (ufwRes.changed) {
            console.log(`[MyLight Panel] UFW: port ${PORT}/tcp dibuka otomatis.`);
          } else if (ufwRes.error) {
            console.warn(`[MyLight Panel] UFW auto-open gagal: ${ufwRes.error}`);
          }
        })
        .catch(() => null);
    } else {
      getUfwStatus(PORT)
        .then((ufw) => {
          if (ufw.available && ufw.active && !ufw.portAllowed) {
            console.warn(
              `[MyLight Panel] WARNING: UFW aktif dan port ${PORT}/tcp belum dibuka. Buka melalui menu Settings -> Port & Firewall (UFW) atau jalankan: sudo ufw allow ${PORT}/tcp`
            );
          }
        })
        .catch(() => null);
    }
  }
  if (process.env.DISABLE_DEPLOY_POLLER !== '1') {
    startDeployPoller();
  } else {
    console.log('[MyLight Panel] Deploy poller disabled via env.');
  }
  if (process.env.DISABLE_BACKUP_SCHEDULER !== '1') {
    startBackupScheduler();
  } else {
    console.log('[MyLight Panel] Backup scheduler disabled via env.');
  }
  if (process.env.DISABLE_WATCHDOG !== '1') {
    startWatchdog();
  } else {
    console.log('[MyLight Panel] Alert watchdog disabled via env.');
  }
  if (process.env.DISABLE_UPDATE_CHECK !== '1') {
    startUpdateChecker();
  }
  if (process.env.DISABLE_TELEGRAM_BOOT_NOTIFY !== '1') {
    startTelegramBootNotifier();
  } else {
    console.log('[MyLight Panel] Telegram boot notifier disabled via env.');
  }
  if (process.env.DISABLE_AUTO_LOCAL_DEVICE !== '1') {
    const statusFn = (id: string) => sshPool.getStatus(id);
    if (deviceStore.listPublic(statusFn).length === 0) {
      const localInfo = getLocalServerInfo(statusFn);
      if (localInfo.canAutoRegister) {
        registerLocalDevice(statusFn)
          .then(({ device, created }) => {
            if (created) {
              console.log(
                `[MyLight Panel] Local server auto-registered: ${device.name} (${device.host}:${device.port})`
              );
            }
          })
          .catch((err) => {
            console.warn(
              `[MyLight Panel] Local server auto-detect skipped: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          });
      }
    }
  }
});
