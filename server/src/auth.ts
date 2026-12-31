import crypto from 'crypto';
import type { IncomingMessage } from 'http';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { getSigningKey } from './utils/crypto';

const COOKIE_NAME = 'mylight_session';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60; // 7 days

// Lightweight per-IP failed login tracker (avoids brute forcing when exposed)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const MAX_FAILED_ATTEMPTS = 10;
const LOCKOUT_WINDOW_MS = 5 * 60 * 1000;

export function isAuthEnabled(): boolean {
  return Boolean((process.env.MYLIGHT_PASSWORD || process.env.STBPANEL_PASSWORD || '').trim());
}

function getConfiguredUser(): string {
  return (process.env.MYLIGHT_USER || process.env.STBPANEL_USER || 'admin').trim() || 'admin';
}

function getConfiguredPassword(): string {
  return (process.env.MYLIGHT_PASSWORD || process.env.STBPANEL_PASSWORD || '').trim();
}

function sha256(input: string): Buffer {
  return crypto.createHash('sha256').update(input, 'utf8').digest();
}

function safeEqualString(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function signPayload(payloadB64: string): string {
  return crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64, 'utf8')
    .digest('base64url');
}

function createSessionToken(username: string): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const payload = JSON.stringify({ u: username, exp });
  const payloadB64 = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = signPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token: string | undefined | null): { u: string; exp: number } | null {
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
    if (!parsed || typeof parsed.u !== 'string' || typeof parsed.exp !== 'number') return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { u: parsed.u, exp: parsed.exp };
  } catch {
    return null;
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  if (!header) return map;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    map[key] = decodeURIComponent(val);
  }
  return map;
}

function extractToken(req: IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim() || null;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[COOKIE_NAME] || null;
}

export function isRequestAuthenticated(req: IncomingMessage): boolean {
  if (!isAuthEnabled()) return true;
  const token = extractToken(req);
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
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || proto === 'https';
}

export const authRouter = Router();

authRouter.get('/status', (req, res) => {
  const enabled = isAuthEnabled();
  if (!enabled) {
    res.json({ enabled: false, authenticated: true, user: null });
    return;
  }
  const session = verifySessionToken(extractToken(req));
  res.json({
    enabled: true,
    authenticated: session !== null,
    user: session?.u || null,
  });
});

authRouter.post('/login', (req, res) => {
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
  const userOk = safeEqualString(username, getConfiguredUser());
  const passOk = safeEqualString(password, getConfiguredPassword());

  if (!userOk || !passOk) {
    const nextCount = entry && entry.resetAt > now ? entry.count + 1 : 1;
    loginAttempts.set(ip, { count: nextCount, resetAt: now + LOCKOUT_WINDOW_MS });
    res.status(401).json({ error: 'Username atau password salah.' });
    return;
  }

  loginAttempts.delete(ip);
  const token = createSessionToken(getConfiguredUser());
  const secureFlag = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SEC}${secureFlag}`
  );
  res.json({ ok: true, enabled: true, user: getConfiguredUser() });
});

authRouter.post('/logout', (req, res) => {
  const secureFlag = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`
  );
  res.json({ ok: true });
});
