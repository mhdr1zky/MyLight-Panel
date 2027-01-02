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
import gdrivePluginRouter, { gdrivePublicRouter } from './routes/gdrivePlugin';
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
import {
  getConfiguredBasePath,
  getConfiguredBasePathRaw,
  getEffectiveBasePath,
  injectBasePathIntoHtml,
  stripBasePathFromUrl,
} from './utils/basePath';
import {
  ensurePanelPortOpenInUfw,
  getSuggestedPanelUrls,
  getUfwStatus,
} from './utils/panelSettings';
import { attachWebSocketServer, type WebSocketServerHandle } from './ws/wsServer';

export interface StartWebServerOptions {
  autoStopMinutes?: number;
  onAutoStop?: (minutes: number) => void;
}

export interface WebServerInstanceState {
  running: boolean;
  host: string;
  port: number;
  urls: string[];
  startedAt: string | null;
  autoStopAt: string | null;
}

let activeServer: http.Server | null = null;
let activeWsHandle: WebSocketServerHandle | null = null;
let autoStopTimer: NodeJS.Timeout | null = null;
let startedAt: string | null = null;
let autoStopAt: string | null = null;
let activeUrls: string[] = [];
let clearCachesFn: (() => void) | null = null;
let startPromise: Promise<WebServerInstanceState> | null = null;

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function getBindConfig() {
  const port = Number(process.env.PORT) || 4100;
  const host = process.env.HOST || '127.0.0.1';
  const configuredBasePathRaw = getConfiguredBasePathRaw();
  const configuredBasePath = getConfiguredBasePath();
  const allowedOrigins = (
    process.env.MYLIGHT_ALLOWED_ORIGINS ||
    process.env.STBPANEL_ALLOWED_ORIGINS ||
    ''
  )
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  return { port, host, configuredBasePathRaw, configuredBasePath, allowedOrigins };
}

function scheduleAutoStop(minutes?: number, onAutoStop?: (minutes: number) => void): void {
  if (autoStopTimer) {
    clearTimeout(autoStopTimer);
    autoStopTimer = null;
  }
  autoStopAt = null;

  if (!minutes || !Number.isFinite(minutes) || minutes <= 0) {
    return;
  }

  const clampedMinutes = Math.max(1, Math.min(240, Math.floor(minutes)));
  const delayMs = clampedMinutes * 60_000;
  autoStopAt = new Date(Date.now() + delayMs).toISOString();

  autoStopTimer = setTimeout(() => {
    autoStopTimer = null;
    void stopWebServerInstance().then(() => {
      onAutoStop?.(clampedMinutes);
    });
  }, delayMs);
  autoStopTimer.unref?.();
}

