import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { IncomingMessage } from 'http';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { getEffectiveBasePath, withBasePath } from './utils/basePath';
import { DATA_DIR, getSigningKey } from './utils/crypto';

export const AUTH_FILE_PATH = path.join(DATA_DIR, 'auth.json');
const SESSION_COOKIE = 'mylight_session';
const GATE_COOKIE = 'mylight_gate';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60; // 7 days
const GATE_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
const DEFAULT_USER = 'admin';
const DEFAULT_PASSWORD = 'admin123';

const GATE_CODE_REGEX = /^[a-zA-Z0-9_-]{3,48}$/;
const RESERVED_GATE_CODES = new Set([
  'api',
  'ws',
  'assets',
  'static',
  'favicon',
  'robots',
  'index',
  'login',
  'health',
]);

interface StoredAuthConfig {
  username?: string;
  passwordHash?: string; // scrypt:<saltB64>:<hashB64>
  gateEnabled?: boolean;
  gateCode?: string;
  tokenVersion?: number;
  updatedAt?: string;
}

// Lightweight per-IP failed login tracker (avoids brute forcing when exposed)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const MAX_FAILED_ATTEMPTS = 10;
const LOCKOUT_WINDOW_MS = 5 * 60 * 1000;

let cachedConfig: StoredAuthConfig | null = null;
let cachedMtimeMs = -1;

