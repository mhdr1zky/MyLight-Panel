import crypto from 'crypto';
import { Router } from 'express';
import { sshPool } from '../ssh/sshPool';
import { cloudflareStore } from '../store/cloudflareStore';
import { pluginStore } from '../store/pluginStore';
import { shellQuote } from '../utils/sanitize';

const router = Router();

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const LOGIN_PID_FILE = '/tmp/mylight-cf-login.pid';
const LOGIN_LOG_FILE = '/tmp/mylight-cf-login.log';
const LOGIN_START_FILE = '/tmp/mylight-cf-login.start';
const LOCAL_CONFIG_PATH = '/etc/cloudflared/config.yml';

interface CloudflareAccount {
  id: string;
  name: string;
}

interface CloudflareZone {
  id: string;
  name: string;
  status: string;
}

interface IngressRule {
  hostname?: string;
  path?: string;
  service: string;
  originRequest?: {
    noTLSVerify?: boolean;
    httpHostHeader?: string;
  };
}

interface CfApiResponse<T> {
  success: boolean;
  errors?: Array<{ code: number; message: string }>;
  messages?: Array<{ code: number; message: string }>;
  result: T;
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

function redactCloudflareTokens(text: string): string {
  return text
    .replace(/(--token[=\s]+)[^\s"']+/gi, '$1***REDACTED***')
    .replace(/(-t\s+)eyJ[A-Za-z0-9_.-]+/g, '$1***REDACTED***')
    .replace(/(Bearer\s+)[A-Za-z0-9_.-]+/gi, '$1***REDACTED***');
}

function assertValidTunnelId(id: string): string {
  const clean = id.trim();
  if (!/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/.test(clean)) {
    throw new Error(`Tunnel ID tidak valid (harus UUID): ${id}`);
  }
  return clean;
}

function assertValidTunnelName(name: string): string {
  const clean = name.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(clean)) {
    throw new Error('Nama tunnel hanya boleh huruf, angka, tanda - dan _ (1–63 karakter).');
  }
  return clean;
}

function assertValidHostname(hostname: string): string {
  const clean = hostname.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (
    !clean ||
    clean.length > 253 ||
    !/^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(clean)
  ) {
    throw new Error(`Hostname tidak valid: ${hostname} (contoh: app.domainanda.com)`);
  }
  return clean;
}

function assertValidServiceUrl(service: string): string {
  const clean = service.trim();
  if (clean === 'http_status:404' || clean === 'http_status:503') return clean;
  if (!/^(https?|tcp|ssh|rdp|smb|unix):\/\/[^\s\x00-\x1f\x7f]+$/i.test(clean)) {
    throw new Error(
      `URL service tidak valid: ${service} (contoh: http://127.0.0.1:80, https://127.0.0.1:443, ssh://localhost:22)`
    );
  }
  return clean;
}

function sanitizeIngressRules(rawRules: unknown): IngressRule[] {
  if (!Array.isArray(rawRules)) return [{ service: 'http_status:404' }];
  const out: IngressRule[] = [];
  for (const r of rawRules) {
    if (!r || typeof r !== 'object') continue;
    const item = r as Record<string, unknown>;
    const serviceRaw = String(item.service || '').trim();
    if (!serviceRaw) continue;
    const service = assertValidServiceUrl(serviceRaw);
    const hostnameRaw = String(item.hostname || '').trim();
    if (!hostnameRaw) {
      // Catch-all rules go at the end
      continue;
    }
    const rule: IngressRule = {
      hostname: assertValidHostname(hostnameRaw),
      service,
    };
    const pathRaw = String(item.path || '').trim();
    if (pathRaw) {
      if (!pathRaw.startsWith('/') || /[\r\n\x00-\x1f]/.test(pathRaw)) {
        throw new Error(`Path ingress tidak valid: ${pathRaw} (harus diawali /)`);
      }
      rule.path = pathRaw;
    }
    const originReq = item.originRequest as Record<string, unknown> | undefined;
    const noTLSVerify = Boolean(item.noTLSVerify ?? originReq?.noTLSVerify);
    const httpHostHeader = String(item.httpHostHeader ?? originReq?.httpHostHeader ?? '').trim();
    if (noTLSVerify || httpHostHeader) {
      rule.originRequest = {};
      if (noTLSVerify) rule.originRequest.noTLSVerify = true;
      if (httpHostHeader) {
        if (/[\r\n\x00-\x1f]/.test(httpHostHeader)) {
          throw new Error('httpHostHeader tidak valid');
        }
        rule.originRequest.httpHostHeader = httpHostHeader;
      }
    }
    out.push(rule);
  }
  out.push({ service: 'http_status:404' });
  return out;
}

function buildLocalConfigYaml(
  tunnelId: string,
  credentialsFile: string,
  rules: IngressRule[]
): string {
  const lines: string[] = [
    `tunnel: ${tunnelId}`,
    `credentials-file: ${credentialsFile}`,
    '',
    'ingress:',
  ];
  for (const r of rules) {
    if (r.hostname) {
      lines.push(`  - hostname: ${r.hostname}`);
      if (r.path) lines.push(`    path: ${JSON.stringify(r.path)}`);
      lines.push(`    service: ${r.service}`);
      if (r.originRequest && (r.originRequest.noTLSVerify || r.originRequest.httpHostHeader)) {
        lines.push('    originRequest:');
        if (r.originRequest.noTLSVerify) lines.push('      noTLSVerify: true');
        if (r.originRequest.httpHostHeader) {
          lines.push(`      httpHostHeader: ${JSON.stringify(r.originRequest.httpHostHeader)}`);
        }
      }
    } else {
      lines.push(`  - service: ${r.service}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function parseLocalConfigYaml(content: string): {
  tunnelId: string | null;
  credentialsFile: string | null;
  ingress: IngressRule[];
} {
  const tunnelMatch = content.match(/^tunnel:\s*(.+)$/m);
  const credMatch = content.match(/^credentials-file:\s*(.+)$/m);
  const ingress: IngressRule[] = [];
  const lines = content.split(/\r?\n/);
  let inIngress = false;
  let inOriginReq = false;
  let current: IngressRule | null = null;

  const pushCurrent = () => {
    if (current && current.service) {
      ingress.push(current);
    }
    current = null;
    inOriginReq = false;
  };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^ingress:\s*$/.test(trimmed)) {
      inIngress = true;
      continue;
    }
    if (!inIngress) continue;
    if (!/^\s/.test(raw) && !trimmed.startsWith('-')) {
      pushCurrent();
      inIngress = false;
      continue;
    }
    if (/^\s*-\s+/.test(raw)) {
      pushCurrent();
      current = { service: '' };
      const rest = trimmed.replace(/^-\s+/, '');
      const kv = rest.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
      if (kv) {
        const [, k, vRaw] = kv;
        const v = vRaw.replace(/^["']|["']$/g, '').trim();
        if (k === 'hostname') current.hostname = v;
        else if (k === 'path') current.path = v;
        else if (k === 'service') current.service = v;
      }
      continue;
    }
    if (!current) continue;
    if (/^originRequest:\s*$/.test(trimmed)) {
      inOriginReq = true;
      current.originRequest = current.originRequest || {};
      continue;
    }
    const kv = trimmed.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, k, vRaw] = kv;
    const v = vRaw.replace(/^["']|["']$/g, '').trim();
    if (inOriginReq) {
      current.originRequest = current.originRequest || {};
      if (k === 'noTLSVerify') current.originRequest.noTLSVerify = v === 'true';
      else if (k === 'httpHostHeader') current.originRequest.httpHostHeader = v;
    } else {
      if (k === 'hostname') current.hostname = v;
      else if (k === 'path') current.path = v;
      else if (k === 'service') current.service = v;
    }
  }
  pushCurrent();

  return {
    tunnelId: tunnelMatch ? tunnelMatch[1].trim().replace(/^["']|["']$/g, '') : null,
    credentialsFile: credMatch ? credMatch[1].trim().replace(/^["']|["']$/g, '') : null,
    ingress,
  };
}

async function cfRequest<T>(
  token: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  endpoint: string,
  body?: unknown
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(`${CF_API_BASE}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await resp.text();
    let json: CfApiResponse<T> | null = null;
    try {
      json = JSON.parse(text) as CfApiResponse<T>;
    } catch {
      json = null;
    }
    if (!resp.ok || (json && !json.success)) {
      const errMsg =
        json?.errors?.map((e) => `${e.message}${e.code ? ` (${e.code})` : ''}`).join('; ') ||
        `Cloudflare API HTTP ${resp.status}`;
      const error = new Error(errMsg);
      (error as { status?: number }).status = resp.status;
      throw error;
    }
    if (!json) {
      throw new Error('Respons Cloudflare API tidak valid.');
    }
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

async function requireApiAuth(deviceId: string): Promise<{ token: string; accountId: string }> {
  const rec = cloudflareStore.get(deviceId);
  const token = cloudflareStore.getApiToken(deviceId);
  if (!token) {
    throw Object.assign(new Error('Belum login Cloudflare API Token. Silakan login terlebih dahulu.'), {
      status: 401,
    });
  }
  if (!rec?.accountId) {
    throw Object.assign(new Error('Account ID Cloudflare belum dipilih.'), { status: 400 });
  }
  return { token, accountId: rec.accountId };
}

async function readOauthPollState(deviceId: string) {
  const cmd = [
    'echo "===META==="',
    'CERT=""',
    'if [ -f /root/.cloudflared/cert.pem ]; then CERT="/root/.cloudflared/cert.pem"; elif [ -f "$HOME/.cloudflared/cert.pem" ]; then CERT="$HOME/.cloudflared/cert.pem"; fi',
    'echo "certPath=$CERT"',
    'if [ -n "$CERT" ]; then echo "certMtime=$(stat -c %Y "$CERT" 2>/dev/null || echo 0)"; else echo "certMtime=0"; fi',
    `if [ -f ${LOGIN_START_FILE} ]; then echo "startedAt=$(cat ${LOGIN_START_FILE} 2>/dev/null || echo 0)"; else echo "startedAt=0"; fi`,
    `if [ -f ${LOGIN_PID_FILE} ]; then`,
    `  LPID=$(cat ${LOGIN_PID_FILE} 2>/dev/null || true)`,
    '  echo "pid=$LPID"',
    '  if [ -n "$LPID" ] && kill -0 "$LPID" 2>/dev/null; then echo "running=1"; else echo "running=0"; fi',
    'else',
    '  echo "pid="',
    '  echo "running=0"',
    'fi',
    'echo "===LOG==="',
    `if [ -f ${LOGIN_LOG_FILE} ]; then tail -n 80 ${LOGIN_LOG_FILE} 2>/dev/null || true; fi`,
  ].join('\n');

  const res = await sshPool.exec(deviceId, cmd, 15000);
  const meta = parseKeyValues(extractSection(res.stdout, 'META'));
  const log = extractSection(res.stdout, 'LOG');
  const certPath = (meta.certPath || '').trim() || null;
  const certMtime = Number(meta.certMtime) || 0;
  const startedAt = Number(meta.startedAt) || 0;
  const running = parseBool(meta.running);
  const urlMatch = log.match(/https:\/\/dash\.cloudflare\.com\/argotunnel[^\s"'<>]+/i)
    || log.match(/https:\/\/dash\.cloudflare\.com\/[^\s"'<>]+/i);
  const url = urlMatch ? urlMatch[0].trim() : null;

  let status: 'idle' | 'starting' | 'waiting' | 'success' | 'error' = 'idle';
  if (startedAt > 0 && certPath && certMtime >= startedAt - 2) {
    status = 'success';
  } else if (running) {
    status = url ? 'waiting' : 'starting';
  } else if (startedAt > 0 && !running) {
    if (certPath && certMtime >= startedAt - 2) {
      status = 'success';
    } else {
      status = 'error';
    }
  }

  if (status === 'success') {
    await sshPool
      .exec(deviceId, `rm -f ${LOGIN_PID_FILE} ${LOGIN_START_FILE} 2>/dev/null || true`, 8000)
      .catch(() => null);
  }

  return {
    status,
    url,
    running,
    certExists: Boolean(certPath),
    certPath,
    certModifiedAt: certMtime > 0 ? new Date(certMtime * 1000).toISOString() : null,
    output: redactCloudflareTokens(log).slice(-1500),
  };
}

// Ensure plugin state reflects cloudflared installation when user activates/uses it
function markPluginInstalledIfMissing(deviceId: string, enabled: boolean) {
  const existing = pluginStore.get(deviceId, 'cloudflare-tunnel');
  if (!existing) {
    pluginStore.upsert({
      deviceId,
      pluginId: 'cloudflare-tunnel',
      installed: true,
      enabled,
      version: '1.0.0',
      config: {},
    });
  } else if (existing.enabled !== enabled) {
    pluginStore.upsert({
      ...existing,
      installed: true,
      enabled,
    });
  }
}

async function ensureDnsCnameRecord(
  token: string,
  zones: CloudflareZone[],
  hostname: string,
  tunnelId: string
): Promise<{ hostname: string; status: 'created' | 'updated' | 'skipped' | 'error'; message: string }> {
  const cleanHost = hostname.toLowerCase().trim();
  // Match longest zone suffix
  const zone = zones
    .filter((z) => cleanHost === z.name.toLowerCase() || cleanHost.endsWith(`.${z.name.toLowerCase()}`))
    .sort((a, b) => b.name.length - a.name.length)[0];

  if (!zone) {
    return {
      hostname: cleanHost,
      status: 'skipped',
      message: `Zone untuk ${cleanHost} tidak ditemukan di akun ini`,
    };
  }

  const target = `${tunnelId}.cfargotunnel.com`;
  try {
    const existing = await cfRequest<Array<{ id: string; type: string; name: string; content: string; proxied: boolean }>>(
      token,
      'GET',
      `/zones/${zone.id}/dns_records?name=${encodeURIComponent(cleanHost)}&per_page=10`
    );
    const sameCname = existing.find((r) => r.type === 'CNAME');
    if (sameCname) {
      if (sameCname.content === target && sameCname.proxied) {
        return { hostname: cleanHost, status: 'skipped', message: 'DNS CNAME sudah sesuai' };
      }
      await cfRequest(token, 'PUT', `/zones/${zone.id}/dns_records/${sameCname.id}`, {
        type: 'CNAME',
        name: cleanHost,
        content: target,
        proxied: true,
        ttl: 1,
      });
      return { hostname: cleanHost, status: 'updated', message: `CNAME diperbarui ke ${target}` };
    }
    const otherConflict = existing.find((r) => r.type === 'A' || r.type === 'AAAA');
    if (otherConflict) {
      return {
        hostname: cleanHost,
        status: 'error',
        message: `Konflik record ${otherConflict.type} yang sudah ada untuk ${cleanHost}`,
      };
    }
    await cfRequest(token, 'POST', `/zones/${zone.id}/dns_records`, {
      type: 'CNAME',
      name: cleanHost,
      content: target,
      proxied: true,
      ttl: 1,
    });
    return { hostname: cleanHost, status: 'created', message: `CNAME dibuat ke ${target}` };
  } catch (err) {
    return {
      hostname: cleanHost,
      status: 'error',
      message: err instanceof Error ? err.message : 'Gagal membuat record DNS',
    };
  }
}

// 1) Status overview
router.get('/:id/plugins/cloudflare-tunnel/status', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cmd = [
      'svc_state() { systemctl is-active "$1" 2>/dev/null | head -n 1 || echo inactive; }',
      'echo "===INFO==="',
      'echo "arch=$(uname -m)"',
      'CF_BIN=$(command -v cloudflared 2>/dev/null || ls /usr/local/bin/cloudflared /usr/bin/cloudflared /usr/sbin/cloudflared /bin/cloudflared /snap/bin/cloudflared /opt/cloudflared/cloudflared "$HOME/.local/bin/cloudflared" 2>/dev/null | head -n 1 || true)',
      'CF_PROC=$(pgrep -x cloudflared >/dev/null 2>&1 && echo 1 || echo 0)',
      'CF_PROC_CMD=$(pgrep -af cloudflared 2>/dev/null | grep -v "pgrep" | grep -v "mylight-cf-login" | head -n 1 || true)',
      'echo "processRunning=$CF_PROC"',
      'echo "cloudflaredInstalled=$([ -n "$CF_BIN" ] && echo 1 || echo 0)"',
      'echo "cloudflaredPath=$CF_BIN"',
      'if [ -n "$CF_BIN" ]; then echo "cloudflaredVersion=$(timeout 3 "$CF_BIN" --version 2>/dev/null | head -n 1 || true)"; else echo "cloudflaredVersion="; fi',
      'SVC_UNIT=$(systemctl list-unit-files "cloudflared*.service" --no-legend 2>/dev/null | awk \'{print $1; exit}\' || true)',
      'if [ -z "$SVC_UNIT" ]; then SVC_UNIT=$(ls /etc/systemd/system/cloudflared*.service /lib/systemd/system/cloudflared*.service /usr/lib/systemd/system/cloudflared*.service 2>/dev/null | head -n 1 | xargs -r basename || true); fi',
      'SVC_FILE=""',
      'if [ -n "$SVC_UNIT" ]; then',
      '  for p in "/etc/systemd/system/$SVC_UNIT" "/lib/systemd/system/$SVC_UNIT" "/usr/lib/systemd/system/$SVC_UNIT"; do',
      '    if [ -f "$p" ]; then SVC_FILE="$p"; break; fi',
      '  done',
      'fi',
      'echo "serviceInstalled=$([ -n "$SVC_FILE" ] && echo 1 || echo 0)"',
      'echo "serviceUnit=$SVC_UNIT"',
      'SVC_ACTIVE="inactive"',
      'SVC_ENABLED="disabled"',
      'if [ -n "$SVC_UNIT" ]; then SVC_ACTIVE=$(svc_state "$SVC_UNIT"); SVC_ENABLED=$(systemctl is-enabled "$SVC_UNIT" 2>/dev/null | head -n 1 || echo disabled); fi',
      'DOCKER_LINE=$(if command -v docker >/dev/null 2>&1; then timeout 3 docker ps --format "{{.Names}}|{{.Image}}|{{.State}}" 2>/dev/null | grep -i "cloudflared" | head -n 1 || true; fi)',
      'if [ -z "$DOCKER_LINE" ] && command -v docker >/dev/null 2>&1; then DOCKER_LINE=$(timeout 3 docker ps -a --format "{{.Names}}|{{.Image}}|{{.State}}" 2>/dev/null | grep -i "cloudflared" | head -n 1 || true); fi',
      'echo "dockerContainer=$(echo "$DOCKER_LINE" | cut -d"|" -f1)"',
      'echo "dockerImage=$(echo "$DOCKER_LINE" | cut -d"|" -f2)"',
      'echo "dockerState=$(echo "$DOCKER_LINE" | cut -d"|" -f3)"',
      'if [ "$SVC_ACTIVE" != "active" ] && { [ "$CF_PROC" = "1" ] || [ "$(echo "$DOCKER_LINE" | cut -d"|" -f3)" = "running" ]; }; then SVC_ACTIVE="active"; fi',
      'echo "serviceActive=$SVC_ACTIVE"',
      'echo "serviceEnabled=$SVC_ENABLED"',
      'MODE="unknown"',
      'if [ -n "$SVC_FILE" ]; then',
      '  if grep -q -- "--token" "$SVC_FILE" 2>/dev/null; then MODE="token"; elif grep -q -- "--config" "$SVC_FILE" 2>/dev/null; then MODE="config"; fi',
      'elif [ "$(echo "$DOCKER_LINE" | cut -d"|" -f3)" = "running" ]; then MODE="docker";',
      'elif [ -n "$CF_PROC_CMD" ]; then',
      '  if echo "$CF_PROC_CMD" | grep -q -- "--token"; then MODE="token"; elif echo "$CF_PROC_CMD" | grep -q -- "--config"; then MODE="config"; else MODE="process"; fi',
      'fi',
      'echo "serviceMode=$MODE"',
      'RUNTIME="none"',
      'if [ "$(echo "$DOCKER_LINE" | cut -d"|" -f3)" = "running" ]; then RUNTIME="docker"; elif [ -n "$SVC_FILE" ] && [ "$(svc_state "$SVC_UNIT")" = "active" ]; then RUNTIME="systemd"; elif [ "$CF_PROC" = "1" ]; then RUNTIME="process"; elif [ -n "$DOCKER_LINE" ]; then RUNTIME="docker"; elif [ -n "$SVC_FILE" ]; then RUNTIME="systemd"; fi',
      'echo "runtimeMode=$RUNTIME"',
      'CERT=$(ls /root/.cloudflared/cert.pem "$HOME/.cloudflared/cert.pem" /home/*/.cloudflared/cert.pem 2>/dev/null | head -n 1 || true)',
      'echo "oauthCertExists=$([ -n "$CERT" ] && echo 1 || echo 0)"',
      'echo "oauthCertPath=$CERT"',
      'if [ -n "$CERT" ]; then echo "oauthCertMtime=$(stat -c %Y "$CERT" 2>/dev/null || echo 0)"; else echo "oauthCertMtime=0"; fi',
      `CFG=$(ls ${LOCAL_CONFIG_PATH} /etc/cloudflared/config.yaml /root/.cloudflared/config.yml /root/.cloudflared/config.yaml "$HOME/.cloudflared/config.yml" "$HOME/.cloudflared/config.yaml" /home/*/.cloudflared/config.yml /home/*/.cloudflared/config.yaml 2>/dev/null | head -n 1 || true)`,
      'echo "localConfigPath=$CFG"',
      'echo "localConfigExists=$([ -n "$CFG" ] && echo 1 || echo 0)"',
      `if [ -f ${LOGIN_PID_FILE} ]; then LPID=$(cat ${LOGIN_PID_FILE} 2>/dev/null || true); if [ -n "$LPID" ] && kill -0 "$LPID" 2>/dev/null; then echo "oauthLoginRunning=1"; else echo "oauthLoginRunning=0"; fi; else echo "oauthLoginRunning=0"; fi`,
      'echo "===PROC==="',
      'echo "$CF_PROC_CMD"',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 20000);
    const info = parseKeyValues(extractSection(out.stdout, 'INFO'));
    const procLine = redactCloudflareTokens(extractSection(out.stdout, 'PROC'));
    const certMtime = Number(info.oauthCertMtime) || 0;
    const oauthLoginRunning = parseBool(info.oauthLoginRunning);
    const oauthSession = oauthLoginRunning ? await readOauthPollState(deviceId).catch(() => null) : null;

    res.json({
      arch: info.arch || 'unknown',
      cloudflaredInstalled: parseBool(info.cloudflaredInstalled),
      cloudflaredPath: (info.cloudflaredPath || '').trim() || null,
      cloudflaredVersion: (info.cloudflaredVersion || '').trim() || null,
      serviceInstalled: parseBool(info.serviceInstalled),
      serviceUnit: (info.serviceUnit || '').trim() || null,
      serviceActive: (info.serviceActive || 'inactive').split(/\s+/)[0] || 'inactive',
      serviceEnabled: (info.serviceEnabled || 'disabled').split(/\s+/)[0] || 'disabled',
      serviceMode: (info.serviceMode || 'unknown') as 'token' | 'config' | 'docker' | 'process' | 'unknown',
      runtimeMode: (info.runtimeMode || 'none') as 'systemd' | 'docker' | 'process' | 'none',
      processRunning: parseBool(info.processRunning),
      processSummary: procLine || null,
      dockerContainer: (info.dockerContainer || '').trim() || null,
      dockerImage: (info.dockerImage || '').trim() || null,
      dockerState: (info.dockerState || '').trim() || null,
      oauthCertExists: parseBool(info.oauthCertExists),
      oauthCertPath: (info.oauthCertPath || '').trim() || null,
      oauthCertModifiedAt: certMtime > 0 ? new Date(certMtime * 1000).toISOString() : null,
      localConfigPath: (info.localConfigPath || '').trim() || null,
      localConfigExists: parseBool(info.localConfigExists),
      apiAuth: cloudflareStore.getPublic(deviceId),
      oauthSession,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca status Cloudflare Tunnel',
    });
  }
});

// 2) Install cloudflared binary (1-click auto-arch)
router.post('/:id/plugins/cloudflare-tunnel/install-binary', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cmd = [
      'set -e',
      'ARCH=$(uname -m)',
      'case "$ARCH" in',
      '  x86_64|amd64) BIN="cloudflared-linux-amd64" ;;',
      '  aarch64|arm64) BIN="cloudflared-linux-arm64" ;;',
      '  armv7l|armv6l|armhf|arm) BIN="cloudflared-linux-arm" ;;',
      '  i386|i686) BIN="cloudflared-linux-386" ;;',
      '  *) echo "ERROR:UNSUPPORTED_ARCH:$ARCH"; exit 1 ;;',
      'esac',
      'URL="https://github.com/cloudflare/cloudflared/releases/latest/download/$BIN"',
      'echo "Mengunduh $BIN ($ARCH) dari Cloudflare GitHub Releases..."',
      'mkdir -p /usr/local/bin',
      'if command -v curl >/dev/null 2>&1; then',
      '  curl -fsSL "$URL" -o /usr/local/bin/cloudflared.tmp',
      'elif command -v wget >/dev/null 2>&1; then',
      '  wget -qO /usr/local/bin/cloudflared.tmp "$URL"',
      'else',
      '  echo "ERROR:NO_CURL_WGET"; exit 1',
      'fi',
      'chmod 755 /usr/local/bin/cloudflared.tmp',
      '/usr/local/bin/cloudflared.tmp --version',
      'mv -f /usr/local/bin/cloudflared.tmp /usr/local/bin/cloudflared',
      'echo "INSTALL_OK"',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 180000);
    if (out.code !== 0 || !out.stdout.includes('INSTALL_OK')) {
      res.status(400).json({
        error: out.stderr.trim() || out.stdout.trim() || 'Gagal memasang binary cloudflared.',
      });
      return;
    }
    markPluginInstalledIfMissing(deviceId, false);
    res.json({
      ok: true,
      output: out.stdout.trim(),
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memasang binary cloudflared',
    });
  }
});

// 3) Systemd service control & logs
router.post('/:id/plugins/cloudflare-tunnel/service', async (req, res) => {
  const deviceId = req.params.id;
  const action = String(req.body?.action || '').trim();
  if (!['start', 'stop', 'restart', 'enable', 'disable', 'uninstall'].includes(action)) {
    res.status(400).json({ error: 'Aksi service tidak valid.' });
    return;
  }

  try {
    const cmd =
      action === 'uninstall'
        ? [
            'systemctl stop cloudflared 2>/dev/null || true',
            'systemctl disable cloudflared 2>/dev/null || true',
            'if command -v cloudflared >/dev/null 2>&1; then cloudflared service uninstall 2>&1 || true; fi',
            'rm -f /etc/systemd/system/cloudflared.service /etc/systemd/system/cloudflared-update.service /etc/systemd/system/cloudflared-update.timer',
            'systemctl daemon-reload 2>/dev/null || true',
            'echo "UNINSTALLED"',
          ].join('\n')
        : [
            `systemctl ${action} cloudflared 2>&1`,
            'echo "STATUS=$(systemctl is-active cloudflared 2>/dev/null | head -n 1 || echo inactive)"',
          ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 30000);
    if (out.code !== 0 && action !== 'uninstall') {
      res.status(400).json({
        error: redactCloudflareTokens(out.stderr.trim() || out.stdout.trim()) || `Gagal ${action} cloudflared.`,
      });
      return;
    }
    if (action === 'start' || action === 'restart') {
      markPluginInstalledIfMissing(deviceId, true);
    } else if (action === 'stop' || action === 'uninstall') {
      markPluginInstalledIfMissing(deviceId, false);
    }
    res.json({
      ok: true,
      output: redactCloudflareTokens(out.stdout.trim() || `Aksi cloudflared ${action} berhasil.`),
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : `Gagal menjalankan ${action} pada service cloudflared`,
    });
  }
});

router.get('/:id/plugins/cloudflare-tunnel/logs', async (req, res) => {
  const deviceId = req.params.id;
  const rawLines = Number(req.query.lines || 120);
  const lines = Number.isInteger(rawLines) ? Math.min(400, Math.max(20, rawLines)) : 120;
  try {
    const out = await sshPool.exec(
      deviceId,
      `journalctl -u cloudflared -n ${lines} --no-pager 2>&1 || true`,
      15000
    );
    res.json({
      logs: redactCloudflareTokens(out.stdout || '').trim() || '(belum ada log service cloudflared)',
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca log cloudflared',
    });
  }
});

// 4) OAuth Browser Login (cloudflared tunnel login)
router.post('/:id/plugins/cloudflare-tunnel/oauth/start', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const startCmd = [
      'CF_BIN=$(command -v cloudflared 2>/dev/null || ([ -x /usr/local/bin/cloudflared ] && echo /usr/local/bin/cloudflared) || true)',
      'if [ -z "$CF_BIN" ]; then echo "ERROR:NO_CLOUDFLARED"; exit 1; fi',
      `if [ -f ${LOGIN_PID_FILE} ]; then`,
      `  OLD_PID=$(cat ${LOGIN_PID_FILE} 2>/dev/null || true)`,
      '  if [ -n "$OLD_PID" ]; then kill "$OLD_PID" 2>/dev/null || true; fi',
      'fi',
      `rm -f ${LOGIN_PID_FILE} ${LOGIN_LOG_FILE} ${LOGIN_START_FILE}`,
      `date +%s > ${LOGIN_START_FILE}`,
      `nohup setsid "$CF_BIN" tunnel login > ${LOGIN_LOG_FILE} 2>&1 < /dev/null &`,
      `echo $! > ${LOGIN_PID_FILE}`,
      'for i in 1 2 3 4 5 6 7 8; do',
      `  if grep -q "https://dash.cloudflare.com/" ${LOGIN_LOG_FILE} 2>/dev/null; then break; fi`,
      '  sleep 0.7',
      'done',
      'echo "STARTED"',
    ].join('\n');

    const startOut = await sshPool.exec(deviceId, startCmd, 25000);
    if (startOut.stdout.includes('ERROR:NO_CLOUDFLARED')) {
      res.status(400).json({
        error: 'Binary cloudflared belum terpasang di server. Klik "Install cloudflared" terlebih dahulu.',
      });
      return;
    }

    const state = await readOauthPollState(deviceId);
    res.json({ ok: true, ...state });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memulai login OAuth cloudflared',
    });
  }
});

router.get('/:id/plugins/cloudflare-tunnel/oauth/poll', async (req, res) => {
  try {
    const state = await readOauthPollState(req.params.id);
    res.json(state);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memantau proses login Cloudflare',
    });
  }
});

