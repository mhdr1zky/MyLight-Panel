import crypto from 'crypto';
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
const STANDALONE_SCRIPT = '/opt/fluffychat-server.js';
const STANDALONE_UNIT = '/etc/systemd/system/fluffychat-web.service';
const STANDALONE_SERVICE = 'fluffychat-web.service';
const MATRIX_BIN = '/usr/local/bin/conduwuit';
const MATRIX_ETC_DIR = '/etc/conduwuit';
const MATRIX_CONFIG = '/etc/conduwuit/conduwuit.toml';
const MATRIX_SIGNUP_META = '/etc/conduwuit/mylight-signup.json';
const MATRIX_DATA_DIR = '/var/lib/conduwuit';
const MATRIX_UNIT = '/etc/systemd/system/conduwuit.service';
const MATRIX_SERVICE = 'conduwuit.service';
const DEFAULT_MATRIX_PORT = 6167;
const BACKUP_DIR = '/var/backups/fluffychat';
const BACKUP_SCRIPT = '/usr/local/bin/mylight-fluffychat-backup.sh';
const BACKUP_CRON = '/etc/cron.d/mylight-fluffychat-backup';
const CONTINUWUITY_API = 'https://forgejo.ellis.link/api/v1/repos/continuwuation/continuwuity/releases/latest';
const CONTINUWUITY_FALLBACK_TAG = 'v26.11.1';
const GH_LATEST_URL = 'https://api.github.com/repos/krille-chan/fluffychat/releases/latest';
const GH_FALLBACK_DOWNLOAD =
  'https://github.com/krille-chan/fluffychat/releases/latest/download/fluffychat-web.tar.gz';

type ServerMode = 'standalone' | 'nginx';