export function loadAuthConfig(): StoredAuthConfig {
  try {
    if (!fs.existsSync(AUTH_FILE_PATH)) {
      cachedConfig = {};
      cachedMtimeMs = -1;
      return cachedConfig;
    }
    const stat = fs.statSync(AUTH_FILE_PATH);
    if (cachedConfig && cachedMtimeMs === stat.mtimeMs) {
      return cachedConfig;
    }
    const raw = fs.readFileSync(AUTH_FILE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    const nextCfg: StoredAuthConfig = parsed && typeof parsed === 'object' ? (parsed as StoredAuthConfig) : {};
    cachedConfig = nextCfg;
    cachedMtimeMs = stat.mtimeMs;
    return nextCfg;
  } catch {
    return cachedConfig || {};
  }
}

export function saveAuthConfig(next: StoredAuthConfig): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
  const payload: StoredAuthConfig = {
    ...next,
    updatedAt: new Date().toISOString(),
  };
  const tmpPath = `${AUTH_FILE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, AUTH_FILE_PATH);
  try {
    cachedMtimeMs = fs.statSync(AUTH_FILE_PATH).mtimeMs;
  } catch {
    cachedMtimeMs = -1;
  }
  cachedConfig = payload;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64);
  return `scrypt:${salt.toString('base64')}:${derived.toString('base64')}`;
}

function verifyPasswordHash(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'base64');
  const expected = Buffer.from(parts[2], 'base64');
  if (salt.length < 8 || expected.length !== 64) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(actual, expected);
}

function sha256(input: string): Buffer {
  return crypto.createHash('sha256').update(input, 'utf8').digest();
}

function safeEqualString(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function getEnvPassword(): string {
  return (process.env.MYLIGHT_PASSWORD || process.env.STBPANEL_PASSWORD || '').trim();
}

function getEnvGateCode(): string {
  return (process.env.MYLIGHT_GATE_CODE || process.env.MYLIGHT_ENTRY_PATH || '')
    .trim()
    .replace(/^\/+|\/+$/g, '');
}

export function getTokenVersion(): number {
  const cfg = loadAuthConfig();
  return typeof cfg.tokenVersion === 'number' && Number.isFinite(cfg.tokenVersion)
    ? cfg.tokenVersion
    : 1;
}

export function isAuthEnabled(): boolean {
  return true;
}

export function isUsingDefaultPassword(): boolean {
  const cfg = loadAuthConfig();
  if (cfg.passwordHash) return false;
  return !getEnvPassword();
}

export function getConfiguredUser(): string {
  const cfg = loadAuthConfig();
  if (cfg.username && cfg.username.trim()) return cfg.username.trim();
  return (process.env.MYLIGHT_USER || process.env.STBPANEL_USER || DEFAULT_USER).trim() || DEFAULT_USER;
}

function verifyPassword(password: string): boolean {
  const cfg = loadAuthConfig();
  if (cfg.passwordHash) {
    return verifyPasswordHash(password, cfg.passwordHash);
  }
  const configuredPass = getEnvPassword() || DEFAULT_PASSWORD;
  return safeEqualString(password, configuredPass);
}

export function getActiveGateCode(): string {
  const cfg = loadAuthConfig();
  if (typeof cfg.gateEnabled === 'boolean') {
    if (!cfg.gateEnabled) return '';
    return String(cfg.gateCode || '')
      .trim()
      .replace(/^\/+|\/+$/g, '');
  }
  return getEnvGateCode();
}

export function isGateEnabled(): boolean {
  return Boolean(getActiveGateCode());
}

export function generateRandomGateCode(length = 10): string {
  const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

export function ensureAutoGateIfEnabled(): { created: boolean; gateCode: string } {
  const existing = getActiveGateCode();
  if (existing) {
    return { created: false, gateCode: existing };
  }
  const cfg = loadAuthConfig();
  if (cfg.gateEnabled === false) {
    return { created: false, gateCode: '' };
  }
  if (process.env.MYLIGHT_AUTO_GATE !== '1') {
    return { created: false, gateCode: '' };
  }
  const generated = generateRandomGateCode(10);
  saveAuthConfig({
    ...cfg,
    gateEnabled: true,
    gateCode: generated,
  });
  return { created: true, gateCode: generated };
}

export function validateUsername(
  raw: string
): { ok: true; username: string } | { ok: false; error: string } {
  const cleaned = raw.trim();
  if (cleaned.length < 3 || cleaned.length > 40 || !/^[a-zA-Z0-9._-]+$/.test(cleaned)) {
    return {
      ok: false,
      error: 'Username minimal 3 karakter (hanya huruf, angka, titik, underscore, atau tanda hubung).',
    };
  }
  return { ok: true, username: cleaned };
}

export function validateGateCode(raw: string): { ok: true; code: string } | { ok: false; error: string } {
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, '');
  if (!GATE_CODE_REGEX.test(cleaned)) {
    return {
      ok: false,
      error: 'Kode gerbang hanya boleh huruf, angka, tanda hubung (-), atau garis bawah (_), panjang 3–48 karakter.',
    };
  }
  if (RESERVED_GATE_CODES.has(cleaned.toLowerCase())) {
    return {
      ok: false,
      error: `Kode "${cleaned}" dicadangkan oleh sistem. Gunakan kode lain.`,
    };
  }
  return { ok: true, code: cleaned };
}

function signPayload(payloadB64: string): string {
  return crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64, 'utf8')
    .digest('base64url');
}

function createSignedToken(payloadObj: Record<string, unknown>): string {
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

function verifySignedToken(token: string | undefined | null): Record<string, unknown> | null {
  if (!token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = signPayload(payloadB64);
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function createSessionToken(username: string): string {
  return createSignedToken({
    t: 'sess',
    u: username,
    v: getTokenVersion(),
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
  });
}

function verifySessionToken(token: string | undefined | null): { u: string; exp: number } | null {
  const parsed = verifySignedToken(token);
  if (!parsed || parsed.t !== 'sess') return null;
  if (typeof parsed.u !== 'string' || typeof parsed.exp !== 'number') return null;
  const ver = typeof parsed.v === 'number' ? parsed.v : 1;
  if (ver !== getTokenVersion()) return null;
  return { u: parsed.u, exp: parsed.exp };
}

function createGateToken(gateCode: string): string {
  return createSignedToken({
    t: 'gate',
    g: sha256(gateCode).toString('base64url'),
    exp: Math.floor(Date.now() / 1000) + GATE_TTL_SEC,
  });
}

export function hasValidGateCookie(req: IncomingMessage): boolean {
  const activeCode = getActiveGateCode();
  if (!activeCode) return true;
  const cookies = parseCookies(req.headers.cookie);
  const parsed = verifySignedToken(cookies[GATE_COOKIE]);
  if (!parsed || parsed.t !== 'gate' || typeof parsed.g !== 'string') return false;
  const expectedHash = sha256(activeCode).toString('base64url');
  return safeEqualString(parsed.g, expectedHash);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  if (!header) return map;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      map[key] = decodeURIComponent(val);
    } catch {
      map[key] = val;
    }
  }
  return map;
}

function extractSessionToken(req: IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim() || null;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE] || null;
}

export function isRequestAuthenticated(req: IncomingMessage): boolean {
  if (!isAuthEnabled()) {
    return hasValidGateCookie(req);
  }
  const token = extractSessionToken(req);
  return verifySessionToken(token) !== null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (isRequestAuthenticated(req)) {
    next();
    return;
  }
  res.status(401).json({ error: 'Sesi belum login atau sudah kedaluwarsa.', code: 'UNAUTHORIZED' });
}

function isSecureRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return req.secure || proto === 'https';
}

function appendCookie(res: Response, cookieStr: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', [cookieStr]);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieStr]);
  }
}

function getCookiePath(req: Request): string {
  return getEffectiveBasePath(req) || '/';
}

export function setGateCookie(req: Request, res: Response, gateCode: string): void {
  const secureFlag = isSecureRequest(req) ? '; Secure' : '';
  const cookiePath = getCookiePath(req);
  const token = createGateToken(gateCode);
  appendCookie(
    res,
    `${GATE_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=${cookiePath}; Max-Age=${GATE_TTL_SEC}${secureFlag}`
  );
}

function clearGateCookie(req: Request, res: Response): void {
  const secureFlag = isSecureRequest(req) ? '; Secure' : '';
  const cookiePath = getCookiePath(req);
  appendCookie(
    res,
    `${GATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=${cookiePath}; Max-Age=0${secureFlag}`
  );
}

function setSessionCookie(req: Request, res: Response, username: string): void {
  const secureFlag = isSecureRequest(req) ? '; Secure' : '';
  const cookiePath = getCookiePath(req);
  const token = createSessionToken(username);
  appendCookie(
    res,
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=${cookiePath}; Max-Age=${SESSION_TTL_SEC}${secureFlag}`
  );
}

function clearSessionCookie(req: Request, res: Response): void {
  const secureFlag = isSecureRequest(req) ? '; Secure' : '';
  const cookiePath = getCookiePath(req);
  appendCookie(
    res,
    `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=${cookiePath}; Max-Age=0${secureFlag}`
  );
}

export function handleGateEntry(req: Request, res: Response, next: NextFunction): void {
  const activeCode = getActiveGateCode();
  if (!activeCode) {
    next();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    next();
    return;
  }
  const normalizedPath = req.path.replace(/^\/+|\/+$/g, '');
  if (normalizedPath && safeEqualString(normalizedPath, activeCode)) {
    setGateCookie(req, res, activeCode);
    res.redirect(302, withBasePath(getEffectiveBasePath(req), '/'));
    return;
  }
  next();
}

export function requireGateForFrontend(req: Request, res: Response, next: NextFunction): void {
  if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
    next();
    return;
  }
  if (!isGateEnabled()) {
    next();
    return;
  }
  if (hasValidGateCookie(req) || (isAuthEnabled() && verifySessionToken(extractSessionToken(req)) !== null)) {
    next();
    return;
  }
  res
    .status(404)
    .type('html')
    .send(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>404 Not Found</title></head><body style="font-family:sans-serif;text-align:center;margin-top:15vh;color:#64748b"><h1>404 Not Found</h1></body></html>'
    );
}