router.post('/:id/plugins/cloudflare-tunnel/oauth/cancel', async (req, res) => {
  const deviceId = req.params.id;
  try {
    await sshPool.exec(
      deviceId,
      [
        `if [ -f ${LOGIN_PID_FILE} ]; then LPID=$(cat ${LOGIN_PID_FILE} 2>/dev/null || true); [ -n "$LPID" ] && kill "$LPID" 2>/dev/null || true; fi`,
        `rm -f ${LOGIN_PID_FILE} ${LOGIN_LOG_FILE} ${LOGIN_START_FILE}`,
        'echo "CANCELLED"',
      ].join('\n'),
      12000
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membatalkan sesi login',
    });
  }
});

router.post('/:id/plugins/cloudflare-tunnel/oauth/logout', async (req, res) => {
  const deviceId = req.params.id;
  try {
    await sshPool.exec(
      deviceId,
      [
        'rm -f /root/.cloudflared/cert.pem "$HOME/.cloudflared/cert.pem"',
        `rm -f ${LOGIN_PID_FILE} ${LOGIN_LOG_FILE} ${LOGIN_START_FILE}`,
        'echo "LOGGED_OUT"',
      ].join('\n'),
      12000
    );
    res.json({ ok: true, output: 'Sertifikat OAuth (cert.pem) telah dihapus dari server.' });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal logout OAuth Cloudflare',
    });
  }
});

