import type { IncomingMessage } from 'http';

const SEGMENT_REGEX = /^[a-zA-Z0-9._-]+$/;

/**
 * Normalize a subpath prefix such as "panel", "/panel/", or "/apps/panel".
 * Returns "" for root/empty, or a leading-slash path without trailing slash (e.g. "/panel").
 * Rejects invalid characters and dot segments ("." / "..").
 */
export function normalizeBasePath(raw?: string | null): string {
  if (!raw) return '';
  const cleaned = String(raw).trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';

  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0) return '';

  for (const seg of segments) {
    if (seg === '.' || seg === '..' || !SEGMENT_REGEX.test(seg)) {
      return '';
    }
  }

  return `/${segments.join('/')}`;
}

export function getConfiguredBasePathRaw(): string {
  return (process.env.MYLIGHT_BASE_PATH || process.env.STBPANEL_BASE_PATH || '').trim();
}

export function getConfiguredBasePath(): string {
  return normalizeBasePath(getConfiguredBasePathRaw());
}

/**
 * Resolve the effective public base path for an incoming request.
 * Explicit MYLIGHT_BASE_PATH takes precedence; otherwise falls back to a valid X-Forwarded-Prefix header.
 */
export function getEffectiveBasePath(req?: IncomingMessage | null): string {
  const configured = getConfiguredBasePath();
  if (configured) return configured;
  if (!req) return '';

  const rawHeader = req.headers['x-forwarded-prefix'];
  const firstVal = Array.isArray(rawHeader)
    ? rawHeader[0]
    : typeof rawHeader === 'string'
      ? rawHeader.split(',')[0]
      : '';
  return normalizeBasePath(firstVal);
}

/**
 * Strip a basePath prefix from a request URL (preserving query string).
 * If pathname matches basePath exactly (without trailing slash), sets needsTrailingSlashRedirect=true.
 */
export function stripBasePathFromUrl(
  url: string,
  basePath: string
): { matched: boolean; needsTrailingSlashRedirect: boolean; strippedUrl: string } {
  if (!basePath) {
    return { matched: false, needsTrailingSlashRedirect: false, strippedUrl: url };
  }

  const qIdx = url.indexOf('?');
  const pathname = qIdx >= 0 ? url.slice(0, qIdx) : url;
  const search = qIdx >= 0 ? url.slice(qIdx) : '';

  if (pathname === basePath) {
    return {
      matched: true,
      needsTrailingSlashRedirect: true,
      strippedUrl: `/${search}`,
    };
  }

  if (pathname.startsWith(`${basePath}/`)) {
    const rest = pathname.slice(basePath.length);
    return {
      matched: true,
      needsTrailingSlashRedirect: false,
      strippedUrl: `${rest || '/'}${search}`,
    };
  }

  return { matched: false, needsTrailingSlashRedirect: false, strippedUrl: url };
}

/**
 * Join a base path (e.g. "/panel" or "") with an app-relative path (e.g. "/", "/api/health").
 */
export function withBasePath(basePath: string, targetPath: string): string {
  const normalizedBase = normalizeBasePath(basePath);
  const normalizedTarget = targetPath.startsWith('/') ? targetPath : `/${targetPath}`;
  if (!normalizedBase) return normalizedTarget;
  return `${normalizedBase}${normalizedTarget}`;
}

/**
 * Inject runtime base-path metadata (and <base href="/panel/"> when hosted under a subpath)
 * into index.html so the prebuilt client works at any subpath without rebuilding.
 */
export function injectBasePathIntoHtml(html: string, basePath: string): string {
  const normalized = normalizeBasePath(basePath);
  const safeJson = JSON.stringify(normalized).replace(/</g, '\\u003c');
  const tags: string[] = [];

  if (normalized) {
    tags.push(`<base href="${normalized}/" />`);
  }
  tags.push(`<script>window.__MYLIGHT_BASE_PATH__=${safeJson};</script>`);

  const snippet = `    ${tags.join('\n    ')}\n`;
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${snippet}</head>`);
  }
  return `${snippet}${html}`;
}