interface StoredFluffyConfig {
  installDir?: string;
  port?: number;
  serverName?: string;
  serverMode?: ServerMode;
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
  if (/^https?:\/\//i.test(clean)) return clean;
  return `https://${clean}`;
}

function buildStandaloneServerJs(installDir: string, defaultSubpath = '/chat/', matrixPort = DEFAULT_MATRIX_PORT): string {
  const safeSub = defaultSubpath.startsWith('/') ? defaultSubpath : `/${defaultSubpath}`;
  const normSub = safeSub.endsWith('/') ? safeSub : `${safeSub}/`;
  return `const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = ${JSON.stringify(installDir)};
const PORT = Number(process.env.PORT) || 8088;
const HOST = process.env.HOST || '127.0.0.1';
const TS_SUBPATH = ${JSON.stringify(normSub)};
const MATRIX_PORT = Number(process.env.MATRIX_PORT) || ${matrixPort};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.wasm', '.txt']);
const NO_CACHE = new Set(['/config.json', '/index.html', '/flutter_service_worker.js', '/version.json']);
const gzCache = new Map();

function resolveBaseHref(req) {
  const rawPrefix = String(req.headers['x-forwarded-prefix'] || '').split(',')[0].trim();
  if (rawPrefix && /^\\/[a-zA-Z0-9._/-]*$/.test(rawPrefix)) {
    return rawPrefix.endsWith('/') ? rawPrefix : rawPrefix + '/';
  }
  const fHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  if (fHost.endsWith('.ts.net') || fHost.includes('.ts.net:')) {
    return TS_SUBPATH;
  }
  return '/';
}

function proxyToMatrix(req, res, targetPath) {
  const headers = { ...req.headers };
  headers.host = req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1:' + MATRIX_PORT;
  const pReq = http.request(
    {
      hostname: '127.0.0.1',
      port: MATRIX_PORT,
      path: targetPath,
      method: req.method,
      headers,
      timeout: 120000,
    },
    (pRes) => {
      res.writeHead(pRes.statusCode || 502, pRes.headers);
      pRes.pipe(res);
    }
  );
  pReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ errcode: 'M_UNKNOWN', error: 'Matrix server (conduwuit) tidak aktif di port ' + MATRIX_PORT }));
    }
  });
  pReq.on('timeout', () => {
    pReq.destroy();
  });
  req.pipe(pReq);
}

function renderRegisterHtml(baseHref, serverName, publicOpen, allowReg) {
  const safeBase = JSON.stringify(baseHref);
  const safeOpen = JSON.stringify(Boolean(publicOpen));
  const safeAllow = JSON.stringify(Boolean(allowReg));
  const safeServer = serverName ? '@' + '<span id="pv-u">user</span>:' + serverName.replace(/[<>&"']/g, '') : '<span id="pv-u">user</span>';
  return '<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Daftar Akun — FluffyChat</title>' +
    '<style>' +
    '*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#0f172a;color:#e2e8f0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}' +
    '.card{width:100%;max-width:420px;background:#111827;border:1px solid #334155;border-radius:18px;padding:28px;box-shadow:0 20px 50px rgba(0,0,0,.45)}' +
    'h1{margin:0 0 6px;font-size:22px;font-weight:700;color:#f8fafc}.sub{margin:0 0 20px;font-size:13px;color:#94a3b8;line-height:1.5}' +
    'label{display:block;font-size:12px;font-weight:600;color:#cbd5e1;margin:14px 0 6px}' +
    'input{width:100%;padding:11px 13px;border-radius:10px;border:1px solid #334155;background:#0f172a;color:#f8fafc;font-size:14px;outline:none}' +
    'input:focus{border-color:#8b5cf6}.pv{margin-top:6px;font-size:12px;color:#a78bfa;font-family:monospace}' +
    'button,.btn{display:inline-flex;align-items:center;justify-content:center;width:100%;margin-top:20px;padding:12px;border:0;border-radius:10px;background:#7c3aed;color:#fff;font-size:14px;font-weight:700;cursor:pointer;text-decoration:none}' +
    'button:hover,.btn:hover{background:#6d28d9}button:disabled{opacity:.6;cursor:not-allowed}' +
    '.msg{margin-top:14px;padding:11px 13px;border-radius:10px;font-size:13px;line-height:1.45;display:none}' +
    '.msg.err{display:block;background:rgba(244,63,94,.12);border:1px solid rgba(244,63,94,.35);color:#fecdd3}' +
    '.msg.ok{display:block;background:rgba(16,185,129,.12);border:1px solid rgba(16,185,129,.35);color:#a7f3d0}' +
    '.link{display:block;text-align:center;margin-top:14px;font-size:13px;color:#94a3b8;text-decoration:none}.link:hover{color:#e2e8f0}' +
    '.badge{display:inline-block;margin-bottom:10px;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(139,92,246,.15);border:1px solid rgba(139,92,246,.35);color:#c4b5fd}' +
    '</style></head><body><div class="card">' +
    '<div class="badge">FluffyChat · Pendaftaran Akun</div>' +
    '<h1>Buat Akun Baru</h1>' +
    '<p class="sub" id="status-desc">Memeriksa ketersediaan pendaftaran server...</p>' +
    '<form id="f" style="display:none">' +
    '<label for="u">Username</label>' +
    '<input id="u" name="username" required autocomplete="username" pattern="[a-z0-9._=\\-]+" placeholder="huruf kecil, contoh: budi">' +
    '<div class="pv">ID Matrix: ' + safeServer + '</div>' +
    '<label for="p">Password</label>' +
    '<input id="p" type="password" required minlength="6" autocomplete="new-password" placeholder="Minimal 6 karakter">' +
    '<label for="p2">Ulangi Password</label>' +
    '<input id="p2" type="password" required minlength="6" autocomplete="new-password" placeholder="Ketik ulang password">' +
    '<div id="tok-wrap" style="display:none"><label for="t">Token Registrasi</label>' +
    '<input id="t" autocomplete="off" placeholder="Masukkan token dari admin"></div>' +
    '<button id="submit" type="submit">Daftar Sekarang</button>' +
    '</form>' +
    '<div id="msg" class="msg"></div>' +
    '<a id="login-btn" class="btn" style="display:none;background:#059669" href="' + baseHref + '">Masuk ke FluffyChat</a>' +
    '<a class="link" href="' + baseHref + '">← Kembali ke halaman login</a>' +
    '</div><script>' +
    'const BASE=' + safeBase + ';const API=BASE+"_matrix/client/v3/register";const OPEN_API=BASE+"api/register";' +
    'const PUBLIC_OPEN=' + safeOpen + ';const ALLOW_REG=' + safeAllow + ';' +
    'const f=document.getElementById("f"),desc=document.getElementById("status-desc"),msg=document.getElementById("msg"),' +
    'tokWrap=document.getElementById("tok-wrap"),tok=document.getElementById("t"),btn=document.getElementById("submit"),' +
    'loginBtn=document.getElementById("login-btn"),uIn=document.getElementById("u"),pvU=document.getElementById("pv-u");' +
    'let session="",needToken=false;' +
    'uIn.addEventListener("input",()=>{uIn.value=uIn.value.toLowerCase().replace(/[^a-z0-9._=-]/g,"");if(pvU)pvU.textContent=uIn.value||"user";});' +
    'function show(kind,text){msg.className="msg "+kind;msg.textContent=text;}' +
    'async function probe(){' +
    '  if(!ALLOW_REG){desc.textContent="Pendaftaran akun baru sedang ditutup oleh admin.";show("err","Registrasi publik dinonaktifkan.");return;}' +
    '  if(PUBLIC_OPEN){needToken=false;tokWrap.style.display="none";tok.required=false;desc.textContent="Pendaftaran publik terbuka. Buat username dan password untuk langsung masuk ke FluffyChat.";f.style.display="block";return;}' +
    '  try{' +
    '    const r=await fetch(API,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});' +
    '    const d=await r.json().catch(()=>({}));' +
    '    if(r.status===403){desc.textContent="Pendaftaran akun baru sedang ditutup oleh admin.";show("err",d.error||"Registrasi tidak diizinkan.");return;}' +
    '    session=d.session||"";' +
    '    const flows=Array.isArray(d.flows)?d.flows:[];' +
    '    needToken=flows.some(fl=>Array.isArray(fl.stages)&&fl.stages.includes("m.login.registration_token"))&&!flows.some(fl=>Array.isArray(fl.stages)&&fl.stages.includes("m.login.dummy"));' +
    '    if(needToken){tokWrap.style.display="block";tok.required=true;desc.textContent="Server ini membuka pendaftaran dengan token registrasi.";}' +
    '    else{desc.textContent="Pendaftaran publik terbuka. Buat username dan password untuk langsung masuk ke FluffyChat.";}' +
    '    f.style.display="block";' +
    '  }catch(e){desc.textContent="Gagal menghubungi server Matrix.";show("err",String(e));}' +
    '}' +
    'f.addEventListener("submit",async(ev)=>{' +
    '  ev.preventDefault();msg.className="msg";' +
    '  const username=uIn.value.trim(),password=document.getElementById("p").value,p2=document.getElementById("p2").value;' +
    '  if(password!==p2){show("err","Konfirmasi password tidak sama.");return;}' +
    '  if(!/^[a-z0-9._=-]+$/.test(username)){show("err","Username hanya boleh huruf kecil, angka, titik, _, -, =.");return;}' +
    '  btn.disabled=true;btn.textContent="Mendaftarkan...";' +
    '  try{' +
    '    const r=PUBLIC_OPEN' +
    '      ? await fetch(OPEN_API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password})})' +
    '      : await fetch(API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password,auth:(needToken?{type:"m.login.registration_token",token:tok.value.trim(),session}:{type:"m.login.dummy",session})})});' +
    '    const d=await r.json().catch(()=>({}));' +
    '    if(!r.ok){' +
    '      if(d.session)session=d.session;' +
    '      const map={M_USER_IN_USE:"Username sudah dipakai. Pilih nama lain.",M_INVALID_USERNAME:"Format username tidak valid.",M_FORBIDDEN:"Token registrasi salah atau pendaftaran ditutup."};' +
    '      show("err",map[d.errcode]||d.error||("Gagal mendaftar (HTTP "+r.status+")."));' +
    '      return;' +
    '    }' +
    '    f.style.display="none";desc.textContent="Akun berhasil dibuat! Silakan masuk ke FluffyChat.";' +
    '    show("ok","Berhasil terdaftar sebagai "+d.user_id+". Gunakan ID atau username tersebut untuk login.");' +
    '    loginBtn.style.display="inline-flex";' +
    '  }catch(e){show("err","Gagal terhubung ke server: "+e);}' +
    '  finally{btn.disabled=false;btn.textContent="Daftar Sekarang";}' +
    '});' +
    'probe();' +
    '</script></body></html>';
}

function readMatrixServerName() {
  try {
    const raw = fs.readFileSync('/etc/conduwuit/conduwuit.toml', 'utf8');
    const m = raw.match(/^\\s*server_name\\s*=\\s*"([^"]*)"/m);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

function readMatrixAllowReg() {
  try {
    const raw = fs.readFileSync('/etc/conduwuit/conduwuit.toml', 'utf8');
    const m = raw.match(/^\\s*allow_registration\\s*=\\s*(true|false)/m);
    return m ? m[1] === 'true' : false;
  } catch {
    return false;
  }
}

function readMatrixRegToken() {
  try {
    const raw = fs.readFileSync('/etc/conduwuit/conduwuit.toml', 'utf8');
    const m = raw.match(/^\\s*registration_token\\s*=\\s*"([^"]*)"/m);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

function readMatrixPublicOpen() {
  try {
    const d = JSON.parse(fs.readFileSync('/etc/conduwuit/mylight-signup.json', 'utf8'));
    return Boolean(d && d.publicOpen);
  } catch {
    return false;
  }
}

const regRateMap = new Map();
function checkRegRateLimit(ip) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  if (regRateMap.size > 500) {
    for (const [k, arr] of regRateMap.entries()) {
      const kept = arr.filter((t) => now - t < windowMs);
      if (kept.length) regRateMap.set(k, kept);
      else regRateMap.delete(k);
    }
  }
  const prev = (regRateMap.get(ip) || []).filter((t) => now - t < windowMs);
  if (prev.length >= 8) return false;
  prev.push(now);
  regRateMap.set(ip, prev);
  return true;
}

function localMatrixPost(pathName, payload) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: MATRIX_PORT,
        path: pathName,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
        },
        timeout: 15000,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          let json = {};
          try { json = JSON.parse(body); } catch { json = { error: body }; }
          resolve({ status: res.statusCode || 500, json });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('Timeout menghubungi server Matrix')); });
    req.write(data);
    req.end();
  });
}

http.createServer((req, res) => {
  const rawUrl = req.url || '/';
  let reqPath = '/';
  try {
    reqPath = decodeURIComponent(rawUrl.split('?')[0]);
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }

  // Disable Continuwuity native OAuth2 auth_metadata when /_continuwuity/ is not publicly
  // reachable on server_name, so FluffyChat uses the standard m.login.password form.
  if (
    reqPath === '/_matrix/client/v1/auth_metadata' ||
    reqPath === '/_matrix/client/unstable/org.matrix.msc2965/auth_metadata'
  ) {
    res.writeHead(404, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify({ errcode: 'M_UNRECOGNIZED', error: 'OAuth metadata disabled; use native Matrix login' }));
    return;
  }

  // Forward Matrix client/server API directly to lightweight Continuwuity server
  if (reqPath.startsWith('/_matrix/')) {
    proxyToMatrix(req, res, rawUrl);
    return;
  }
  if (reqPath === '/.well-known/matrix/client') {
    const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim() || 'https';
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1:' + PORT).split(',')[0].trim();
    const body = JSON.stringify({ 'm.homeserver': { base_url: proto + '://' + host } });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(body);
    return;
  }

  if (reqPath === '/api/register' && req.method === 'POST') {
    const jsonReply = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    if (!readMatrixAllowReg() || !readMatrixPublicOpen()) {
      jsonReply(403, { errcode: 'M_FORBIDDEN', error: 'Pendaftaran publik tanpa token sedang tidak aktif.' });
      return;
    }
    const clientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'local').split(',')[0].trim();
    if (!checkRegRateLimit(clientIp)) {
      jsonReply(429, { errcode: 'M_LIMIT_EXCEEDED', error: 'Terlalu banyak pendaftaran dari IP ini. Coba lagi beberapa menit lagi.' });
      return;
    }
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 8192) req.destroy(); });
    req.on('end', async () => {
      try {
        const body = JSON.parse(raw || '{}');
        const username = String(body.username || '').trim().toLowerCase();
        const password = String(body.password || '');
        if (!/^[a-z0-9._=-]{1,64}$/.test(username)) {
          jsonReply(400, { errcode: 'M_INVALID_USERNAME', error: 'Username tidak valid.' });
          return;
        }
        if (password.length < 6 || password.length > 128) {
          jsonReply(400, { errcode: 'M_UNKNOWN', error: 'Password minimal 6 karakter.' });
          return;
        }
        const token = readMatrixRegToken();
        const step1 = await localMatrixPost('/_matrix/client/v3/register', {});
        const session = step1.json && step1.json.session ? step1.json.session : '';
        const auth = token
          ? { type: 'm.login.registration_token', token, session }
          : { type: 'm.login.dummy', session };
        const step2 = await localMatrixPost('/_matrix/client/v3/register', { username, password, auth });
        jsonReply(step2.status, step2.json);
      } catch (err) {
        jsonReply(502, { errcode: 'M_UNKNOWN', error: err && err.message ? err.message : 'Gagal mendaftar.' });
      }
    });
    return;
  }

  if (reqPath === '/register' || reqPath === '/register/') {
    const baseHref = resolveBaseHref(req);
    const html = renderRegisterHtml(baseHref, readMatrixServerName(), readMatrixPublicOpen(), readMatrixAllowReg());
    const buf = Buffer.from(html, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Content-Length': buf.length,
    });
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(buf);
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end();
    return;
  }
  const rel = path.normalize(reqPath).replace(/^(\\.\\.(\\/|\\\\|$))+/, '').replace(/^[/\\\\]+/, '');
  let filePath = path.resolve(ROOT, rel || 'index.html');
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end();
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    if (reqPath.startsWith('/assets/') || path.extname(reqPath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    filePath = path.join(ROOT, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  const isIndex = filePath === path.join(ROOT, 'index.html');
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  if (NO_CACHE.has('/' + rel) || isIndex) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=86400');
  }

  if (isIndex) {
    const baseHref = resolveBaseHref(req);
    let html = fs.readFileSync(filePath, 'utf8').replace(/<base\\s+href="[^"]*">/, '<base href="' + baseHref + '">');
    if (readMatrixAllowReg()) {
      const regSnippet =
        '<a id="ml-reg-pill" href="' + baseHref + 'register" ' +
        'style="position:fixed;left:50%;transform:translateX(-50%);bottom:calc(4px + env(safe-area-inset-bottom,0px));' +
        'z-index:99999;display:none;align-items:center;justify-content:center;' +
        'width:calc(100% - 64px);max-width:260px;height:28px;border-radius:999px;' +
        'background:#f5f3ff;color:#5b3fd9;font:600 13px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;' +
        'text-decoration:none;border:1px solid rgba(124,58,237,0.35);">' +
        'Sign up</a>' +
        '<script>(function(){var el=document.getElementById("ml-reg-pill");if(!el)return;' +
        'function sync(){var h=location.hash||"";var show=(h===""||h==="#"||h==="#/"||h.indexOf("#/home")===0);el.style.display=show?"inline-flex":"none";}' +
        '["pushState","replaceState"].forEach(function(k){var o=history[k];history[k]=function(){var r=o.apply(this,arguments);sync();return r;};});' +
        'window.addEventListener("hashchange",sync);window.addEventListener("popstate",sync);setInterval(sync,500);sync();})();</script>';
      html = html.includes('</body>') ? html.replace('</body>', regSnippet + '</body>') : html + regSnippet;
    }
    const buf = Buffer.from(html, 'utf8');
    res.setHeader('Content-Length', buf.length);
    res.writeHead(200);
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(buf);
    return;
  }

  const stat = fs.statSync(filePath);
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (COMPRESSIBLE.has(ext) && stat.size > 1024 && acceptEnc.includes('gzip')) {
    let cached = gzCache.get(filePath);
    if (!cached || cached.mtimeMs !== stat.mtimeMs) {
      if (gzCache.size > 64) gzCache.clear();
      const raw = fs.readFileSync(filePath);
      cached = { mtimeMs: stat.mtimeMs, buf: zlib.gzipSync(raw, { level: 5 }) };
      gzCache.set(filePath, cached);
    }
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Length', cached.buf.length);
    res.writeHead(200);
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(cached.buf);
    return;
  }

  res.setHeader('Content-Length', stat.size);
  res.writeHead(200);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}).listen(PORT, HOST, () => {
  console.log('[FluffyChat Web] Listening on http://' + HOST + ':' + PORT + ' (Matrix proxy -> :' + MATRIX_PORT + ')');
});
`;
}

function buildStandaloneUnit(port: number, host = '127.0.0.1'): string {
  return [
    '[Unit]',
    'Description=FluffyChat Web Static Server',
    'After=network.target',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=/usr/bin/node ${STANDALONE_SCRIPT}`,
    `Environment=HOST=${host}`,
    `Environment=PORT=${port}`,
    'Restart=always',
    'RestartSec=3',
    'MemoryMax=64M',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n');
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

async function checkPortAvailability(deviceId: string, port: number): Promise<{
  port: number;
  free: boolean;
  usedByCurrentFluffy: boolean;
  process: string | null;
  suggestedPort: number;
}> {
  const cmd = [
    `P=${port}`,
    'FC_PID=$(systemctl show fluffychat-web.service -p MainPID --value 2>/dev/null || echo 0)',
    'MATCH=$(ss -tlnp 2>/dev/null | awk -v p=":$P" \'NR>1 && ($4 ~ p"$") {print $0; exit}\' || true)',
    'if [ -z "$MATCH" ]; then',
    '  echo "FREE=1"',
    '  echo "BY_FC=0"',
    '  echo "PROC="',
    'else',
    '  echo "FREE=0"',
    '  if [ "$FC_PID" != "0" ] && echo "$MATCH" | grep -q "pid=$FC_PID,"; then echo "BY_FC=1"; else echo "BY_FC=0"; fi',
    '  PROC=$(echo "$MATCH" | grep -oE \'"[^"]+"\' | head -n 1 | tr -d \'"\' || true)',
    '  echo "PROC=${PROC:-dipakai proses lain}"',
    'fi',
    'SUGGEST=$P',
    'for cand in $P 8088 8089 8090 8091 8181 8282 8383 8444 8889 3080 3088; do',
    '  if ! ss -tln 2>/dev/null | awk \'NR>1 {print $4}\' | grep -qE ":${cand}$"; then SUGGEST=$cand; break; fi',
    'done',
    'echo "SUGGEST=$SUGGEST"',
  ].join('\n');

  const out = await sshPool.exec(deviceId, cmd, 12000);
  const kv = parseKeyValues(out.stdout);
  const rawFree = parseBool(kv.FREE);
  const byFc = parseBool(kv.BY_FC);
  return {
    port,
    free: rawFree || byFc,
    usedByCurrentFluffy: byFc,
    process: rawFree ? null : kv.PROC || 'proses lain',
    suggestedPort: Number(kv.SUGGEST) || port,
  };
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
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MyLight-Panel' },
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

async function applyStandaloneService(
  deviceId: string,
  installDir: string,
  port: number,
  enable: boolean
): Promise<{ output: string }> {
  const portInfo = await checkPortAvailability(deviceId, port);
  if (!portInfo.free) {
    throw new Error(
      `Port :${port} sedang dipakai oleh "${portInfo.process}". Gunakan port lain yang bebas (saran: :${portInfo.suggestedPort}).`
    );
  }

  const scriptB64 = Buffer.from(buildStandaloneServerJs(installDir), 'utf8').toString('base64');
  const unitB64 = Buffer.from(buildStandaloneUnit(port, '127.0.0.1'), 'utf8').toString('base64');
  const cmd = [
    'set -e',
    'NODE_BIN=$(command -v node 2>/dev/null || ls /usr/bin/node /usr/local/bin/node 2>/dev/null | head -n 1 || true)',
    'if [ -z "$NODE_BIN" ]; then echo "ERROR:NO_NODE"; exit 1; fi',
    `echo ${shellQuote(scriptB64)} | base64 -d > ${shellQuote(STANDALONE_SCRIPT)}`,
    `echo ${shellQuote(unitB64)} | base64 -d > ${shellQuote(STANDALONE_UNIT)}`,
    `sed -i "s|/usr/bin/node|$NODE_BIN|" ${shellQuote(STANDALONE_UNIT)}`,
    'systemctl daemon-reload',
    enable
      ? `systemctl enable ${STANDALONE_SERVICE} 2>&1; systemctl restart ${STANDALONE_SERVICE} 2>&1`
      : `systemctl stop ${STANDALONE_SERVICE} 2>/dev/null || true; systemctl disable ${STANDALONE_SERVICE} 2>/dev/null || true`,
    'sleep 1',
    `echo "ACTIVE=$(systemctl is-active ${STANDALONE_SERVICE} 2>/dev/null | head -n 1 || echo inactive)"`,
    'echo "STANDALONE_OK"',
  ].join('\n');

  const out = await sshPool.exec(deviceId, cmd, 30000);
  if (out.stdout.includes('ERROR:NO_NODE')) {
    throw new Error('Node.js tidak ditemukan di server untuk menjalankan server statis standalone.');
  }
  if (out.code !== 0 || !out.stdout.includes('STANDALONE_OK')) {
    throw new Error(out.stderr.trim() || out.stdout.trim() || 'Gagal memasang fluffychat-web.service.');
  }
  return {
    output: enable
      ? `FluffyChat Standalone aktif di http://127.0.0.1:${port} (${STANDALONE_SERVICE}).`
      : `FluffyChat Standalone dihentikan (${STANDALONE_SERVICE}).`,
  };
}

async function applyNginxVhost(
  deviceId: string,
  installDir: string,
  port: number,
  serverName: string,
  enable: boolean
): Promise<{ configPath: string; output: string }> {
  const portInfo = await checkPortAvailability(deviceId, port);
  if (!portInfo.free && portInfo.process !== 'nginx') {
    throw new Error(
      `Port :${port} sedang dipakai oleh "${portInfo.process}". Gunakan port lain yang bebas (saran: :${portInfo.suggestedPort}).`
    );
  }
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
    throw new Error('Nginx belum terpasang di server. Gunakan mode Standalone (tanpa Nginx).');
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

// 0) Port conflict check
router.get('/:id/plugins/fluffychat/check-port', async (req, res) => {
  try {
    const port = assertValidListenPort(req.query.port ?? DEFAULT_PORT);
    const result = await checkPortAvailability(req.params.id, port);
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memeriksa port di server',
    });
  }
});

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
      `echo "standaloneInstalled=$([ -f ${shellQuote(STANDALONE_UNIT)} ] && echo 1 || echo 0)"`,
      `echo "standaloneActive=$(systemctl is-active ${STANDALONE_SERVICE} 2>/dev/null | head -n 1 || echo inactive)"`,
      `SC_PORT=$(grep -E "^Environment=PORT=" ${shellQuote(STANDALONE_UNIT)} 2>/dev/null | cut -d= -f3 | tr -d " \\r\\n" || true)`,
      'echo "standalonePort=$SC_PORT"',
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
    const standaloneInstalled = parseBool(info.standaloneInstalled);
    const standaloneActive = (info.standaloneActive || 'inactive').split(/\s+/)[0] || 'inactive';
    const nginxInstalled = parseBool(info.nginxInstalled);
    const siteEnabled = parseBool(info.siteEnabled);
    const serverMode: 'standalone' | 'nginx' | 'none' =
      standaloneInstalled ? 'standalone' : siteEnabled ? 'nginx' : nginxInstalled ? 'nginx' : 'standalone';
    const port =
      Number(info.standalonePort) ||
      Number(info.port) ||
      savedCfg.port ||
      DEFAULT_PORT;
    const serverName = (info.serverName || savedCfg.serverName || '_').trim() || '_';
    const serviceActive =
      standaloneInstalled
        ? standaloneActive === 'active'
        : siteEnabled && info.nginxActive === 'active';

    res.json({
      installDir: info.installDir || installDir,
      installed: parseBool(info.installed),
      installedVersion: (info.installedVersion || '').trim() || null,
      diskUsage: (info.diskUsage || '').trim() || '0',
      standaloneInstalled,
      standaloneActive,
      serverMode,
      serviceActive,
      nginxInstalled,
      nginxActive: (info.nginxActive || 'inactive').split(/\s+/)[0] || 'inactive',
      nginxConfigPath: (info.nginxConfigPath || '').trim() || null,
      siteEnabled: standaloneInstalled ? standaloneActive === 'active' : siteEnabled,
      port,
      serverName,
      configJson: parsedConfig,
      rawConfigJson:
        rawConfig ||
        JSON.stringify(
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
    res.json(await fetchLatestRelease());
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memeriksa versi terbaru FluffyChat',
    });
  }
});