// 5) Locally-managed Tunnels (requires cert.pem)
router.get('/:id/plugins/cloudflare-tunnel/local/tunnels', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const out = await sshPool.exec(
      deviceId,
      [
        'CF_BIN=$(command -v cloudflared 2>/dev/null || ([ -x /usr/local/bin/cloudflared ] && echo /usr/local/bin/cloudflared) || true)',
        'if [ -z "$CF_BIN" ]; then echo "ERROR:NO_CLOUDFLARED"; exit 1; fi',
        'if [ ! -f /root/.cloudflared/cert.pem ] && [ ! -f "$HOME/.cloudflared/cert.pem" ]; then echo "ERROR:NO_CERT"; exit 1; fi',
        'timeout 15 "$CF_BIN" tunnel list --output json 2>&1',
      ].join('\n'),
      25000
    );
    if (out.stdout.includes('ERROR:NO_CLOUDFLARED')) {
      res.status(400).json({ error: 'cloudflared belum terpasang di server.' });
      return;
    }
    if (out.stdout.includes('ERROR:NO_CERT')) {
      res.status(401).json({ error: 'Belum login OAuth (cert.pem belum ada).' });
      return;
    }
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr.trim() || out.stdout.trim() || 'Gagal membaca daftar tunnel.' });
      return;
    }
    let tunnels: unknown[] = [];
    try {
      const parsed = JSON.parse(out.stdout.trim());
      tunnels = Array.isArray(parsed) ? parsed : [];
    } catch {
      tunnels = [];
    }
    res.json({ tunnels });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca daftar tunnel lokal',
    });
  }
});