function createExpressApp(allowedOrigins: string[]): {
  app: express.Express;
  clearCaches: () => void;
} {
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
      const matchesAllowedList = allowedOrigins.includes(lowerOrigin);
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
            ((reqHost && reqHost === originHost) ||
              (forwardedHost && forwardedHost === originHost))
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
  app.use('/api/plugins/gdrive', gdrivePublicRouter);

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
  app.use('/api/devices', requireAuth, gdrivePluginRouter);
  app.use('/api/devices', requireAuth, securityRouter);
  app.use('/api/fleet', requireAuth, fleetRouter);
  app.use('/api/config', requireAuth, exportImportRouter);
  app.use('/api/updates', requireAuth, updatesRouter);
  app.use('/api/panel', requireAuth, panelSettingsRouter);
  app.use('/api/panel/telegram-notify', requireAuth, telegramBootRouter);

  let clearCaches = () => {};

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

    clearCaches = () => {
      cachedIndexHtml = '';
      cachedIndexMtimeMs = -1;
      indexGzipCache.clear();
      gzipCache.clear();
      gzipCacheBytes = 0;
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

      const rel = path
        .normalize(reqPath)
        .replace(/^(\.\.(\/|\\|$))+/, '')
        .replace(/^[/\\]+/, '');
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
        reqPath.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=300'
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

  return { app, clearCaches };
}

export function getWebServerInstanceState(): WebServerInstanceState {
  const { port, host } = getBindConfig();
  return {
    running: Boolean(activeServer && activeServer.listening),
    host,
    port,
    urls: activeServer && activeServer.listening ? [...activeUrls] : [],
    startedAt: activeServer && activeServer.listening ? startedAt : null,
    autoStopAt: activeServer && activeServer.listening ? autoStopAt : null,
  };
}

export async function startWebServerInstance(
  options?: StartWebServerOptions
): Promise<WebServerInstanceState> {
  if (activeServer && activeServer.listening) {
    if (options?.autoStopMinutes !== undefined) {
      scheduleAutoStop(options.autoStopMinutes, options.onAutoStop);
    }
    return getWebServerInstanceState();
  }

  if (startPromise) {
    const state = await startPromise;
    if (options?.autoStopMinutes !== undefined) {
      scheduleAutoStop(options.autoStopMinutes, options.onAutoStop);
    }
    return state;
  }

  startPromise = (async () => {
    const { port, host, configuredBasePathRaw, configuredBasePath, allowedOrigins } =
      getBindConfig();
    const { app, clearCaches } = createExpressApp(allowedOrigins);
    const server = http.createServer(app);
    const wsHandle = attachWebSocketServer(server);

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        wsHandle.closeAll();
        clearCaches();
        reject(err);
      };
      server.once('error', onError);
      server.listen(port, host, () => {
        server.removeListener('error', onError);
        resolve();
      });
    });

    activeServer = server;
    activeWsHandle = wsHandle;
    clearCachesFn = clearCaches;
    startedAt = new Date().toISOString();

    const autoGate = ensureAutoGateIfEnabled();
    const activeGate = getActiveGateCode();
    const urls = getSuggestedPanelUrls(port, host, activeGate, configuredBasePath);
    activeUrls = urls;

    console.log(`[MyLight Panel] Listening on http://${host}:${port}`);
    if (
      configuredBasePathRaw &&
      !configuredBasePath &&
      configuredBasePathRaw !== '/'
    ) {
      console.warn(
        `[MyLight Panel] WARNING: MYLIGHT_BASE_PATH="${configuredBasePathRaw}" tidak valid dan diabaikan. Gunakan format seperti /panel.`
      );
    }
    if (configuredBasePath) {
      console.log(`[MyLight Panel] Base path: ENABLED (${configuredBasePath})`);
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
        const prefix = !isLoopbackHost(host) ? 'WARNING: ' : '';
        console.warn(
          `[MyLight Panel] ${prefix}Using default password (admin123). Please change it in Servers & Settings or set MYLIGHT_PASSWORD.`
        );
      }
    }
    if (isGateEnabled()) {
      console.log(`[MyLight Panel] Security access gate: ENABLED (/${activeGate})`);
    }
    if (!isLoopbackHost(host) && process.platform === 'linux') {
      const autoUfw = process.env.MYLIGHT_AUTO_UFW === '1';
      if (autoUfw) {
        ensurePanelPortOpenInUfw(port, 'MyLight Panel')
          .then((ufwRes) => {
            if (ufwRes.changed) {
              console.log(`[MyLight Panel] UFW: port ${port}/tcp dibuka otomatis.`);
            } else if (ufwRes.error) {
              console.warn(`[MyLight Panel] UFW auto-open gagal: ${ufwRes.error}`);
            }
          })
          .catch(() => null);
      } else {
        getUfwStatus(port)
          .then((ufw) => {
            if (ufw.available && ufw.active && !ufw.portAllowed) {
              console.warn(
                `[MyLight Panel] WARNING: UFW aktif dan port ${port}/tcp belum dibuka. Buka melalui menu Settings -> Port & Firewall (UFW) atau jalankan: sudo ufw allow ${port}/tcp`
              );
            }
          })
          .catch(() => null);
      }
    }

    scheduleAutoStop(options?.autoStopMinutes, options?.onAutoStop);
    return getWebServerInstanceState();
  })().finally(() => {
    startPromise = null;
  });

  return startPromise;
}

export async function stopWebServerInstance(): Promise<WebServerInstanceState> {
  if (autoStopTimer) {
    clearTimeout(autoStopTimer);
    autoStopTimer = null;
  }
  autoStopAt = null;

  if (activeWsHandle) {
    activeWsHandle.closeAll();
    activeWsHandle = null;
  }

  if (clearCachesFn) {
    clearCachesFn();
    clearCachesFn = null;
  }

  const serverToClose = activeServer;
  activeServer = null;
  startedAt = null;
  activeUrls = [];

  if (serverToClose) {
    await new Promise<void>((resolve) => {
      try {
        serverToClose.close(() => resolve());
        (serverToClose as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
      } catch {
        resolve();
      }
    });
    console.log('[MyLight Panel] Web server stopped (port HTTP ditutup).');
  }

  return getWebServerInstanceState();
}