// 3) Install / Update FluffyChat Web (supports standalone Node service OR Nginx)
router.post('/:id/plugins/fluffychat/install', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const installDir = getInstallDir(deviceId, req.body?.installDir);
    const port = assertValidListenPort(req.body?.port ?? DEFAULT_PORT);
    const serverName = assertValidServerName(req.body?.serverName);
    const startNow = req.body?.startNow !== false;
    const isUpdate = Boolean(req.body?.isUpdate);
    const requestedMode = String(req.body?.serverMode || 'auto').trim();

    if (!isUpdate) {
      const portInfo = await checkPortAvailability(deviceId, port);
      if (!portInfo.free) {
        res.status(400).json({
          error: `Port :${port} sedang dipakai oleh "${portInfo.process}". Pilih port lain yang bebas (saran: :${portInfo.suggestedPort}).`,
        });
        return;
      }
    }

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
      'if [ -f "$DIR/index.html" ]; then sed -i \'s|<base href="/web/">|<base href="/">|g\' "$DIR/index.html"; fi',
      'if id -u www-data >/dev/null 2>&1; then chown -R www-data:www-data "$DIR" || true; fi',
      'chmod -R a+rX "$DIR"',
      'echo "HAS_NGINX=$(command -v nginx >/dev/null 2>&1 && echo 1 || echo 0)"',
      'echo "FILES_OK"',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 180000);
    if (out.code !== 0 || !out.stdout.includes('FILES_OK')) {
      throw new Error(out.stderr.trim() || out.stdout.trim() || 'Gagal memasang FluffyChat Web.');
    }

    const hasNginx = out.stdout.includes('HAS_NGINX=1');
    const chosenMode: ServerMode =
      requestedMode === 'nginx' && hasNginx
        ? 'nginx'
        : requestedMode === 'standalone'
        ? 'standalone'
        : hasNginx
        ? 'nginx'
        : 'standalone';

    const logs: string[] = [
      `FluffyChat Web (${release.latestVersion}) berhasil dipasang di ${installDir}.`,
    ];

    let enabled = false;
    if (!isUpdate) {
      if (chosenMode === 'nginx') {
        const ng = await applyNginxVhost(deviceId, installDir, port, serverName, startNow);
        logs.push(`Nginx vhost disimpan di ${ng.configPath} (port :${port}).`);
        enabled = startNow;
      } else {
        const st = await applyStandaloneService(deviceId, installDir, port, startNow);
        logs.push(st.output);
        enabled = startNow;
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
      config: { installDir, port, serverName, serverMode: chosenMode },
    });

    res.json({
      ok: true,
      version: release.latestVersion,
      installDir,
      port,
      serverName,
      serverMode: chosenMode,
      output: logs.join('\n'),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menginstall FluffyChat Web',
    });
  }
});