router.post('/:id/plugins/cloudflare-tunnel/local/tunnels', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const name = assertValidTunnelName(String(req.body?.name || ''));
    const out = await sshPool.exec(
      deviceId,
      [
        'CF_BIN=$(command -v cloudflared 2>/dev/null || ([ -x /usr/local/bin/cloudflared ] && echo /usr/local/bin/cloudflared) || true)',
        'if [ -z "$CF_BIN" ]; then echo "ERROR:NO_CLOUDFLARED"; exit 1; fi',
        `timeout 20 "$CF_BIN" tunnel create ${shellQuote(name)} 2>&1`,
      ].join('\n'),
      30000
    );
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr.trim() || out.stdout.trim() || 'Gagal membuat tunnel.' });
      return;
    }
    res.json({ ok: true, output: out.stdout.trim() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal membuat tunnel lokal',
    });
  }
});

router.delete('/:id/plugins/cloudflare-tunnel/local/tunnels/:tunnelRef', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const rawRef = String(req.params.tunnelRef || '').trim();
    const ref = rawRef.includes('-') && rawRef.length === 36
      ? assertValidTunnelId(rawRef)
      : assertValidTunnelName(rawRef);
    const out = await sshPool.exec(
      deviceId,
      [
        'CF_BIN=$(command -v cloudflared 2>/dev/null || ([ -x /usr/local/bin/cloudflared ] && echo /usr/local/bin/cloudflared) || true)',
        `timeout 20 "$CF_BIN" tunnel delete -f ${shellQuote(ref)} 2>&1`,
      ].join('\n'),
      25000
    );
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr.trim() || out.stdout.trim() || 'Gagal menghapus tunnel.' });
      return;
    }
    res.json({ ok: true, output: out.stdout.trim() || `Tunnel ${ref} dihapus.` });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus tunnel lokal',
    });
  }
});