export const authRouter = Router();

authRouter.get('/status', (req, res) => {
  const gateEnabled = isGateEnabled();
  const gateOk = hasValidGateCookie(req);
  const enabled = isAuthEnabled();
  const session = enabled ? verifySessionToken(extractSessionToken(req)) : null;

  if (gateEnabled && !gateOk && !session) {
    res.json({
      enabled,
      authenticated: false,
      user: null,
      gateEnabled: true,
      gatePassed: false,
    });
    return;
  }

  if (!enabled) {
    res.json({
      enabled: false,
      authenticated: true,
      user: null,
      gateEnabled,
      gatePassed: gateOk,
    });
    return;
  }

  res.json({
    enabled: true,
    authenticated: session !== null,
    user: session?.u || null,
    gateEnabled,
    gatePassed: gateOk || session !== null,
  });
});

authRouter.post('/login', (req, res) => {
  if (isGateEnabled() && !hasValidGateCookie(req)) {
    res.status(403).json({
      error: 'Akses ditolak. Silakan masuk melalui link gerbang akses yang benar.',
    });
    return;
  }

  if (!isAuthEnabled()) {
    res.json({ ok: true, enabled: false, user: null });
    return;
  }

  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (entry && entry.resetAt > now && entry.count >= MAX_FAILED_ATTEMPTS) {
    const waitMin = Math.ceil((entry.resetAt - now) / 60000);
    res.status(429).json({
      error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${waitMin} menit.`,
    });
    return;
  }

  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const configuredUser = getConfiguredUser();
  const userOk = safeEqualString(username, configuredUser);
  const passOk = verifyPassword(password);

  if (!userOk || !passOk) {
    const nextCount = entry && entry.resetAt > now ? entry.count + 1 : 1;
    loginAttempts.set(ip, { count: nextCount, resetAt: now + LOCKOUT_WINDOW_MS });
    res.status(401).json({ error: 'Username atau password salah.' });
    return;
  }

  loginAttempts.delete(ip);
  setSessionCookie(req, res, configuredUser);
  res.json({ ok: true, enabled: true, user: configuredUser });
});

authRouter.post('/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

// Protected security configuration endpoints
authRouter.get('/security', requireAuth, (_req, res) => {
  const cfg = loadAuthConfig();
  const activeGate = getActiveGateCode();
  res.json({
    authEnabled: isAuthEnabled(),
    username: getConfiguredUser(),
    hasCustomPassword: Boolean(cfg.passwordHash),
    gateEnabled: Boolean(activeGate),
    gateCode: activeGate,
    updatedAt: cfg.updatedAt || null,
  });
});

authRouter.post('/change-password', requireAuth, (req, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  const rawUser = req.body?.newUsername;
  const newUsername =
    typeof rawUser === 'string' && rawUser.trim() ? rawUser.trim() : getConfiguredUser();

  if (isAuthEnabled() && !verifyPassword(currentPassword)) {
    res.status(400).json({ error: 'Password saat ini salah.' });
    return;
  }

  const userCheck = validateUsername(newUsername);
  if (!userCheck.ok) {
    res.status(400).json({ error: userCheck.error });
    return;
  }
  const validatedUser = userCheck.username;

  if (newPassword.length < 6) {
    res.status(400).json({ error: 'Password baru minimal 6 karakter.' });
    return;
  }

  const cur = loadAuthConfig();
  const nextVersion = getTokenVersion() + 1;
  saveAuthConfig({
    ...cur,
    username: validatedUser,
    passwordHash: hashPassword(newPassword),
    tokenVersion: nextVersion,
  });

  // Issue fresh cookies so the current browser stays logged in while old sessions are invalidated
  setSessionCookie(req, res, validatedUser);
  const activeGate = getActiveGateCode();
  if (activeGate) {
    setGateCookie(req, res, activeGate);
  }

  res.json({
    ok: true,
    authEnabled: true,
    username: validatedUser,
    message: 'Username & password login berhasil diperbarui. Sesi lama di perangkat lain otomatis keluar.',
  });
});

authRouter.put('/gate', requireAuth, (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const rawCode = String(req.body?.gateCode || '');
  const cur = loadAuthConfig();

  if (!enabled) {
    saveAuthConfig({
      ...cur,
      gateEnabled: false,
      gateCode: '',
    });
    clearGateCookie(req, res);
    res.json({
      ok: true,
      gateEnabled: false,
      gateCode: '',
      message: 'Kode gerbang akses dinonaktifkan. Panel kini bisa diakses langsung lewat /.',
    });
    return;
  }

  const check = validateGateCode(rawCode);
  if (!check.ok) {
    res.status(400).json({ error: check.error });
    return;
  }

  saveAuthConfig({
    ...cur,
    gateEnabled: true,
    gateCode: check.code,
  });

  // Give the current browser immediate access to the new gate code so admin isn't locked out
  setGateCookie(req, res, check.code);

  res.json({
    ok: true,
    gateEnabled: true,
    gateCode: check.code,
    message: `Kode gerbang akses disimpan! Link masuk baru: /${check.code}`,
  });
});