// 4) Toggle Enable / Disable (standalone service OR Nginx vhost)
router.post('/:id/plugins/fluffychat/toggle', async (req, res) => {
  const deviceId = req.params.id;
  const enable = Boolean(req.body?.enable);
  try {
    const installDir = getInstallDir(deviceId);
    const saved = pluginStore.get(deviceId, 'fluffychat');
    const savedCfg = (saved?.config || {}) as StoredFluffyConfig;
    const port = savedCfg.port || DEFAULT_PORT;
    const serverName = savedCfg.serverName || '_';

    const probeOut = await sshPool.exec(
      deviceId,
      [
        `echo "SC=$([ -f ${shellQuote(STANDALONE_UNIT)} ] && echo 1 || echo 0)"`,
        'echo "NG=$(command -v nginx >/dev/null 2>&1 && echo 1 || echo 0)"',
      ].join('\n'),
      10000
    );
    const hasStandalone = probeOut.stdout.includes('SC=1');
    const hasNginx = probeOut.stdout.includes('NG=1');

    if (hasStandalone || !hasNginx) {
      const out = await sshPool.exec(
        deviceId,
        enable
          ? `systemctl enable ${STANDALONE_SERVICE} 2>&1; systemctl start ${STANDALONE_SERVICE} 2>&1; echo "TOGGLED_OK"`
          : `systemctl stop ${STANDALONE_SERVICE} 2>/dev/null || true; systemctl disable ${STANDALONE_SERVICE} 2>/dev/null || true; echo "TOGGLED_OK"`,
        25000
      );
      if (!hasStandalone && enable) {
        await applyStandaloneService(deviceId, installDir, port, true);
      } else if (out.code !== 0) {
        throw new Error(out.stderr.trim() || out.stdout.trim() || 'Gagal mengubah status service FluffyChat.');
      }
      pluginStore.upsert({
        deviceId,
        pluginId: 'fluffychat',
        installed: true,
        enabled: enable,
        version: '1.0.0',
        config: { installDir, port, serverName, serverMode: 'standalone' },
      });
      res.json({
        ok: true,
        enabled: enable,
        output: enable
          ? `FluffyChat Web diaktifkan di http://127.0.0.1:${port}.`
          : 'FluffyChat Web dinonaktifkan.',
      });
      return;
    }

    const cmd = enable
      ? [
          'set -e',
          `if [ ! -f ${shellQuote(SITES_AVAIL)} ] && [ ! -f ${shellQuote(CONF_D)} ]; then echo "NEED_CREATE"; exit 0; fi`,
          `if [ -f ${shellQuote(SITES_AVAIL)} ] && [ -d /etc/nginx/sites-enabled ]; then ln -sf ${shellQuote(SITES_AVAIL)} ${shellQuote(SITES_ENABLED)}; fi`,
          'nginx -t 2>&1',
          'if systemctl is-active --quiet nginx 2>/dev/null; then systemctl reload nginx 2>&1; else systemctl start nginx 2>&1; fi',
          'echo "TOGGLED_OK"',
        ].join('\n')
      : [
          'set -e',
          `rm -f ${shellQuote(SITES_ENABLED)}`,
          'if systemctl is-active --quiet nginx 2>/dev/null; then nginx -t 2>&1 && systemctl reload nginx 2>&1; fi',
          'echo "TOGGLED_OK"',
        ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 30000);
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
      config: { installDir, port, serverName, serverMode: 'nginx' },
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

// 5) Update routing (port / serverMode / domain) with automatic port conflict check
router.put('/:id/plugins/fluffychat/routing', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const installDir = getInstallDir(deviceId, req.body?.installDir);
    const port = assertValidListenPort(req.body?.port ?? DEFAULT_PORT);
    const serverName = assertValidServerName(req.body?.serverName);
    const enable = req.body?.enable !== false;
    const requestedMode = String(req.body?.serverMode || 'auto').trim();

    const probeOut = await sshPool.exec(
      deviceId,
      [
        `echo "SC=$([ -f ${shellQuote(STANDALONE_UNIT)} ] && echo 1 || echo 0)"`,
        'echo "NG=$(command -v nginx >/dev/null 2>&1 && echo 1 || echo 0)"',
      ].join('\n'),
      10000
    );
    const hasStandalone = probeOut.stdout.includes('SC=1');
    const hasNginx = probeOut.stdout.includes('NG=1');

    const chosenMode: ServerMode =
      requestedMode === 'nginx' && hasNginx
        ? 'nginx'
        : requestedMode === 'standalone'
        ? 'standalone'
        : hasStandalone
        ? 'standalone'
        : hasNginx
        ? 'nginx'
        : 'standalone';

    let output = '';
    let configPath = STANDALONE_UNIT;
    if (chosenMode === 'nginx') {
      const ng = await applyNginxVhost(deviceId, installDir, port, serverName, enable);
      configPath = ng.configPath;
      output = `Routing Nginx diperbarui ke port :${port} (server_name: ${serverName}).`;
    } else {
      const st = await applyStandaloneService(deviceId, installDir, port, enable);
      output = st.output;
    }

    pluginStore.upsert({
      deviceId,
      pluginId: 'fluffychat',
      installed: true,
      enabled: enable,
      version: '1.0.0',
      config: { installDir, port, serverName, serverMode: chosenMode },
    });

    res.json({ ok: true, port, serverName, serverMode: chosenMode, configPath, output });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memperbarui port/routing FluffyChat',
    });
  }
});

// 6) Update config.json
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
      jsonObj =
        req.body?.config && typeof req.body.config === 'object'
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

// 7) Test Matrix homeserver connectivity
router.post('/:id/plugins/fluffychat/test-homeserver', async (req, res) => {
  const raw = String(req.body?.homeserver || '').trim();
  if (!raw) {
    res.status(400).json({ error: 'Masukkan domain atau URL homeserver Matrix terlebih dahulu.' });
    return;
  }

  const baseUrl = normalizeHomeserverUrl(raw);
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
    let discoveryBase = baseUrl;
    try {
      const parsed = new URL(baseUrl);
      if (parsed.pathname && parsed.pathname !== '/') {
        discoveryBase = parsed.origin;
      }
    } catch {
      // keep baseUrl
    }

    let resolvedUrl = discoveryBase;
    let wellKnownUsed = false;

    const wk = await tryFetchJson(`${discoveryBase}/.well-known/matrix/client`);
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

// 8) Uninstall
router.delete('/:id/plugins/fluffychat/uninstall', async (req, res) => {
  const deviceId = req.params.id;
  const removeFiles = Boolean(req.body?.removeFiles);
  try {
    const installDir = getInstallDir(deviceId);
    const cmd = [
      `systemctl stop ${STANDALONE_SERVICE} 2>/dev/null || true`,
      `systemctl disable ${STANDALONE_SERVICE} 2>/dev/null || true`,
      `rm -f ${shellQuote(STANDALONE_UNIT)} ${shellQuote(STANDALONE_SCRIPT)}`,
      'systemctl daemon-reload 2>/dev/null || true',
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
        ? `FluffyChat Web, service, dan folder ${installDir} telah dihapus.`
        : 'Service/vhost FluffyChat dihapus (file aplikasi tetap disimpan).',
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus FluffyChat Web',
    });
  }
});

// =========================================================================
// 9) Lightweight Matrix Homeserver (Continuwuity / conduwuit static binary)
// =========================================================================
function assertValidMatrixServerName(raw: unknown): string {
  const clean = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!clean || clean.length > 253 || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(clean)) {
    throw new Error('Server name Matrix tidak valid (contoh: chat.mhdrizky.my.id atau mail.tiger-fish.ts.net).');
  }
  return clean;
}