router.post('/:id/plugins/cloudflare-tunnel/local/tunnels/:tunnelRef/route-dns', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const rawRef = String(req.params.tunnelRef || '').trim();
    const ref = rawRef.includes('-') && rawRef.length === 36
      ? assertValidTunnelId(rawRef)
      : assertValidTunnelName(rawRef);
    const hostname = assertValidHostname(String(req.body?.hostname || ''));
    const out = await sshPool.exec(
      deviceId,
      [
        'CF_BIN=$(command -v cloudflared 2>/dev/null || ([ -x /usr/local/bin/cloudflared ] && echo /usr/local/bin/cloudflared) || true)',
        `timeout 20 "$CF_BIN" tunnel route dns --overwrite-dns ${shellQuote(ref)} ${shellQuote(hostname)} 2>&1`,
      ].join('\n'),
      25000
    );
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr.trim() || out.stdout.trim() || 'Gagal membuat DNS route.' });
      return;
    }
    res.json({ ok: true, output: out.stdout.trim() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal membuat DNS route',
    });
  }
});

router.get('/:id/plugins/cloudflare-tunnel/local/config', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const out = await sshPool.exec(
      deviceId,
      [
        `if [ -f ${LOCAL_CONFIG_PATH} ]; then echo "PATH=${LOCAL_CONFIG_PATH}"; echo "===CONTENT==="; cat ${LOCAL_CONFIG_PATH};`,
        'elif [ -f /etc/cloudflared/config.yaml ]; then echo "PATH=/etc/cloudflared/config.yaml"; echo "===CONTENT==="; cat /etc/cloudflared/config.yaml;',
        'elif [ -f /root/.cloudflared/config.yml ]; then echo "PATH=/root/.cloudflared/config.yml"; echo "===CONTENT==="; cat /root/.cloudflared/config.yml;',
        'elif [ -f /root/.cloudflared/config.yaml ]; then echo "PATH=/root/.cloudflared/config.yaml"; echo "===CONTENT==="; cat /root/.cloudflared/config.yaml;',
        'elif [ -f "$HOME/.cloudflared/config.yml" ]; then echo "PATH=$HOME/.cloudflared/config.yml"; echo "===CONTENT==="; cat "$HOME/.cloudflared/config.yml";',
        'elif [ -f "$HOME/.cloudflared/config.yaml" ]; then echo "PATH=$HOME/.cloudflared/config.yaml"; echo "===CONTENT==="; cat "$HOME/.cloudflared/config.yaml";',
        'else echo "PATH="; echo "===CONTENT==="; fi',
      ].join('\n'),
      12000
    );
    const pathMatch = out.stdout.match(/^PATH=(.*)$/m);
    const filePath = (pathMatch?.[1] || '').trim() || LOCAL_CONFIG_PATH;
    const exists = Boolean(pathMatch?.[1]?.trim());
    const content = extractSection(out.stdout, 'CONTENT');
    const parsed = exists && content ? parseLocalConfigYaml(content) : { tunnelId: null, credentialsFile: null, ingress: [] };
    res.json({
      exists,
      path: filePath,
      content,
      parsed,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca config.yml cloudflared',
    });
  }
});

router.put('/:id/plugins/cloudflare-tunnel/local/config', async (req, res) => {
  const deviceId = req.params.id;
  try {
    let yamlContent = '';
    if (typeof req.body?.content === 'string' && req.body.content.trim()) {
      yamlContent = req.body.content;
    } else {
      const tunnelId = assertValidTunnelId(String(req.body?.tunnelId || ''));
      const rawCred = String(req.body?.credentialsFile || `/root/.cloudflared/${tunnelId}.json`).trim();
      if (!rawCred.startsWith('/') || /[\r\n\x00-\x1f]/.test(rawCred)) {
        throw new Error('Path credentials-file tidak valid.');
      }
      const rules = sanitizeIngressRules(req.body?.ingress);
      yamlContent = buildLocalConfigYaml(tunnelId, rawCred, rules);
    }

    const restartService = Boolean(req.body?.restartService !== false);
    const b64 = Buffer.from(yamlContent, 'utf8').toString('base64');
    const cmd = [
      'set -e',
      'mkdir -p /etc/cloudflared',
      `if [ -f ${LOCAL_CONFIG_PATH} ]; then cp ${LOCAL_CONFIG_PATH} ${LOCAL_CONFIG_PATH}.bak; fi`,
      `echo ${shellQuote(b64)} | base64 -d > ${LOCAL_CONFIG_PATH}`,
      'CF_BIN=$(command -v cloudflared 2>/dev/null || ([ -x /usr/local/bin/cloudflared ] && echo /usr/local/bin/cloudflared) || true)',
      'if [ -n "$CF_BIN" ]; then',
      `  if ! "$CF_BIN" tunnel --config ${LOCAL_CONFIG_PATH} ingress validate 2>&1; then`,
      `    if [ -f ${LOCAL_CONFIG_PATH}.bak ]; then mv ${LOCAL_CONFIG_PATH}.bak ${LOCAL_CONFIG_PATH}; fi`,
      '    echo "ERROR:INVALID_CONFIG"; exit 1',
      '  fi',
      'fi',
      restartService
        ? 'if systemctl is-active --quiet cloudflared 2>/dev/null; then systemctl restart cloudflared 2>&1 || true; echo "RESTARTED=1"; fi'
        : 'true',
      'echo "SAVED_OK"',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 25000);
    if (out.code !== 0 || out.stdout.includes('ERROR:INVALID_CONFIG')) {
      res.status(400).json({
        error: `Konfigurasi YAML tidak valid (di-rollback):\n${out.stdout.trim() || out.stderr.trim()}`,
      });
      return;
    }
    res.json({
      ok: true,
      path: LOCAL_CONFIG_PATH,
      content: yamlContent,
      output: out.stdout.includes('RESTARTED=1')
        ? 'config.yml disimpan, tervalidasi, dan service cloudflared di-restart.'
        : 'config.yml disimpan dan tervalidasi.',
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menyimpan config.yml',
    });
  }
});

router.post('/:id/plugins/cloudflare-tunnel/local/tunnels/:tunnelId/deploy', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const tunnelId = assertValidTunnelId(req.params.tunnelId);
    const tunnelName = req.body?.name ? String(req.body.name).trim() : undefined;
    const rawRules = req.body?.ingress;
    const rules =
      Array.isArray(rawRules) && rawRules.some((r) => r && typeof r === 'object' && (r as Record<string, unknown>).hostname)
        ? sanitizeIngressRules(rawRules)
        : null;

    const steps: string[] = [
      'set -e',
      'CF_BIN=$(command -v cloudflared 2>/dev/null || ls /usr/local/bin/cloudflared /usr/bin/cloudflared /usr/sbin/cloudflared /bin/cloudflared /snap/bin/cloudflared /opt/cloudflared/cloudflared "$HOME/.local/bin/cloudflared" 2>/dev/null | head -n 1 || true)',
      'if [ -z "$CF_BIN" ]; then echo "ERROR:NO_CLOUDFLARED"; exit 1; fi',
      `CRED=$(ls "/root/.cloudflared/${tunnelId}.json" "/etc/cloudflared/${tunnelId}.json" "$HOME/.cloudflared/${tunnelId}.json" /home/*/.cloudflared/${tunnelId}.json 2>/dev/null | head -n 1 || true)`,
      'systemctl stop cloudflared 2>/dev/null || true',
      'if [ -f /etc/systemd/system/cloudflared.service ]; then "$CF_BIN" service uninstall >/dev/null 2>&1 || rm -f /etc/systemd/system/cloudflared.service; fi',
    ];

    if (!rules) {
      // If local credential file does not exist (e.g. tunnel created in Cloudflare Dashboard or another server),
      // automatically fetch connector token using cert.pem so remote Public Hostnames remain intact!
      steps.push(
        'if [ -z "$CRED" ]; then',
        `  CF_TOKEN=$("$CF_BIN" tunnel token ${shellQuote(tunnelId)} 2>/tmp/mylight-cf-token.err || true)`,
        '  if [ -z "$CF_TOKEN" ]; then',
        '    cat /tmp/mylight-cf-token.err >&2 || true',
        '    rm -f /tmp/mylight-cf-token.err',
        '    echo "ERROR:NO_CRED_FILE"; exit 1',
        '  fi',
        '  rm -f /tmp/mylight-cf-token.err',
        '  "$CF_BIN" service install "$CF_TOKEN" >/dev/null 2>&1',
        '  unset CF_TOKEN',
        '  systemctl daemon-reload',
        '  systemctl enable --now cloudflared 2>&1',
        '  echo "MODE=token"',
        '  echo "DEPLOY_OK"',
        '  exit 0',
        'fi'
      );
    } else {
      // User provided custom ingress rules: fetch credential JSON automatically if missing
      steps.push(
        'if [ -z "$CRED" ]; then',
        '  mkdir -p /root/.cloudflared',
        `  if "$CF_BIN" tunnel token --cred-file "/root/.cloudflared/${tunnelId}.json" ${shellQuote(tunnelId)} >/dev/null 2>&1; then`,
        `    chmod 600 "/root/.cloudflared/${tunnelId}.json"`,
        `    CRED="/root/.cloudflared/${tunnelId}.json"`,
        '  else',
        '    echo "ERROR:NO_CRED_FILE"; exit 1',
        '  fi',
        'fi'
      );
    }

    steps.push('mkdir -p /etc/cloudflared');

    if (rules) {
      const yaml = buildLocalConfigYaml(tunnelId, `/root/.cloudflared/${tunnelId}.json`, rules);
      const b64 = Buffer.from(yaml, 'utf8').toString('base64');
      steps.push(`echo ${shellQuote(b64)} | base64 -d > ${LOCAL_CONFIG_PATH}`);
      steps.push(`sed -i "s|credentials-file:.*|credentials-file: $CRED|" ${LOCAL_CONFIG_PATH}`);
    } else {
      steps.push(`if [ ! -f ${LOCAL_CONFIG_PATH} ]; then`);
      steps.push(`  printf 'tunnel: ${tunnelId}\\ncredentials-file: %s\\n\\ningress:\\n  - service: http_status:404\\n' "$CRED" > ${LOCAL_CONFIG_PATH}`);
      steps.push('fi');
    }

    steps.push(
      `"$CF_BIN" --config ${LOCAL_CONFIG_PATH} service install 2>&1`,
      'systemctl daemon-reload',
      'systemctl enable --now cloudflared 2>&1',
      'echo "MODE=config"',
      'echo "DEPLOY_OK"'
    );

    const out = await sshPool.exec(deviceId, steps.join('\n'), 45000);
    if (out.stdout.includes('ERROR:NO_CRED_FILE')) {
      res.status(400).json({
        error: `File kredensial ${tunnelId}.json tidak ditemukan dan gagal mengambil token tunnel otomatis via cert.pem. Pastikan Anda sudah login OAuth dengan benar atau gunakan tab "Tunnel API (Zero Trust)".`,
      });
      return;
    }
    if (out.code !== 0 || !out.stdout.includes('DEPLOY_OK')) {
      res.status(400).json({
        error:
          redactCloudflareTokens(out.stderr.trim() || out.stdout.trim()) ||
          'Gagal memasang service cloudflared.',
      });
      return;
    }

    const usedTokenMode = out.stdout.includes('MODE=token');
    cloudflareStore.saveApiAuth(deviceId, {
      selectedTunnelId: tunnelId,
      selectedTunnelName: tunnelName,
    });
    markPluginInstalledIfMissing(deviceId, true);
    res.json({
      ok: true,
      output: usedTokenMode
        ? `Service cloudflared dipasang & dijalankan untuk tunnel "${tunnelName || tunnelId}" (token diambil otomatis via cert.pem — Public Hostnames di Dashboard Cloudflare tetap utuh).`
        : `Service cloudflared dipasang & dijalankan untuk tunnel "${tunnelName || tunnelId}" (mode config.yml).`,
    });
  } catch (err) {
    res.status(400).json({
      error: redactCloudflareTokens(
        err instanceof Error ? err.message : 'Gagal menjalankan tunnel lokal sebagai service'
      ),
    });
  }
});