function buildConduwuitToml(opts: {
  serverName: string;
  port: number;
  allowRegistration: boolean;
  registrationToken: string;
  allowFederation: boolean;
  maxRequestSizeMb: number;
}): string {
  const lines = [
    '# Managed by MyLight Panel — Lightweight Matrix Homeserver (Continuwuity)',
    '[global]',
    `server_name = ${JSON.stringify(opts.serverName)}`,
    `database_path = ${JSON.stringify(MATRIX_DATA_DIR)}`,
    'db_cache_capacity_mb = 32.0',
    `port = ${opts.port}`,
    'address = ["127.0.0.1"]',
    `max_request_size = ${Math.max(5, Math.min(50, opts.maxRequestSizeMb)) * 1024 * 1024}`,
    `allow_registration = ${opts.allowRegistration ? 'true' : 'false'}`,
    ...(opts.allowRegistration && opts.registrationToken
      ? [`registration_token = ${JSON.stringify(opts.registrationToken)}`]
      : opts.allowRegistration
      ? ['yes_i_am_very_very_sure_i_want_an_open_registration_server_prone_to_abuse = true']
      : []),
    `allow_federation = ${opts.allowFederation ? 'true' : 'false'}`,
    'allow_encryption = true',
    'trusted_servers = ["matrix.org"]',
    '',
  ];
  return lines.join('\n');
}

function buildConduwuitUnit(): string {
  return [
    '[Unit]',
    'Description=Continuwuity Lightweight Matrix Homeserver',
    'After=network.target',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${MATRIX_BIN} -c ${MATRIX_CONFIG}`,
    'Restart=always',
    'RestartSec=5',
    'TimeoutStopSec=10',
    'MemoryMax=160M',
    'LimitNOFILE=65536',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n');
}

function parseConduwuitToml(toml: string) {
  const getStr = (key: string): string => {
    const m = toml.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm'));
    return m?.[1] || '';
  };
  const getNum = (key: string, fallback: number): number => {
    const m = toml.match(new RegExp(`^\\s*${key}\\s*=\\s*(\\d+)`, 'm'));
    return m ? Number(m[1]) : fallback;
  };
  const getBool = (key: string, fallback: boolean): boolean => {
    const m = toml.match(new RegExp(`^\\s*${key}\\s*=\\s*(true|false)`, 'm'));
    return m ? m[1] === 'true' : fallback;
  };
  return {
    serverName: getStr('server_name'),
    port: getNum('port', DEFAULT_MATRIX_PORT),
    allowRegistration: getBool('allow_registration', false),
    registrationToken: getStr('registration_token'),
    allowFederation: getBool('allow_federation', false),
    maxRequestSizeMb: Math.round(getNum('max_request_size', 20 * 1024 * 1024) / (1024 * 1024)),
  };
}

async function fetchContinuwuityDownloadUrl(arch: string): Promise<{ tag: string; url: string }> {
  const isArm = /aarch64|arm64/i.test(arch);
  const isAmd = /x86_64|amd64/i.test(arch);
  if (!isArm && !isAmd) {
    throw new Error(`Arsitektur CPU "${arch}" belum didukung untuk binary statis Continuwuity (butuh amd64/arm64).`);
  }
  const wantName = isArm ? 'conduwuit-linux-static-arm64' : 'conduwuit-linux-static-amd64';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(CONTINUWUITY_API, {
      headers: { 'User-Agent': 'MyLight-Panel' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (resp.ok) {
      const data = (await resp.json()) as {
        tag_name?: string;
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };
      const found = (data.assets || []).find((a) => a.name === wantName && a.browser_download_url);
      if (found?.browser_download_url) {
        return { tag: data.tag_name || CONTINUWUITY_FALLBACK_TAG, url: found.browser_download_url };
      }
    }
  } catch {
    // fallback below
  }
  return {
    tag: CONTINUWUITY_FALLBACK_TAG,
    url: `https://forgejo.ellis.link/continuwuation/continuwuity/releases/download/${CONTINUWUITY_FALLBACK_TAG}/${wantName}`,
  };
}

router.get('/:id/plugins/fluffychat/matrix/status', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cmd = [
      'echo "===INFO==="',
      'echo "arch=$(uname -m)"',
      `echo "installed=$([ -x ${shellQuote(MATRIX_BIN)} ] && echo 1 || echo 0)"`,
      `echo "serviceInstalled=$([ -f ${shellQuote(MATRIX_UNIT)} ] && echo 1 || echo 0)"`,
      `echo "serviceActive=$(systemctl is-active ${MATRIX_SERVICE} 2>/dev/null | head -n 1 || echo inactive)"`,
      `echo "version=$([ -f ${shellQuote(MATRIX_ETC_DIR)}/.mylight-version ] && head -n 1 ${shellQuote(MATRIX_ETC_DIR)}/.mylight-version || true)"`,
      `echo "diskUsage=$([ -d ${shellQuote(MATRIX_DATA_DIR)} ] && du -sh ${shellQuote(MATRIX_DATA_DIR)} 2>/dev/null | awk '{print $1}' || echo 0)"`,
      `MEM=$(systemctl show ${MATRIX_SERVICE} -p MemoryCurrent --value 2>/dev/null || echo 0)`,
      'echo "memoryBytes=$MEM"',
      'echo "===CONFIG==="',
      `if [ -f ${shellQuote(MATRIX_CONFIG)} ]; then cat ${shellQuote(MATRIX_CONFIG)}; fi`,
      'echo "===SIGNUP==="',
      `if [ -f ${shellQuote(MATRIX_SIGNUP_META)} ]; then cat ${shellQuote(MATRIX_SIGNUP_META)}; fi`,
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 15000);
    const info = parseKeyValues(extractSection(out.stdout, 'INFO'));
    const toml = extractSection(out.stdout, 'CONFIG');
    let publicOpen = false;
    try {
      const meta = JSON.parse(extractSection(out.stdout, 'SIGNUP') || '{}');
      publicOpen = Boolean(meta?.publicOpen);
    } catch {
      publicOpen = false;
    }
    const parsed = toml ? parseConduwuitToml(toml) : null;
    const cfg = parsed
      ? {
          ...parsed,
          publicOpen,
          registrationToken: publicOpen ? '' : parsed.registrationToken,
        }
      : null;
    res.json({
      arch: info.arch || 'unknown',
      installed: parseBool(info.installed),
      serviceInstalled: parseBool(info.serviceInstalled),
      serviceActive: (info.serviceActive || 'inactive').split(/\s+/)[0] || 'inactive',
      version: (info.version || '').trim() || null,
      diskUsage: (info.diskUsage || '').trim() || '0',
      memoryBytes: Number(info.memoryBytes) || 0,
      config: cfg,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca status Matrix server (Continuwuity)',
    });
  }
});

router.post('/:id/plugins/fluffychat/matrix/install', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const serverName = assertValidMatrixServerName(req.body?.serverName);
    const port = assertValidListenPort(req.body?.port ?? DEFAULT_MATRIX_PORT);
    const allowRegistration = req.body?.allowRegistration !== false;
    const rawToken = String(req.body?.registrationToken || '').trim();
    const registrationToken =
      allowRegistration ? rawToken || crypto.randomBytes(8).toString('hex') : '';
    const allowFederation = Boolean(req.body?.allowFederation);
    const maxRequestSizeMb = Number(req.body?.maxRequestSizeMb || 20);
    const pointFluffy = req.body?.pointFluffy !== false;
    const homeserverUrl = String(req.body?.homeserverUrl || `https://${serverName}`).trim();

    const archOut = await sshPool.exec(deviceId, 'uname -m', 10000);
    const arch = archOut.stdout.trim();
    const { tag, url } = await fetchContinuwuityDownloadUrl(arch);

    const portInfo = await checkPortAvailability(deviceId, port);
    if (!portInfo.free && !String(portInfo.process || '').includes('conduwuit')) {
      res.status(400).json({
        error: `Port Matrix :${port} sedang dipakai oleh "${portInfo.process}". Pilih port lain.`,
      });
      return;
    }

    const tomlB64 = Buffer.from(
      buildConduwuitToml({
        serverName,
        port,
        allowRegistration,
        registrationToken,
        allowFederation,
        maxRequestSizeMb,
      }),
      'utf8'
    ).toString('base64');
    const unitB64 = Buffer.from(buildConduwuitUnit(), 'utf8').toString('base64');

    const cmd = [
      'set -e',
      `mkdir -p ${shellQuote(MATRIX_ETC_DIR)} ${shellQuote(MATRIX_DATA_DIR)}`,
      `URL=${shellQuote(url)}`,
      'if command -v curl >/dev/null 2>&1; then',
      `  curl -fsSL "$URL" -o ${shellQuote(MATRIX_BIN)}.tmp`,
      'elif command -v wget >/dev/null 2>&1; then',
      `  wget -qO ${shellQuote(MATRIX_BIN)}.tmp "$URL"`,
      'else echo "ERROR:NO_CURL_WGET"; exit 1; fi',
      `chmod 755 ${shellQuote(MATRIX_BIN)}.tmp`,
      `mv -f ${shellQuote(MATRIX_BIN)}.tmp ${shellQuote(MATRIX_BIN)}`,
      `echo ${shellQuote(tag)} > ${shellQuote(MATRIX_ETC_DIR)}/.mylight-version`,
      `echo ${shellQuote(tomlB64)} | base64 -d > ${shellQuote(MATRIX_CONFIG)}`,
      `chmod 600 ${shellQuote(MATRIX_CONFIG)}`,
      `echo ${shellQuote(unitB64)} | base64 -d > ${shellQuote(MATRIX_UNIT)}`,
      'systemctl daemon-reload',
      `systemctl enable ${MATRIX_SERVICE} 2>&1`,
      `systemctl restart ${MATRIX_SERVICE} 2>&1`,
      'sleep 2',
      `echo "ACTIVE=$(systemctl is-active ${MATRIX_SERVICE} 2>/dev/null | head -n 1 || echo inactive)"`,
      `echo "CHECK=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:${port}/_matrix/client/versions || echo 000)"`,
      'echo "MATRIX_OK"',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 180000);
    if (out.code !== 0 || !out.stdout.includes('MATRIX_OK')) {
      throw new Error(out.stderr.trim() || out.stdout.trim() || 'Gagal memasang server Matrix Continuwuity.');
    }

    // Upgrade standalone FluffyChat server so /_matrix/* & /.well-known/matrix/client proxy automatically
    const installDir = getInstallDir(deviceId);
    const saved = pluginStore.get(deviceId, 'fluffychat');
    const savedCfg = (saved?.config || {}) as StoredFluffyConfig;
    const fcPort = savedCfg.port || DEFAULT_PORT;
    const proxyScriptB64 = Buffer.from(buildStandaloneServerJs(installDir, '/chat/', port), 'utf8').toString('base64');
    await sshPool.exec(
      deviceId,
      [
        `if [ -f ${shellQuote(STANDALONE_UNIT)} ]; then`,
        `  echo ${shellQuote(proxyScriptB64)} | base64 -d > ${shellQuote(STANDALONE_SCRIPT)}`,
        `  systemctl restart ${STANDALONE_SERVICE} 2>/dev/null || true`,
        'fi',
      ].join('\n'),
      20000
    );

    let tsDetail = '';
    if (pointFluffy) {
      const normalizedHsUrl = normalizeMatrixHomeserverUrl(homeserverUrl);
      const py = [
        'import json, os',
        `p = ${JSON.stringify(`${installDir}/config.json`)}`,
        'd = json.load(open(p)) if os.path.exists(p) else {}',
        `d["defaultHomeserver"] = ${JSON.stringify(normalizedHsUrl)}`,
        'open(p, "w").write(json.dumps(d, indent=2) + "\\n")',
      ].join('\n');
      const pyB64 = Buffer.from(py, 'utf8').toString('base64');
      await sshPool
        .exec(deviceId, `echo ${shellQuote(pyB64)} | base64 -d | python3 -`, 10000)
        .catch(() => null);
      const tsRes = await syncTailscaleMatrixFunnel(deviceId, fcPort, port, normalizedHsUrl);
      tsDetail = tsRes.detail;
    }

    res.json({
      ok: true,
      version: tag,
      serverName,
      port,
      registrationToken,
      homeserverUrl: normalizeMatrixHomeserverUrl(homeserverUrl),
      output: `Server Matrix ringan (Continuwuity ${tag}) aktif di 127.0.0.1:${port} & otomatis di-proxy lewat FluffyChat (:${fcPort}/_matrix/*).${tsDetail}`,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memasang server Matrix Continuwuity',
    });
  }
});