// 6) Cloudflare API Token Login & Management
router.post('/:id/plugins/cloudflare-tunnel/api-auth', async (req, res) => {
  const deviceId = req.params.id;
  const apiToken = String(req.body?.apiToken || '').trim();
  const manualAccountId = String(req.body?.accountId || '').trim();

  if (!apiToken || apiToken.length < 16) {
    res.status(400).json({ error: 'API Token Cloudflare tidak valid.' });
    return;
  }

  try {
    let tokenValid = false;
    try {
      await cfRequest<{ status?: string }>(apiToken, 'GET', '/user/tokens/verify');
      tokenValid = true;
    } catch {
      // Account-owned tokens may not have permission on /user/tokens/verify; fall through to /accounts
    }

    let accounts: CloudflareAccount[] = [];
    try {
      const list = await cfRequest<Array<{ id: string; name: string }>>(
        apiToken,
        'GET',
        '/accounts?per_page=50'
      );
      accounts = list.map((a) => ({ id: a.id, name: a.name }));
      tokenValid = true;
    } catch (accErr) {
      if (!manualAccountId) {
        throw new Error(
          `Token tidak dapat membaca daftar akun Cloudflare (${
            accErr instanceof Error ? accErr.message : '403'
          }). Jika memakai token khusus 1 akun, isi juga kolom Account ID.`
        );
      }
      // Verify tunnel access directly with manualAccountId
      await cfRequest<unknown[]>(
        apiToken,
        'GET',
        `/accounts/${encodeURIComponent(manualAccountId)}/cfd_tunnel?is_deleted=false&per_page=1`
      );
      accounts = [{ id: manualAccountId, name: manualAccountId }];
      tokenValid = true;
    }

    if (!tokenValid) {
      res.status(401).json({ error: 'Verifikasi API Token Cloudflare gagal.' });
      return;
    }

    const picked =
      (manualAccountId && accounts.find((a) => a.id === manualAccountId)) ||
      (manualAccountId ? { id: manualAccountId, name: manualAccountId } : accounts[0]);

    if (!picked) {
      res.status(400).json({
        error: 'Token valid, tetapi tidak ada Account ID yang dapat diakses. Pastikan izin Account > Cloudflare Tunnel diberikan.',
      });
      return;
    }

    const saved = cloudflareStore.saveApiAuth(deviceId, {
      apiToken,
      accountId: picked.id,
      accountName: picked.name,
      tokenStatus: 'valid',
    });

    markPluginInstalledIfMissing(deviceId, false);
    res.json({
      ok: true,
      accounts,
      auth: cloudflareStore.getPublic(deviceId),
      updatedAt: saved.updatedAt,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal login menggunakan Cloudflare API Token',
    });
  }
});

router.put('/:id/plugins/cloudflare-tunnel/api-auth/account', async (req, res) => {
  const deviceId = req.params.id;
  const accountId = String(req.body?.accountId || '').trim();
  const accountName = String(req.body?.accountName || accountId).trim();
  if (!accountId) {
    res.status(400).json({ error: 'Account ID wajib diisi.' });
    return;
  }
  cloudflareStore.saveApiAuth(deviceId, { accountId, accountName });
  res.json({ ok: true, auth: cloudflareStore.getPublic(deviceId) });
});

router.delete('/:id/plugins/cloudflare-tunnel/api-auth', (req, res) => {
  cloudflareStore.clearApiAuth(req.params.id);
  res.json({ ok: true, auth: cloudflareStore.getPublic(req.params.id) });
});

router.get('/:id/plugins/cloudflare-tunnel/api/accounts', async (req, res) => {
  try {
    const token = cloudflareStore.getApiToken(req.params.id);
    if (!token) {
      res.status(401).json({ error: 'Belum login Cloudflare API Token.' });
      return;
    }
    const list = await cfRequest<Array<{ id: string; name: string }>>(
      token,
      'GET',
      '/accounts?per_page=50'
    );
    res.json({ accounts: list.map((a) => ({ id: a.id, name: a.name })) });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal membaca daftar akun Cloudflare',
    });
  }
});

router.get('/:id/plugins/cloudflare-tunnel/api/zones', async (req, res) => {
  try {
    const { token, accountId } = await requireApiAuth(req.params.id);
    const zones = await cfRequest<CloudflareZone[]>(
      token,
      'GET',
      `/zones?account.id=${encodeURIComponent(accountId)}&per_page=50`
    );
    res.json({
      zones: zones.map((z) => ({ id: z.id, name: z.name, status: z.status })),
    });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal membaca daftar domain (Zones) Cloudflare',
    });
  }
});

router.get('/:id/plugins/cloudflare-tunnel/api/tunnels', async (req, res) => {
  try {
    const { token, accountId } = await requireApiAuth(req.params.id);
    const includeConfig = req.query.includeConfig !== '0';
    const raw = await cfRequest<
      Array<{
        id: string;
        name: string;
        status?: string;
        created_at?: string;
        remote_config?: boolean;
        config_src?: string;
        connections?: Array<{
          colo_name?: string;
          origin_ip?: string;
          client_version?: string;
          opened_at?: string;
        }>;
      }>
    >(token, 'GET', `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel?is_deleted=false&per_page=100`);

    const tunnels = await Promise.all(
      raw.map(async (t) => {
        const configSrc = t.config_src || (t.remote_config ? 'cloudflare' : 'local');
        let hostnames: string[] = [];
        let rulesCount = 0;
        if (includeConfig && configSrc === 'cloudflare' && raw.length <= 25) {
          try {
            const cfg = await cfRequest<{ config?: { ingress?: IngressRule[] } }>(
              token,
              'GET',
              `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(t.id)}/configurations`
            );
            const ingress = cfg?.config?.ingress || [];
            hostnames = ingress.map((r) => r.hostname).filter((h): h is string => Boolean(h));
            rulesCount = hostnames.length;
          } catch {
            // ignore per-tunnel config read errors (e.g. local tunnels or permissions)
          }
        }
        const conns = Array.isArray(t.connections) ? t.connections : [];
        return {
          id: t.id,
          name: t.name,
          status: t.status || 'inactive',
          createdAt: t.created_at || null,
          configSrc,
          connectionsCount: conns.length,
          colos: Array.from(new Set(conns.map((c) => c.colo_name).filter(Boolean) as string[])),
          connections: conns.slice(0, 8).map((c) => ({
            coloName: c.colo_name || '',
            originIp: c.origin_ip || '',
            clientVersion: c.client_version || '',
            openedAt: c.opened_at || null,
          })),
          hostnames,
          rulesCount,
        };
      })
    );
    res.json({ tunnels });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal membaca daftar tunnel dari Cloudflare API',
    });
  }
});

// Edit / rename existing tunnel in Cloudflare
router.patch('/:id/plugins/cloudflare-tunnel/api/tunnels/:tunnelId', async (req, res) => {
  try {
    const { token, accountId } = await requireApiAuth(req.params.id);
    const tunnelId = assertValidTunnelId(req.params.tunnelId);
    const name = assertValidTunnelName(String(req.body?.name || ''));
    const updated = await cfRequest<{ id: string; name: string; status?: string }>(
      token,
      'PATCH',
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}`,
      { name }
    );
    const rec = cloudflareStore.get(req.params.id);
    if (rec?.selectedTunnelId === tunnelId) {
      cloudflareStore.saveApiAuth(req.params.id, {
        selectedTunnelId: tunnelId,
        selectedTunnelName: updated.name || name,
      });
    }
    res.json({ ok: true, tunnel: updated });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal mengubah nama tunnel di Cloudflare',
    });
  }
});

// List DNS CNAME records pointing to this tunnel across all zones
router.get('/:id/plugins/cloudflare-tunnel/api/tunnels/:tunnelId/dns', async (req, res) => {
  try {
    const { token, accountId } = await requireApiAuth(req.params.id);
    const tunnelId = assertValidTunnelId(req.params.tunnelId);
    const target = `${tunnelId}.cfargotunnel.com`;
    const zones = await cfRequest<CloudflareZone[]>(
      token,
      'GET',
      `/zones?account.id=${encodeURIComponent(accountId)}&per_page=50`
    );

    const records: Array<{
      id: string;
      zoneId: string;
      zoneName: string;
      name: string;
      content: string;
      proxied: boolean;
    }> = [];

    await Promise.all(
      zones.map(async (z) => {
        try {
          const list = await cfRequest<
            Array<{ id: string; type: string; name: string; content: string; proxied: boolean }>
          >(
            token,
            'GET',
            `/zones/${encodeURIComponent(z.id)}/dns_records?type=CNAME&content=${encodeURIComponent(target)}&per_page=100`
          );
          for (const r of list) {
            records.push({
              id: r.id,
              zoneId: z.id,
              zoneName: z.name,
              name: r.name,
              content: r.content,
              proxied: Boolean(r.proxied),
            });
          }
        } catch {
          // skip zones without DNS read permission
        }
      })
    );

    res.json({ records, target });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal membaca DNS CNAME tunnel dari Cloudflare',
    });
  }
});

// Add or update a DNS CNAME record pointing to this tunnel
router.post('/:id/plugins/cloudflare-tunnel/api/tunnels/:tunnelId/dns', async (req, res) => {
  try {
    const { token, accountId } = await requireApiAuth(req.params.id);
    const tunnelId = assertValidTunnelId(req.params.tunnelId);
    const hostname = assertValidHostname(String(req.body?.hostname || ''));
    const zones = await cfRequest<CloudflareZone[]>(
      token,
      'GET',
      `/zones?account.id=${encodeURIComponent(accountId)}&per_page=50`
    );
    const result = await ensureDnsCnameRecord(token, zones, hostname, tunnelId);
    if (result.status === 'error') {
      res.status(400).json({ error: result.message });
      return;
    }
    res.json({ ok: true, result });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal menambahkan DNS CNAME tunnel',
    });
  }
});

// Delete a DNS CNAME record linked to this tunnel
router.delete('/:id/plugins/cloudflare-tunnel/api/tunnels/:tunnelId/dns/:zoneId/:recordId', async (req, res) => {
  try {
    const { token } = await requireApiAuth(req.params.id);
    const zoneId = String(req.params.zoneId || '').trim();
    const recordId = String(req.params.recordId || '').trim();
    if (!/^[a-zA-Z0-9]+$/.test(zoneId) || !/^[a-zA-Z0-9]+$/.test(recordId)) {
      res.status(400).json({ error: 'ID Zone atau DNS record tidak valid.' });
      return;
    }
    await cfRequest(
      token,
      'DELETE',
      `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`
    );
    res.json({ ok: true });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus DNS record',
    });
  }
});

router.post('/:id/plugins/cloudflare-tunnel/api/tunnels', async (req, res) => {
  try {
    const { token, accountId } = await requireApiAuth(req.params.id);
    const name = assertValidTunnelName(String(req.body?.name || ''));
    const secret = crypto.randomBytes(32).toString('base64');
    const created = await cfRequest<{ id: string; name: string; status?: string }>(
      token,
      'POST',
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel`,
      {
        name,
        tunnel_secret: secret,
        config_src: 'cloudflare',
      }
    );
    res.json({ ok: true, tunnel: created });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal membuat Cloudflare Tunnel',
    });
  }
});

router.delete('/:id/plugins/cloudflare-tunnel/api/tunnels/:tunnelId', async (req, res) => {
  try {
    const { token, accountId } = await requireApiAuth(req.params.id);
    const tunnelId = assertValidTunnelId(req.params.tunnelId);
    await cfRequest(
      token,
      'DELETE',
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}?cascade=true`
    );
    const rec = cloudflareStore.get(req.params.id);
    if (rec?.selectedTunnelId === tunnelId) {
      cloudflareStore.saveApiAuth(req.params.id, {
        selectedTunnelId: undefined,
        selectedTunnelName: undefined,
      });
    }
    res.json({ ok: true });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus Cloudflare Tunnel',
    });
  }
});

router.get('/:id/plugins/cloudflare-tunnel/api/tunnels/:tunnelId/config', async (req, res) => {
  try {
    const { token, accountId } = await requireApiAuth(req.params.id);
    const tunnelId = assertValidTunnelId(req.params.tunnelId);
    const result = await cfRequest<{
      tunnel_id?: string;
      version?: number;
      config?: { ingress?: IngressRule[] };
    }>(
      token,
      'GET',
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`
    );
    res.json({
      tunnelId,
      version: result?.version ?? 0,
      ingress: result?.config?.ingress || [{ service: 'http_status:404' }],
    });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal membaca konfigurasi ingress tunnel',
    });
  }
});

router.put('/:id/plugins/cloudflare-tunnel/api/tunnels/:tunnelId/config', async (req, res) => {
  try {
    const { token, accountId } = await requireApiAuth(req.params.id);
    const tunnelId = assertValidTunnelId(req.params.tunnelId);
    const ingress = sanitizeIngressRules(req.body?.ingress);
    const syncDns = Boolean(req.body?.syncDns !== false);

    const updated = await cfRequest<{
      version?: number;
      config?: { ingress?: IngressRule[] };
    }>(
      token,
      'PUT',
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
      { config: { ingress } }
    );

    const dnsResults: Array<{ hostname: string; status: string; message: string }> = [];
    if (syncDns) {
      let zones: CloudflareZone[] = [];
      try {
        zones = await cfRequest<CloudflareZone[]>(
          token,
          'GET',
          `/zones?account.id=${encodeURIComponent(accountId)}&per_page=50`
        );
      } catch {
        zones = [];
      }
      const uniqueHosts = Array.from(
        new Set(ingress.map((r) => r.hostname).filter((h): h is string => Boolean(h)))
      );
      for (const host of uniqueHosts) {
        if (zones.length === 0) {
          dnsResults.push({
            hostname: host,
            status: 'skipped',
            message: 'Tidak dapat membaca Zones (cek izin Zone:Read / DNS:Edit pada token)',
          });
        } else {
          dnsResults.push(await ensureDnsCnameRecord(token, zones, host, tunnelId));
        }
      }
    }

    res.json({
      ok: true,
      version: updated?.version ?? 0,
      ingress: updated?.config?.ingress || ingress,
      dnsResults,
    });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    const rawMsg = err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi Public Hostname';
    const friendly = /remotely managed|config_src|local/i.test(rawMsg)
      ? `${rawMsg} — Tunnel ini bertipe lokal (config.yml), silakan kelola lewat tab "Tunnel Lokal (cert.pem)".`
      : rawMsg;
    res.status(status).json({ error: friendly });
  }
});

// Deploy remotely-managed tunnel onto target server using its connector token
router.post('/:id/plugins/cloudflare-tunnel/api/tunnels/:tunnelId/deploy', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const { token, accountId } = await requireApiAuth(deviceId);
    const tunnelId = assertValidTunnelId(req.params.tunnelId);
    const tunnelName = req.body?.name ? String(req.body.name).trim() : undefined;

    const connectorToken = await cfRequest<string>(
      token,
      'GET',
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/token`
    );
    if (!connectorToken || typeof connectorToken !== 'string') {
      throw new Error('Gagal mendapatkan connector token tunnel dari Cloudflare.');
    }

    const cmd = [
      'set -e',
      'CF_BIN=$(command -v cloudflared 2>/dev/null || ([ -x /usr/local/bin/cloudflared ] && echo /usr/local/bin/cloudflared) || true)',
      'if [ -z "$CF_BIN" ]; then echo "ERROR:NO_CLOUDFLARED"; exit 1; fi',
      'systemctl stop cloudflared 2>/dev/null || true',
      'if [ -f /etc/systemd/system/cloudflared.service ]; then "$CF_BIN" service uninstall >/dev/null 2>&1 || rm -f /etc/systemd/system/cloudflared.service; fi',
      `"$CF_BIN" service install ${shellQuote(connectorToken)} 2>&1`,
      'systemctl daemon-reload',
      'systemctl enable --now cloudflared 2>&1',
      'echo "ACTIVE=$(systemctl is-active cloudflared 2>/dev/null | head -n 1 || echo inactive)"',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 45000);
    if (out.stdout.includes('ERROR:NO_CLOUDFLARED')) {
      res.status(400).json({
        error: 'Binary cloudflared belum terpasang di server. Klik "Install cloudflared" terlebih dahulu.',
      });
      return;
    }
    if (out.code !== 0) {
      res.status(400).json({
        error:
          redactCloudflareTokens(out.stderr.trim() || out.stdout.trim()) ||
          'Gagal memasang service cloudflared dengan token tunnel.',
      });
      return;
    }

    cloudflareStore.saveApiAuth(deviceId, {
      selectedTunnelId: tunnelId,
      selectedTunnelName: tunnelName,
    });
    markPluginInstalledIfMissing(deviceId, true);
    res.json({
      ok: true,
      output: `Tunnel "${tunnelName || tunnelId}" berhasil dihubungkan dan service cloudflared aktif di server.`,
    });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    res.status(status).json({
      error: redactCloudflareTokens(
        err instanceof Error ? err.message : 'Gagal menjalankan tunnel di server'
      ),
    });
  }
});

export default router;