router.post('/:id/plugins/fluffychat/matrix/service', async (req, res) => {
  const deviceId = req.params.id;
  const action = String(req.body?.action || '').trim();
  if (!['start', 'stop', 'restart'].includes(action)) {
    res.status(400).json({ error: 'Aksi harus start, stop, atau restart.' });
    return;
  }
  try {
    const out = await sshPool.exec(
      deviceId,
      `systemctl ${action} ${MATRIX_SERVICE} 2>&1; echo "ACTIVE=$(systemctl is-active ${MATRIX_SERVICE} 2>/dev/null | head -n 1 || echo inactive)"`,
      20000
    );
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr.trim() || out.stdout.trim() || `Gagal ${action} conduwuit.` });
      return;
    }
    res.json({ ok: true, output: `Service Matrix (conduwuit) berhasil di-${action}.` });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Gagal mengontrol service Matrix' });
  }
});

router.put('/:id/plugins/fluffychat/matrix/config', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const readOut = await sshPool.exec(deviceId, `cat ${shellQuote(MATRIX_CONFIG)} 2>/dev/null || true`, 10000);
    if (!readOut.stdout.trim()) {
      res.status(400).json({ error: 'Konfigurasi Matrix belum ada. Install server Matrix terlebih dahulu.' });
      return;
    }
    const existing = parseConduwuitToml(readOut.stdout);
    const serverName = existing.serverName || assertValidMatrixServerName(req.body?.serverName);
    const port = assertValidListenPort(req.body?.port ?? existing.port);
    const allowRegistration =
      req.body?.allowRegistration !== undefined ? Boolean(req.body.allowRegistration) : existing.allowRegistration;
    const publicOpen = allowRegistration && Boolean(req.body?.publicOpen);
    const rawToken =
      req.body?.registrationToken !== undefined
        ? String(req.body.registrationToken).trim()
        : existing.registrationToken;
    // Public open registration uses a server-side secret registration_token proxied via /api/register
    // so it works reliably on official Continuwuity static binaries without hitting 403.
    const registrationToken = !allowRegistration
      ? ''
      : publicOpen
      ? existing.registrationToken || crypto.randomBytes(16).toString('hex')
      : rawToken;
    const allowFederation =
      req.body?.allowFederation !== undefined ? Boolean(req.body.allowFederation) : existing.allowFederation;
    const maxRequestSizeMb = Number(req.body?.maxRequestSizeMb ?? existing.maxRequestSizeMb) || 20;

    const tomlB64 = Buffer.from(
      buildConduwuitToml({
        serverName,
        port,
        allowRegistration,
        registrationToken,
        allowFederation,
        maxRequestSizeMb,
      }),
      'utf8'
    ).toString('base64');
    const signupB64 = Buffer.from(JSON.stringify({ publicOpen }), 'utf8').toString('base64');
    const unitB64 = Buffer.from(buildConduwuitUnit(), 'utf8').toString('base64');

    const cmd = [
      'set -e',
      `cp ${shellQuote(MATRIX_CONFIG)} ${shellQuote(MATRIX_CONFIG)}.bak`,
      `echo ${shellQuote(tomlB64)} | base64 -d > ${shellQuote(MATRIX_CONFIG)}`,
      `chmod 600 ${shellQuote(MATRIX_CONFIG)}`,
      `echo ${shellQuote(signupB64)} | base64 -d > ${shellQuote(MATRIX_SIGNUP_META)}`,
      `chmod 600 ${shellQuote(MATRIX_SIGNUP_META)}`,
      `echo ${shellQuote(unitB64)} | base64 -d > ${shellQuote(MATRIX_UNIT)}`,
      'systemctl daemon-reload 2>/dev/null || true',
      `systemctl restart ${MATRIX_SERVICE} 2>&1`,
      'echo "SAVED_OK"',
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 25000);
    if (out.code !== 0 || !out.stdout.includes('SAVED_OK')) {
      throw new Error(out.stderr.trim() || out.stdout.trim() || 'Gagal menyimpan konfigurasi Matrix.');
    }
    res.json({ ok: true, output: 'Pengaturan server Matrix disimpan & conduwuit di-restart.' });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi Matrix' });
  }
});

function normalizeMatrixHomeserverUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    // FluffyChat (matrix-dart-sdk) strips subpaths like /chat during /.well-known & /_matrix discovery.
    // On Tailscale Funnel (*.ts.net), always store the origin root URL.
    if (parsed.hostname.toLowerCase().endsWith('.ts.net') && parsed.pathname && parsed.pathname !== '/') {
      return parsed.origin;
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

async function syncTailscaleMatrixFunnel(
  deviceId: string,
  fcPort: number,
  matrixPort: number,
  homeserverUrl: string
): Promise<{ applied: boolean; detail: string }> {
  let isTailscaleHost = false;
  try {
    const parsed = new URL(homeserverUrl.includes('://') ? homeserverUrl : `https://${homeserverUrl}`);
    isTailscaleHost = parsed.hostname.toLowerCase().endsWith('.ts.net');
  } catch {
    isTailscaleHost = /\.ts\.net\b/i.test(homeserverUrl);
  }
  if (!isTailscaleHost) {
    return { applied: false, detail: '' };
  }

  const cmd = [
    'TS_BIN=$(command -v tailscale || true)',
    'if [ -z "$TS_BIN" ]; then echo "TS_MISSING"; exit 0; fi',
    'TS_PREFIX=""',
    'if [ "$(id -u)" != "0" ] && sudo -n true 2>/dev/null; then TS_PREFIX="sudo -n"; fi',
    'ERR=0',
    `OUT1=$($TS_PREFIX "$TS_BIN" funnel --bg --https=443 --set-path=/_matrix http://127.0.0.1:${fcPort}/_matrix 2>&1) || ERR=1`,
    `OUT2=$($TS_PREFIX "$TS_BIN" funnel --bg --https=443 --set-path=/.well-known/matrix/client http://127.0.0.1:${fcPort}/.well-known/matrix/client 2>&1) || ERR=1`,
    'if [ "$ERR" = "0" ]; then',
    '  echo "TS_OK"',
    'else',
    '  echo "TS_FAIL:$OUT1 | $OUT2"',
    'fi',
  ].join('\n');
  const out = await sshPool.exec(deviceId, cmd, 25000).catch(() => null);
  const text = out?.stdout || '';
  if (text.includes('TS_OK')) {
    return {
      applied: true,
      detail: ` Tailscale Funnel /_matrix & /.well-known/matrix/client (via :${fcPort}) otomatis aktif.`,
    };
  }
  if (text.includes('TS_FAIL:')) {
    const reason = text.split('TS_FAIL:')[1]?.trim() || 'izin ditolak atau tailscale belum aktif';
    return {
      applied: false,
      detail: ` Gagal mengatur Tailscale Funnel otomatis (${reason}).`,
    };
  }
  return { applied: false, detail: '' };
}

router.post('/:id/plugins/fluffychat/matrix/point-fluffy', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const installDir = getInstallDir(deviceId);
    const rawHomeserverUrl = String(req.body?.homeserverUrl || '').trim();
    const lockPreset = Boolean(req.body?.lockPreset);
    if (!rawHomeserverUrl) {
      res.status(400).json({ error: 'URL homeserver wajib diisi.' });
      return;
    }
    const homeserverUrl = normalizeMatrixHomeserverUrl(rawHomeserverUrl);
    const saved = pluginStore.get(deviceId, 'fluffychat');
    const savedCfg = (saved?.config || {}) as StoredFluffyConfig;
    const fcPort = savedCfg.port || DEFAULT_PORT;

    // Read current matrix port if conduwuit.toml exists
    const mxPortOut = await sshPool
      .exec(deviceId, `cat ${shellQuote(MATRIX_CONFIG)} 2>/dev/null || true`, 8000)
      .catch(() => null);
    const mxCfg = mxPortOut?.stdout ? parseConduwuitToml(mxPortOut.stdout) : null;
    const matrixPort = mxCfg?.port || DEFAULT_MATRIX_PORT;

    // Upgrade standalone FluffyChat server so /.well-known/matrix/client returns origin root (no /chat)
    const proxyScriptB64 = Buffer.from(
      buildStandaloneServerJs(installDir, '/chat/', matrixPort),
      'utf8'
    ).toString('base64');
    await sshPool
      .exec(
        deviceId,
        [
          `if [ -f ${shellQuote(STANDALONE_UNIT)} ]; then`,
          `  echo ${shellQuote(proxyScriptB64)} | base64 -d > ${shellQuote(STANDALONE_SCRIPT)}`,
          `  systemctl restart ${STANDALONE_SERVICE} 2>/dev/null || true`,
          'fi',
        ].join('\n'),
        20000
      )
      .catch(() => null);

    const py = [
      'import json, os',
      `p = ${JSON.stringify(`${installDir}/config.json`)}`,
      'd = json.load(open(p)) if os.path.exists(p) else {}',
      `d["defaultHomeserver"] = ${JSON.stringify(homeserverUrl)}`,
      `d["presetHomeserver"] = ${JSON.stringify(lockPreset ? homeserverUrl : '')}`,
      'open(p, "w").write(json.dumps(d, indent=2) + "\\n")',
      'print("POINTED_OK")',
    ].join('\n');
    const pyB64 = Buffer.from(py, 'utf8').toString('base64');
    const cmd = `echo ${shellQuote(pyB64)} | base64 -d | python3 -`;
    const out = await sshPool.exec(deviceId, cmd, 12000);
    if (out.code !== 0 || !out.stdout.includes('POINTED_OK')) {
      throw new Error(out.stderr.trim() || out.stdout.trim() || 'Gagal mengarahkan config.json FluffyChat.');
    }

    const tsResult = await syncTailscaleMatrixFunnel(deviceId, fcPort, matrixPort, homeserverUrl);
    res.json({
      ok: true,
      homeserverUrl,
      output: `FluffyChat diarahkan ke ${homeserverUrl}${lockPreset ? ' (dikunci)' : ''}.${tsResult.detail} Refresh browser untuk melihat perubahan.`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengarahkan FluffyChat' });
  }
});

router.delete('/:id/plugins/fluffychat/matrix/uninstall', async (req, res) => {
  const deviceId = req.params.id;
  const removeData = Boolean(req.body?.removeData);
  try {
    const cmd = [
      `systemctl stop ${MATRIX_SERVICE} 2>/dev/null || true`,
      `systemctl disable ${MATRIX_SERVICE} 2>/dev/null || true`,
      `rm -f ${shellQuote(MATRIX_UNIT)} ${shellQuote(MATRIX_BIN)}`,
      removeData ? `rm -rf ${shellQuote(MATRIX_DATA_DIR)} ${shellQuote(MATRIX_ETC_DIR)}` : 'true',
      'systemctl daemon-reload 2>/dev/null || true',
      'echo "REMOVED_OK"',
    ].join('\n');
    await sshPool.exec(deviceId, cmd, 25000);
    res.json({
      ok: true,
      output: removeData
        ? 'Server Matrix (Continuwuity) dan seluruh database chat telah dihapus.'
        : 'Server Matrix dihapus (database /var/lib/conduwuit tetap disimpan).',
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menghapus server Matrix' });
  }
});

// =========================================================================
// 9b) Matrix User Management (via Continuwuity maintenance --execute CLI)
// =========================================================================
function assertValidMatrixLocalpart(raw: unknown): string {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .split(':')[0];
  if (!/^[a-z0-9._=-]{1,64}$/.test(s)) {
    throw new Error('Username hanya boleh huruf kecil, angka, titik, _, -, = (1–64 karakter).');
  }
  return s;
}

function assertValidMatrixPassword(raw: unknown): string {
  const s = String(raw ?? '');
  if (s.length < 6 || s.length > 128) {
    throw new Error('Password harus 6–128 karakter.');
  }
  if (/[\r\n\0\s"']/.test(s)) {
    throw new Error('Password tidak boleh mengandung spasi, tanda kutip, atau newline.');
  }
  return s;
}

async function readMatrixServerConfig(deviceId: string) {
  const out = await sshPool.exec(deviceId, `cat ${shellQuote(MATRIX_CONFIG)} 2>/dev/null || true`, 10000);
  if (!out.stdout.trim()) {
    throw new Error('Server Matrix (Continuwuity) belum terpasang.');
  }
  return parseConduwuitToml(out.stdout);
}

function parseMatrixUsers(raw: string, serverName: string): string[] {
  const seen = new Set<string>();
  const users: string[] = [];
  const re = new RegExp(`@[a-z0-9._=-]+:${serverName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'gi');
  for (const m of raw.matchAll(re)) {
    const id = m[0];
    if (!seen.has(id)) {
      seen.add(id);
      users.push(id);
    }
  }
  return users;
}

async function runConduwuitAdmin(deviceId: string, adminCmds: string[]): Promise<string[]> {
  const execLines = adminCmds.map((c, idx) =>
    [
      `echo "===ADMIN_OUT_${idx}==="`,
      `timeout 15 ${shellQuote(MATRIX_BIN)} -c ${shellQuote(MATRIX_CONFIG)} --maintenance --execute ${shellQuote(c)} </dev/null 2>&1 || true`,
      `echo "===ADMIN_END_${idx}==="`,
    ].join('\n')
  );
  const cmd = [
    'set -e',
    `if [ ! -x ${shellQuote(MATRIX_BIN)} ]; then echo "ERROR:NO_BIN"; exit 1; fi`,
    'exec 9>/var/lock/mylight-conduwuit-admin.lock',
    'flock -w 30 9 || { echo "ERROR:LOCK_BUSY"; exit 1; }',
    'WAS_ACTIVE=0',
    `if systemctl is-active --quiet ${MATRIX_SERVICE} 2>/dev/null || pgrep -x conduwuit >/dev/null 2>&1; then WAS_ACTIVE=1; fi`,
    `cleanup() { if [ "$WAS_ACTIVE" = "1" ]; then systemctl start ${MATRIX_SERVICE} 2>/dev/null || true; fi; }`,
    'trap cleanup EXIT',
    'if [ "$WAS_ACTIVE" = "1" ]; then',
    `  timeout 12 systemctl stop ${MATRIX_SERVICE} 2>/dev/null || true`,
    '  for i in $(seq 1 10); do pgrep -x conduwuit >/dev/null 2>&1 || break; sleep 1; done',
    '  if pgrep -x conduwuit >/dev/null 2>&1; then pkill -9 -x conduwuit 2>/dev/null || true; sleep 1; fi',
    'fi',
    ...execLines,
    'cleanup',
    'WAS_ACTIVE=0',
  ].join('\n');
  const out = await sshPool.exec(deviceId, cmd, 55000);
  if (out.stdout.includes('ERROR:NO_BIN')) {
    throw new Error('Binary /usr/local/bin/conduwuit tidak ditemukan.');
  }
  if (out.stdout.includes('ERROR:LOCK_BUSY')) {
    throw new Error('Operasi admin Matrix lain sedang berjalan. Coba beberapa detik lagi.');
  }
  return adminCmds.map((_, idx) => {
    const re = new RegExp(`===ADMIN_OUT_${idx}===\\r?\\n([\\s\\S]*?)===ADMIN_END_${idx}===`);
    const m = out.stdout.match(re);
    return (m ? m[1] : '')
      .replace(/\u001b\[[0-9;]*m/g, '')
      .trim();
  });
}

router.get('/:id/plugins/fluffychat/matrix/users', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cfg = await readMatrixServerConfig(deviceId);
    const [raw] = await runConduwuitAdmin(deviceId, ['users list']);
    res.json({
      serverName: cfg.serverName,
      users: parseMatrixUsers(raw, cfg.serverName),
      raw,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memuat daftar pengguna Matrix' });
  }
});

router.post('/:id/plugins/fluffychat/matrix/users', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cfg = await readMatrixServerConfig(deviceId);
    const username = assertValidMatrixLocalpart(req.body?.username);
    const password = assertValidMatrixPassword(req.body?.password);
    const [createRaw, listRaw] = await runConduwuitAdmin(deviceId, [
      `users create-user ${username} ${password}`,
      'users list',
    ]);
    if (/error|failed|already|invalid/i.test(createRaw) && !/created|success/i.test(createRaw)) {
      throw new Error(createRaw || 'Gagal membuat akun Matrix.');
    }
    res.json({
      ok: true,
      userId: `@${username}:${cfg.serverName}`,
      users: parseMatrixUsers(listRaw, cfg.serverName),
      output: createRaw || `Akun @${username}:${cfg.serverName} berhasil dibuat.`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuat akun Matrix' });
  }
});

router.post('/:id/plugins/fluffychat/matrix/users/reset-password', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cfg = await readMatrixServerConfig(deviceId);
    const username = assertValidMatrixLocalpart(req.body?.username);
    const password = req.body?.password ? assertValidMatrixPassword(req.body.password) : '';
    const adminCmd = password
      ? `users reset-password ${username} ${password}`
      : `users reset-password ${username}`;
    const [raw] = await runConduwuitAdmin(deviceId, [adminCmd]);
    res.json({
      ok: true,
      userId: `@${username}:${cfg.serverName}`,
      output: raw || `Password untuk @${username}:${cfg.serverName} telah di-reset.`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mereset password pengguna' });
  }
});

router.post('/:id/plugins/fluffychat/matrix/users/deactivate', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cfg = await readMatrixServerConfig(deviceId);
    const username = assertValidMatrixLocalpart(req.body?.username);
    const [deactRaw, listRaw] = await runConduwuitAdmin(deviceId, [
      `users deactivate @${username}:${cfg.serverName}`,
      'users list',
    ]);
    res.json({
      ok: true,
      userId: `@${username}:${cfg.serverName}`,
      users: parseMatrixUsers(listRaw, cfg.serverName),
      output: deactRaw || `Akun @${username}:${cfg.serverName} dinonaktifkan.`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menonaktifkan pengguna' });
  }
});

// =========================================================================
// 10) Scheduled & Manual Backup / Restore (RocksDB-safe snapshot + retention)
// =========================================================================
function buildBackupScript(installDir: string, keepCount: number): string {
  const safeKeep = Math.max(1, Math.min(60, Math.floor(keepCount) || 7));
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `BACKUP_DIR=${shellQuote(BACKUP_DIR)}`,
    `KEEP=${safeKeep}`,
    `FC_DIR=${shellQuote(installDir)}`,
    'mkdir -p "$BACKUP_DIR"',
    'TS=$(date +%Y%m%d-%H%M%S)',
    'OUT="$BACKUP_DIR/fluffychat-${TS}.tar.gz"',
    'WAS_ACTIVE=0',
    'if systemctl is-active --quiet conduwuit.service 2>/dev/null; then WAS_ACTIVE=1; fi',
    'cleanup() { if [ "$WAS_ACTIVE" = "1" ]; then systemctl start conduwuit.service 2>/dev/null || true; fi; }',
    'trap cleanup EXIT',
    'if [ "$WAS_ACTIVE" = "1" ]; then systemctl stop conduwuit.service 2>/dev/null || true; sleep 1; fi',
    'TARGETS=()',
    'if [ -d /var/lib/conduwuit ]; then TARGETS+=("var/lib/conduwuit"); fi',
    'if [ -f /etc/conduwuit/conduwuit.toml ]; then TARGETS+=("etc/conduwuit/conduwuit.toml"); fi',
    'FC_REL="${FC_DIR#/}/config.json"',
    'if [ -f "$FC_DIR/config.json" ]; then TARGETS+=("$FC_REL"); fi',
    'if [ ${#TARGETS[@]} -eq 0 ]; then echo "ERROR:NOTHING_TO_BACKUP"; exit 1; fi',
    'tar -czf "$OUT" -C / "${TARGETS[@]}"',
    'chmod 600 "$OUT"',
    'cleanup',
    'WAS_ACTIVE=0',
    '# Prune old backups beyond KEEP',
    'ls -1t "$BACKUP_DIR"/fluffychat-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f',
    'echo "BACKUP_OK:$OUT"',
    '',
  ].join('\n');
}

function assertValidBackupFilename(name: string): string {
  const clean = name.trim();
  if (!/^fluffychat-[0-9]{8}-[0-9]{6}\.tar\.gz$/.test(clean)) {
    throw new Error('Nama file backup tidak valid.');
  }
  return clean;
}

router.get('/:id/plugins/fluffychat/backups', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cmd = [
      'echo "===CRON==="',
      `if [ -f ${shellQuote(BACKUP_CRON)} ]; then cat ${shellQuote(BACKUP_CRON)}; fi`,
      'echo "===KEEP==="',
      `if [ -f ${shellQuote(BACKUP_SCRIPT)} ]; then grep -E "^KEEP=" ${shellQuote(BACKUP_SCRIPT)} | cut -d= -f2 || echo 7; else echo 7; fi`,
      'echo "===FILES==="',
      `if [ -d ${shellQuote(BACKUP_DIR)} ]; then ls -1t --full-time ${shellQuote(BACKUP_DIR)}/fluffychat-*.tar.gz 2>/dev/null | awk '{print $9"|"$5"|"$6"T"$7}' || true; fi`,
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 15000);
    const cronText = extractSection(out.stdout, 'CRON');
    let schedule: 'off' | 'daily' | 'weekly' = 'off';
    let hour = 3;
    const cronLine = cronText.split(/\r?\n/).find((l) => l.includes('mylight-fluffychat-backup.sh'));
    if (cronLine) {
      const parts = cronLine.trim().split(/\s+/);
      const hr = Number(parts[1]);
      if (Number.isInteger(hr) && hr >= 0 && hr <= 23) hour = hr;
      schedule = parts[4] === '0' ? 'weekly' : 'daily';
    }
    const keepCount = Number(extractSection(out.stdout, 'KEEP')) || 7;
    const items = extractSection(out.stdout, 'FILES')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [fullPath, size, ts] = line.split('|');
        const filename = (fullPath || '').split('/').pop() || '';
        return {
          filename,
          sizeBytes: Number(size) || 0,
          createdAt: ts ? ts.replace(/\.\d+/, '') : '',
        };
      })
      .filter((x) => x.filename);
    const totalBytes = items.reduce((acc, i) => acc + i.sizeBytes, 0);
    res.json({
      backupDir: BACKUP_DIR,
      schedule,
      hour,
      keepCount,
      totalBytes,
      items,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca daftar backup FluffyChat',
    });
  }
});

router.put('/:id/plugins/fluffychat/backups/schedule', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const installDir = getInstallDir(deviceId);
    const schedule = String(req.body?.schedule || 'off').trim();
    const hour = Math.max(0, Math.min(23, Math.floor(Number(req.body?.hour ?? 3))));
    const keepCount = Math.max(1, Math.min(60, Math.floor(Number(req.body?.keepCount ?? 7))));
    if (!['off', 'daily', 'weekly'].includes(schedule)) {
      res.status(400).json({ error: 'Jadwal harus off, daily, atau weekly.' });
      return;
    }

    const scriptB64 = Buffer.from(buildBackupScript(installDir, keepCount), 'utf8').toString('base64');
    const cronContent =
      schedule === 'off'
        ? ''
        : `# Managed by MyLight Panel — FluffyChat Backup\n0 ${hour} * * ${
            schedule === 'weekly' ? '0' : '*'
          } root sh -c '${BACKUP_SCRIPT} >> /var/log/mylight-fluffychat-backup.log 2>&1; [ $(wc -c < /var/log/mylight-fluffychat-backup.log 2>/dev/null || echo 0) -gt 262144 ] && tail -n 200 /var/log/mylight-fluffychat-backup.log > /var/log/mylight-fluffychat-backup.log.tmp && mv -f /var/log/mylight-fluffychat-backup.log.tmp /var/log/mylight-fluffychat-backup.log || true'\n`;
    const cronB64 = Buffer.from(cronContent, 'utf8').toString('base64');

    const cmd = [
      'set -e',
      `mkdir -p ${shellQuote(BACKUP_DIR)}`,
      `echo ${shellQuote(scriptB64)} | base64 -d > ${shellQuote(BACKUP_SCRIPT)}`,
      `chmod 750 ${shellQuote(BACKUP_SCRIPT)}`,
      schedule === 'off'
        ? `rm -f ${shellQuote(BACKUP_CRON)}`
        : `echo ${shellQuote(cronB64)} | base64 -d > ${shellQuote(BACKUP_CRON)}; chmod 644 ${shellQuote(BACKUP_CRON)}`,
      'echo "SCHEDULE_OK"',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 15000);
    if (out.code !== 0 || !out.stdout.includes('SCHEDULE_OK')) {
      throw new Error(out.stderr.trim() || out.stdout.trim() || 'Gagal menyimpan jadwal backup.');
    }

    res.json({
      ok: true,
      output:
        schedule === 'off'
          ? 'Jadwal backup rutin FluffyChat dimatikan.'
          : `Jadwal backup ${schedule === 'weekly' ? 'mingguan (Minggu)' : 'harian'} jam ${String(hour).padStart(2, '0')}:00 aktif (simpan ${keepCount} terbaru).`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan jadwal backup' });
  }
});

router.post('/:id/plugins/fluffychat/backups/run', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const installDir = getInstallDir(deviceId);
    const keepCount = Math.max(1, Math.min(60, Math.floor(Number(req.body?.keepCount ?? 7))));
    const scriptB64 = Buffer.from(buildBackupScript(installDir, keepCount), 'utf8').toString('base64');
    const cmd = [
      'set -e',
      `if [ ! -f ${shellQuote(BACKUP_SCRIPT)} ]; then`,
      `  echo ${shellQuote(scriptB64)} | base64 -d > ${shellQuote(BACKUP_SCRIPT)}`,
      `  chmod 750 ${shellQuote(BACKUP_SCRIPT)}`,
      'fi',
      `bash ${shellQuote(BACKUP_SCRIPT)} 2>&1`,
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 120000);
    if (out.code !== 0 || !out.stdout.includes('BACKUP_OK:')) {
      throw new Error(out.stderr.trim() || out.stdout.trim() || 'Gagal menjalankan backup FluffyChat.');
    }
    const fileMatch = out.stdout.match(/BACKUP_OK:(.+)/);
    res.json({
      ok: true,
      output: `Backup berhasil dibuat: ${fileMatch?.[1]?.trim() || BACKUP_DIR}`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuat backup FluffyChat' });
  }
});

router.delete('/:id/plugins/fluffychat/backups/:filename', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const filename = assertValidBackupFilename(req.params.filename);
    await sshPool.exec(deviceId, `rm -f ${shellQuote(`${BACKUP_DIR}/${filename}`)}`, 10000);
    res.json({ ok: true, output: `Backup ${filename} dihapus.` });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menghapus file backup' });
  }
});

router.post('/:id/plugins/fluffychat/backups/:filename/restore', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const filename = assertValidBackupFilename(req.params.filename);
    const fullPath = `${BACKUP_DIR}/${filename}`;
    const cmd = [
      'set -e',
      `if [ ! -f ${shellQuote(fullPath)} ]; then echo "ERROR:NOT_FOUND"; exit 1; fi`,
      'WAS_ACTIVE=0',
      'if systemctl is-active --quiet conduwuit.service 2>/dev/null; then WAS_ACTIVE=1; fi',
      'cleanup() { if [ "$WAS_ACTIVE" = "1" ]; then systemctl start conduwuit.service 2>/dev/null || true; fi; }',
      'trap cleanup EXIT',
      'if [ "$WAS_ACTIVE" = "1" ]; then systemctl stop conduwuit.service 2>/dev/null || true; sleep 1; fi',
      `tar -xzf ${shellQuote(fullPath)} -C /`,
      'cleanup',
      'WAS_ACTIVE=0',
      'echo "RESTORE_OK"',
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 120000);
    if (out.code !== 0 || !out.stdout.includes('RESTORE_OK')) {
      throw new Error(out.stderr.trim() || out.stdout.trim() || 'Gagal memulihkan backup.');
    }
    res.json({ ok: true, output: `Backup ${filename} berhasil dipulihkan.` });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memulihkan backup' });
  }
});

export default router;
