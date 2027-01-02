import os from 'os';
import { Router } from 'express';
import {
  disconnectTelegram,
  isTelegramBootMonitorRunning,
  startTelegramBootNotifier,
  stopTelegramBootNotifier,
} from '../notifications/telegramBootNotifier';
import {
  getTelegramBotRuntimeStatus,
  stopTelegramBotController,
  syncTelegramBotController,
} from '../telegram/botController';
import { getPluginDefinition, PLUGIN_REGISTRY } from '../plugins/registry';
import { sshPool } from '../ssh/sshPool';
import { cloudflareStore } from '../store/cloudflareStore';
import { gdriveStore } from '../store/gdriveStore';
import { backupStore } from '../store/backupStore';
import {
  pluginStore,
  sanitizeCasaOsConfig,
  sanitizeDockerConfig,
  sanitizeWebStackConfig,
  sanitizeWifiNmcliConfig,
  type CasaOsConfig,
  type DockerConfig,
  type WebStackConfig,
  type WifiNmcliConfig,
} from '../store/pluginStore';
import { telegramBootStore } from '../store/telegramBootStore';
import { assertValidMountPoint, shellQuote } from '../utils/sanitize';

const router = Router();

const PROBE_CACHE_TTL_MS = 15_000;
type ProbeResult = Awaited<ReturnType<typeof probeHostUncached>>;
const probeCache = new Map<string, { expiresAt: number; data: ProbeResult }>();
const probeInFlight = new Map<string, Promise<ProbeResult>>();

function invalidateProbeCache(deviceId: string): void {
  probeCache.delete(deviceId);
}

// Auto-invalidate cached probe after any mutating plugin request succeeds
router.use('/:id/plugins', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const devId = req.params.id;
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 400) {
        invalidateProbeCache(devId);
      }
    });
  }
  next();
});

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

function normalizeSvcState(raw: string | undefined): string {
  const first = (raw || '').split(/\s+/)[0]?.trim();
  return first || 'inactive';
}

async function probeHost(deviceId: string, force = false): Promise<ProbeResult> {
  const now = Date.now();
  if (!force) {
    const cached = probeCache.get(deviceId);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }
    const existing = probeInFlight.get(deviceId);
    if (existing) return existing;
  }

  const p = probeHostUncached(deviceId)
    .then((data) => {
      probeCache.set(deviceId, { expiresAt: Date.now() + PROBE_CACHE_TTL_MS, data });
      return data;
    })
    .finally(() => {
      probeInFlight.delete(deviceId);
    });
  if (!force) {
    probeInFlight.set(deviceId, p);
  }
  return p;
}

async function probeHostUncached(deviceId: string) {
  const cmd = [
    'svc_state() { systemctl is-active "$1" 2>/dev/null | head -n 1 || echo inactive; }',
    'echo "===HOST==="',
    'echo "os=$(. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME:-Linux}" || echo Linux)"',
    'echo "arch=$(uname -m)"',
    'echo "memTotalKb=$(awk \'/MemTotal/{print $2}\' /proc/meminfo)"',
    'echo "memAvailKb=$(awk \'/MemAvailable/{print $2}\' /proc/meminfo)"',
    'DOCKER_INST=$(command -v docker >/dev/null 2>&1 && echo 1 || echo 0)',
    'echo "dockerInstalled=$DOCKER_INST"',
    'echo "casaosInstalled=$( (command -v casaos >/dev/null 2>&1 || [ -f /etc/casaos/gateway.ini ]) && echo 1 || echo 0 )"',
    'echo "nginxInstalled=$( command -v nginx >/dev/null 2>&1 && echo 1 || echo 0 )"',
    'echo "mariadbInstalled=$( (command -v mariadbd >/dev/null 2>&1 || command -v mysqld >/dev/null 2>&1) && echo 1 || echo 0 )"',
    'phpUnit=$(ls /lib/systemd/system/php*-fpm.service /etc/systemd/system/php*-fpm.service 2>/dev/null | head -n 1 | xargs -r basename | sed "s/\\.service$//")',
    'echo "phpFpmUnit=${phpUnit:-php8.2-fpm}"',
    'echo "nginxActive=$(svc_state nginx)"',
    'mariadbSt=$(svc_state mariadb)',
    'if [ "$mariadbSt" = "inactive" ]; then mariadbSt=$(svc_state mysql); fi',
    'echo "mariadbActive=$mariadbSt"',
    'echo "phpFpmActive=$(svc_state "${phpUnit:-php8.2-fpm}")"',
    'DOCKER_ST=$(if [ "$DOCKER_INST" = "1" ]; then svc_state docker; else echo inactive; fi)',
    'echo "dockerActive=$DOCKER_ST"',
    'casaSt=$(svc_state casaos)',
    'if [ "$casaSt" = "inactive" ]; then casaSt=$(svc_state casaos-gateway); fi',
    'echo "casaosActive=$casaSt"',
    'echo "devmonInstalled=$( ( [ -f /lib/systemd/system/devmon@.service ] || [ -f /etc/systemd/system/devmon@.service ] ) && echo 1 || echo 0 )"',
    'echo "devmonActive=$(svc_state devmon@devmon.service)"',
    'TS_INST=$(command -v tailscale >/dev/null 2>&1 && echo 1 || echo 0)',
    'echo "tailscaleInstalled=$TS_INST"',
    'TS_ST=$(if [ "$TS_INST" = "1" ]; then svc_state tailscaled; else echo inactive; fi)',
    'echo "tailscaleActive=$TS_ST"',
    'CF_BIN=$(command -v cloudflared 2>/dev/null || ls /usr/local/bin/cloudflared /usr/bin/cloudflared /usr/sbin/cloudflared /bin/cloudflared /snap/bin/cloudflared /opt/cloudflared/cloudflared "$HOME/.local/bin/cloudflared" 2>/dev/null | head -n 1 || true)',
    'CF_PROC=$(pgrep -x cloudflared >/dev/null 2>&1 && echo 1 || echo 0)',
    'CF_UNIT=$(ls /etc/systemd/system/cloudflared*.service /lib/systemd/system/cloudflared*.service /usr/lib/systemd/system/cloudflared*.service 2>/dev/null | head -n 1 | xargs -r basename || true)',
    'DOCKER_PS_RUN=""',
    'if [ "$DOCKER_INST" = "1" ] && [ "$DOCKER_ST" = "active" ]; then DOCKER_PS_RUN=$(timeout 2 docker ps --format "{{.Names}}|{{.Image}}" 2>/dev/null || true); fi',
    'CF_DOCKER_RUN=$(printf "%s\\n" "$DOCKER_PS_RUN" | grep -i "cloudflared" | head -n 1 || true)',
    'CF_DOCKER_ANY="$CF_DOCKER_RUN"',
    'CF_CFG=$(ls /etc/cloudflared/config.yml /etc/cloudflared/config.yaml /root/.cloudflared/config.yml /root/.cloudflared/config.yaml "$HOME/.cloudflared/config.yml" "$HOME/.cloudflared/config.yaml" /home/*/.cloudflared/config.yml /home/*/.cloudflared/config.yaml 2>/dev/null | head -n 1 || true)',
    'CF_CERT=$(ls /root/.cloudflared/cert.pem "$HOME/.cloudflared/cert.pem" /home/*/.cloudflared/cert.pem 2>/dev/null | head -n 1 || true)',
    'CF_JSON=$(ls /etc/cloudflared/*.json /root/.cloudflared/*.json "$HOME/.cloudflared"/*.json /home/*/.cloudflared/*.json 2>/dev/null | head -n 1 || true)',
    'CF_ACTIVE="inactive"',
    'if [ -n "$CF_UNIT" ]; then CF_ACTIVE=$(svc_state "$CF_UNIT"); fi',
    'if [ "$CF_ACTIVE" != "active" ] && { [ "$CF_PROC" = "1" ] || [ -n "$CF_DOCKER_RUN" ]; }; then CF_ACTIVE="active"; fi',
    'CF_INSTALLED=0',
    'if [ -n "$CF_BIN" ] || [ -n "$CF_UNIT" ] || [ -n "$CF_DOCKER_ANY" ] || [ -n "$CF_CFG" ] || [ -n "$CF_CERT" ] || [ -n "$CF_JSON" ] || [ "$CF_PROC" = "1" ]; then CF_INSTALLED=1; fi',
    'CF_MODE="none"',
    'if [ -n "$CF_DOCKER_RUN" ]; then CF_MODE="docker"; elif [ -n "$CF_UNIT" ] && [ "$CF_ACTIVE" = "active" ]; then CF_MODE="systemd"; elif [ "$CF_PROC" = "1" ]; then CF_MODE="process"; elif [ -n "$CF_DOCKER_ANY" ]; then CF_MODE="docker"; elif [ -n "$CF_UNIT" ]; then CF_MODE="systemd"; fi',
    'echo "cloudflaredInstalled=$CF_INSTALLED"',
    'echo "cloudflaredActive=$CF_ACTIVE"',
    'echo "cloudflaredCertExists=$([ -n "$CF_CERT" ] && echo 1 || echo 0)"',
    'echo "cloudflaredServiceInstalled=$([ -n "$CF_UNIT" ] && echo 1 || echo 0)"',
    'echo "cloudflaredMode=$CF_MODE"',
    'echo "cloudflaredUnit=$CF_UNIT"',
    'echo "cloudflaredDocker=$(echo "$CF_DOCKER_ANY" | cut -d"|" -f1)"',
    'echo "fluffychatInstalled=$( [ -f /var/www/fluffychat/index.html ] && echo 1 || echo 0 )"',
    'echo "fluffychatStandaloneActive=$(svc_state fluffychat-web.service)"',
    'echo "fluffychatStandaloneInstalled=$( [ -f /etc/systemd/system/fluffychat-web.service ] && echo 1 || echo 0 )"',
    'echo "fluffychatSiteEnabled=$( [ -L /etc/nginx/sites-enabled/fluffychat ] || [ -f /etc/nginx/sites-enabled/fluffychat ] || [ -f /etc/nginx/conf.d/fluffychat.conf ] && echo 1 || echo 0 )"',
    'FC_SC_PORT=$(grep -E "^Environment=PORT=" /etc/systemd/system/fluffychat-web.service 2>/dev/null | cut -d= -f3 | tr -d " \\r\\n" || true)',
    'FC_NG_PORT=$(grep -hE "^[[:space:]]*listen[[:space:]]+" /etc/nginx/sites-available/fluffychat /etc/nginx/conf.d/fluffychat.conf 2>/dev/null | head -n 1 | grep -oE "[0-9]+" | head -n 1 || true)',
    'echo "fluffychatPort=${FC_SC_PORT:-$FC_NG_PORT}"',
    'FC_HS=$(grep -oE \'"(defaultHomeserver|presetHomeserver)"[[:space:]]*:[[:space:]]*"[^"]*"\' /var/www/fluffychat/config.json 2>/dev/null | head -n 1 | sed -E \'s/.*"([^"]*)"$/\\1/\' || true)',
    'echo "fluffychatHomeserver=$FC_HS"',
    'echo "tailscaleIp=$( if [ "$TS_INST" = "1" ] && [ "$TS_ST" = "active" ]; then timeout 2 tailscale ip -4 2>/dev/null | head -n 1 || true; fi )"',
    'echo "sambaInstalled=$( (command -v smbd >/dev/null 2>&1 || [ -f /etc/samba/smb.conf ]) && echo 1 || echo 0 )"',
    'echo "smbdActive=$(svc_state smbd)"',
    'echo "nmbdActive=$(svc_state nmbd)"',
    'RC_INST=$(command -v rclone >/dev/null 2>&1 && echo 1 || echo 0)',
    'echo "rcloneInstalled=$RC_INST"',
    'echo "rcloneVersion=$(if [ "$RC_INST" = "1" ]; then rclone version 2>/dev/null | head -n 1 | tr -d "\\r" || true; fi)"',
    'echo "gdriveRemotes=$(if [ "$RC_INST" = "1" ]; then rclone listremotes --long 2>/dev/null | awk \'$2=="drive"{gsub(/:$/,"",$1); printf "%s%s",(n++?",":""),$1}\' || true; fi)"',
    'NM_INST=$(command -v nmcli >/dev/null 2>&1 && echo 1 || echo 0)',
    'echo "nmcliInstalled=$NM_INST"',
    'NM_ST=$(if [ "$NM_INST" = "1" ]; then svc_state NetworkManager; else echo inactive; fi)',
    'echo "nmActive=$NM_ST"',
    'echo "wifiRadio=$( if [ "$NM_INST" = "1" ] && [ "$NM_ST" = "active" ]; then timeout 2 nmcli radio wifi 2>/dev/null | head -n 1 || echo unknown; else echo unknown; fi )"',
    'echo "wifiSsid=$( if [ "$NM_INST" = "1" ] && [ "$NM_ST" = "active" ]; then timeout 2 nmcli -t -f NAME,TYPE con show --active 2>/dev/null | grep -E ":(802-11-wireless|wifi)$" | head -n 1 | cut -d: -f1 || true; fi )"',
    'btDev=$(ls -1 /sys/class/bluetooth/ 2>/dev/null | head -n 1 || true)',
    'echo "btDevice=$btDev"',
    'echo "btHardware=$( [ -n "$btDev" ] && echo 1 || echo 0 )"',
    'echo "bluezInstalled=$( (command -v bluetoothctl >/dev/null 2>&1 || [ -f /lib/systemd/system/bluetooth.service ] || [ -f /etc/systemd/system/bluetooth.service ]) && echo 1 || echo 0 )"',
    'echo "btActive=$(svc_state bluetooth)"',
    'if command -v rfkill >/dev/null 2>&1 && [ -n "$btDev" ]; then echo "btBlocked=$(rfkill list bluetooth 2>/dev/null | grep -qi "Soft blocked: yes" && echo 1 || echo 0)"; else echo "btBlocked=0"; fi',
    'echo "casaosPort=$( grep -E "^port[[:space:]]*=" /etc/casaos/gateway.ini 2>/dev/null | head -n 1 | cut -d= -f2 | tr -d " \\t\\r\\n" )"',
    'echo "aapanelApacheDetected=$( [ -x /www/server/apache/bin/httpd ] && echo 1 || echo 0 )"',
    'echo "aapanelApacheActive=$( pgrep -x httpd >/dev/null 2>&1 && echo active || echo inactive )"',
    'echo "aapanelNginxBin=$( { [ -x /www/server/nginx/sbin/nginx ] || command -v nginx >/dev/null 2>&1; } && echo 1 || echo 0 )"',
    'echo "aapanelDetected=$( { [ -x /www/server/apache/bin/httpd ] || [ -x /www/server/nginx/sbin/nginx ] || [ -d /www/server/panel/vhost/apache ] || [ -d /www/server/panel/vhost/nginx ] || [ -d /www/wwwroot ]; } && echo 1 || echo 0 )"',
    'aapanelWebServer="nginx"',
    'if [ -x /www/server/apache/bin/httpd ] && { { [ ! -x /www/server/nginx/sbin/nginx ] && ! command -v nginx >/dev/null 2>&1; } || { pgrep -x httpd >/dev/null 2>&1 && ! pgrep -x nginx >/dev/null 2>&1; }; }; then aapanelWebServer="apache"; fi',
    'echo "aapanelWebServer=$aapanelWebServer"',
    'if [ "$aapanelWebServer" = "apache" ]; then echo "aapanelVhostCount=$( grep -l "<VirtualHost" /www/server/panel/vhost/apache/*.conf 2>/dev/null | wc -l )"; else echo "aapanelVhostCount=$( ls -1 /www/server/panel/vhost/nginx/*.conf 2>/dev/null | wc -l )"; fi',
    'echo "aapanelWwwrootCount=$( ls -1d /www/wwwroot/* 2>/dev/null | wc -l )"',
    'echo "dockerDataRoot=$( if [ -f /etc/docker/daemon.json ]; then grep -o \'"data-root"[[:space:]]*:[[:space:]]*"[^"]*"\' /etc/docker/daemon.json 2>/dev/null | cut -d\'"\' -f4; fi )"',
    'DF_OUT=$(df -P -B1 2>/dev/null || true)',
    'echo "===ROOT_DF==="',
    'printf "%s\\n" "$DF_OUT" | awk \'$6=="/"{print; exit}\'',
    'echo "===USB_MOUNTS==="',
    'printf "%s\\n" "$DF_OUT" | awk \'$6 ~ /^\\/mnt\\// {print $6"|"$2"|"$3"|"$4"|"$5}\'',
    'echo "===PORTS==="',
    'ss -tlnp 2>/dev/null | awk \'NR>1 {print $4"|"$6}\' | grep -E ":(80|443|81|8080)\\|" || true',
    'echo "===CONTAINERS==="',
    'if [ -n "$DOCKER_PS_RUN" ]; then printf "%s\\n" "$DOCKER_PS_RUN" | cut -d"|" -f1; fi',
    'echo "===CASAOS_UNITS==="',
    'for u in casaos-gateway casaos-message-bus casaos-local-storage casaos-user-service casaos-app-management casaos; do',
    '  if [ -f "/lib/systemd/system/${u}.service" ] || [ -f "/etc/systemd/system/${u}.service" ]; then echo "$u"; fi',
    'done',
  ].join('\n');

  const res = await sshPool.exec(deviceId, cmd, 30000);
  const host = parseKeyValues(extractSection(res.stdout, 'HOST'));
  const rootParts = extractSection(res.stdout, 'ROOT_DF').split(/\s+/);
  const rootSize = Number(rootParts[1]) || 0;
  const rootUsed = Number(rootParts[2]) || 0;
  const rootAvail = Number(rootParts[3]) || 0;
  const rootUsePercent = rootSize > 0 ? Math.round((rootUsed / rootSize) * 1000) / 10 : 0;

  const usbMounts = extractSection(res.stdout, 'USB_MOUNTS')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [mount, size, used, avail, pct] = line.split('|');
      return {
        mount,
        sizeBytes: Number(size) || 0,
        usedBytes: Number(used) || 0,
        availBytes: Number(avail) || 0,
        usePercent: parseFloat(String(pct || '0').replace('%', '')) || 0,
      };
    });

  const busyPorts = extractSection(res.stdout, 'PORTS')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [addr, proc] = line.split('|');
      const portMatch = addr?.match(/:(\d+)$/);
      const procMatch = proc?.match(/"([^"]+)"/);
      return {
        port: portMatch ? Number(portMatch[1]) : 0,
        address: addr || '',
        process: procMatch ? procMatch[1] : proc || 'unknown',
      };
    })
    .filter((p) => p.port > 0);

  const runningContainers = extractSection(res.stdout, 'CONTAINERS')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const casaosUnits = extractSection(res.stdout, 'CASAOS_UNITS')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const nginxState = normalizeSvcState(host.nginxActive);
  const mariadbState = normalizeSvcState(host.mariadbActive);
  const phpFpmState = normalizeSvcState(host.phpFpmActive);
  const dockerState = normalizeSvcState(host.dockerActive);
  const casaosState = normalizeSvcState(host.casaosActive);
  const devmonInstalled = parseBool(host.devmonInstalled);
  const devmonState = normalizeSvcState(host.devmonActive);
  const tailscaleState = normalizeSvcState(host.tailscaleActive);
  const cloudflaredState = normalizeSvcState(host.cloudflaredActive);
  const smbdState = normalizeSvcState(host.smbdActive);
  const nmbdState = normalizeSvcState(host.nmbdActive);
  const nmState = normalizeSvcState(host.nmActive);
  const phpFpmUnit = host.phpFpmUnit || 'php8.2-fpm';

  const casaosPort = Number(host.casaosPort) || 0;
  const nginxInstalled = parseBool(host.nginxInstalled);
  const mariadbInstalled = parseBool(host.mariadbInstalled);
  const dockerInstalled = parseBool(host.dockerInstalled);
  const casaosInstalled = parseBool(host.casaosInstalled);
  const tailscaleInstalled = parseBool(host.tailscaleInstalled);
  const cloudflaredInstalled = parseBool(host.cloudflaredInstalled);
  const cloudflaredCertExists = parseBool(host.cloudflaredCertExists);
  const cloudflaredServiceInstalled = parseBool(host.cloudflaredServiceInstalled);
  const cloudflaredMode = (host.cloudflaredMode || 'none').trim() || 'none';
  const cloudflaredUnit = (host.cloudflaredUnit || '').trim() || null;
  const cloudflaredDocker = (host.cloudflaredDocker || '').trim() || null;
  const fluffychatInstalled = parseBool(host.fluffychatInstalled);
  const fluffychatStandaloneInstalled = parseBool(host.fluffychatStandaloneInstalled);
  const fluffychatStandaloneActive = normalizeSvcState(host.fluffychatStandaloneActive);
  const fluffychatSiteEnabled = parseBool(host.fluffychatSiteEnabled);
  const fluffychatPort = Number(host.fluffychatPort) || 8088;
  const fluffychatHomeserver = (host.fluffychatHomeserver || '').trim() || null;
  const tailscaleIp = (host.tailscaleIp || '').trim() || null;
  const sambaInstalled = parseBool(host.sambaInstalled);
  const rcloneInstalled = parseBool(host.rcloneInstalled);
  const rcloneVersion = (host.rcloneVersion || '').trim();
  const gdriveRemotes = (host.gdriveRemotes || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const nmcliInstalled = parseBool(host.nmcliInstalled);
  const wifiRadio = (host.wifiRadio || 'unknown').trim().toLowerCase();
  const wifiSsid = (host.wifiSsid || '').trim() || null;
  const btDevice = (host.btDevice || '').trim() || null;
  const btHardware = parseBool(host.btHardware);
  const bluezInstalled = parseBool(host.bluezInstalled);
  const btActive = normalizeSvcState(host.btActive);
  const btBlocked = parseBool(host.btBlocked);
  const btRunning = btHardware && !btBlocked && (bluezInstalled ? btActive === 'active' : true);
  const aapanelDetected = parseBool(host.aapanelDetected);
  const aapanelWebServer: 'apache' | 'nginx' = host.aapanelWebServer === 'apache' ? 'apache' : 'nginx';
  const aapanelApacheActive = normalizeSvcState(host.aapanelApacheActive);
  const aapanelVhostCount = Number(host.aapanelVhostCount) || 0;
  const aapanelWwwrootCount = Number(host.aapanelWwwrootCount) || 0;

  const casaosWarnings: string[] = [];
  if (casaosPort === 80 && nginxState === 'active') {
    casaosWarnings.push(
      'Port CasaOS :80 bentrok karena Nginx (Web Stack) sedang aktif. Matikan Web Stack atau ubah port CasaOS ke :81.'
    );
  }

  const dockerWarnings: string[] = [];
  if (rootAvail > 0 && rootAvail < 1024 * 1024 * 1024) {
    dockerWarnings.push(
      'Ruang kosong eMMC / kurang dari 1 GB — disarankan arahkan Docker data-root ke USB /mnt/*.'
    );
  }

  return {
    os: host.os || 'Linux',
    arch: host.arch || 'unknown',
    memTotalBytes: (Number(host.memTotalKb) || 0) * 1024,
    memAvailBytes: (Number(host.memAvailKb) || 0) * 1024,
    rootDisk: {
      sizeBytes: rootSize,
      usedBytes: rootUsed,
      availBytes: rootAvail,
      usePercent: rootUsePercent,
    },
    usbMounts,
    nginxInstalled,
    mariadbInstalled,
    phpFpmUnit,
    dockerInstalled,
    casaosInstalled,
    tailscaleInstalled,
    cloudflaredInstalled,
    cloudflaredCertExists,
    cloudflaredServiceInstalled,
    cloudflaredMode,
    cloudflaredUnit,
    cloudflaredDocker,
    fluffychatInstalled,
    fluffychatStandaloneInstalled,
    fluffychatStandaloneActive,
    fluffychatSiteEnabled,
    fluffychatPort,
    fluffychatHomeserver,
    tailscaleIp,
    sambaInstalled,
    rcloneInstalled,
    rcloneVersion,
    gdriveRemotes,
    nmcliInstalled,
    wifiRadio,
    wifiSsid,
    btDevice,
    btHardware,
    bluezInstalled,
    btBlocked,
    btRunning,
    aapanelDetected,
    aapanelWebServer,
    aapanelApacheActive,
    aapanelVhostCount,
    aapanelWwwrootCount,
    casaosPort: casaosPort || null,
    dockerDataRoot: host.dockerDataRoot || null,
    casaosUnits,
    devmonInstalled,
    devmonActive: devmonState === 'active',
    runningContainers,
    busyPorts,
    services: {
      nginx: nginxState,
      mariadb: mariadbState,
      phpFpm: phpFpmState,
      docker: dockerState,
      casaos: casaosState,
      tailscaled: tailscaleState,
      cloudflared: cloudflaredState,
      smbd: smbdState,
      nmbd: nmbdState,
      networkManager: nmState,
      bluetooth: btActive,
    },
    webRunning: nginxState === 'active' || mariadbState === 'active' || phpFpmState === 'active',
    casaosRunning: casaosState === 'active',
    dockerRunning: dockerState === 'active',
    tunnelRunning: tailscaleState === 'active' || cloudflaredState === 'active',
    sambaRunning: smbdState === 'active' || nmbdState === 'active',
    wifiRunning: nmState === 'active' && wifiRadio !== 'disabled',
    casaosWarnings,
    dockerWarnings,
  };
}

function buildDevmonCommand(op: 'start' | 'stop'): string {
  const unitCheck =
    '[ -f /lib/systemd/system/devmon@.service ] || [ -f /etc/systemd/system/devmon@.service ]';
  if (op === 'start') {
    return `if ${unitCheck}; then systemctl start devmon@devmon.service 2>/dev/null || true; echo "start:devmon@devmon.service"; fi`;
  }
  return `if ${unitCheck}; then systemctl stop devmon@devmon.service 2>/dev/null || true; systemctl disable devmon@devmon.service 2>/dev/null || true; echo "stop:devmon@devmon.service"; fi`;
}

function buildServiceCommand(op: 'start' | 'stop' | 'enable' | 'disable', services: string[]): string {
  const list = services.map((s) => shellQuote(s)).join(' ');
  return [
    `for s in ${list}; do`,
    '  if [ -f "/lib/systemd/system/${s}.service" ] || [ -f "/etc/systemd/system/${s}.service" ] || [ -f "/lib/systemd/system/${s}.socket" ] || [ -f "/etc/systemd/system/${s}.socket" ] || [ -f "/lib/systemd/system/${s}" ] || [ -f "/etc/systemd/system/${s}" ]; then',
    `    systemctl ${op} "$s" 2>/dev/null || true`,
    `    echo "${op}:$s"`,
    '  fi',
    'done',
  ].join('\n');
}

function parseNmcliEscapedLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      current += line[i + 1];
      i++;
    } else if (ch === ':') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

// 1) List all plugins for a device (catalog + saved state + live auto-detect)
router.get('/:id/plugins', async (req, res) => {
  const deviceId = req.params.id;
  const savedList = pluginStore.listByDevice(deviceId);
  const savedMap = new Map(savedList.map((s) => [s.pluginId, s]));

  let hostProbe: Awaited<ReturnType<typeof probeHost>> | null = null;
  let probeError: string | null = null;
  try {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    hostProbe = await probeHost(deviceId, forceRefresh);
  } catch (err) {
    probeError = err instanceof Error ? err.message : 'Gagal membaca status STB';
  }

  const plugins = PLUGIN_REGISTRY.map((def) => {
    const saved = savedMap.get(def.id) || null;

    if (def.id === 'web-stack') {
      const detectedInstalled = Boolean(
        hostProbe && (hostProbe.nginxInstalled || hostProbe.mariadbInstalled)
      );
      const installed = Boolean(saved?.installed) || detectedInstalled;
      const enabled = installed
        ? hostProbe
          ? hostProbe.webRunning
          : Boolean(saved?.enabled)
        : false;
      const cfg = sanitizeWebStackConfig(
        (saved?.config as Partial<WebStackConfig>) || {
          webServices: ['nginx', 'mariadb', hostProbe?.phpFpmUnit || 'php8.2-fpm'],
        }
      );
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: cfg,
        live: hostProbe
          ? {
              os: hostProbe.os,
              arch: hostProbe.arch,
              memTotalBytes: hostProbe.memTotalBytes,
              memAvailBytes: hostProbe.memAvailBytes,
              nginxInstalled: hostProbe.nginxInstalled,
              mariadbInstalled: hostProbe.mariadbInstalled,
              phpFpmUnit: hostProbe.phpFpmUnit,
              running: hostProbe.webRunning,
              services: {
                nginx: hostProbe.services.nginx,
                mariadb: hostProbe.services.mariadb,
                phpFpm: hostProbe.services.phpFpm,
              },
              warnings: [],
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'casaos') {
      const detectedInstalled = Boolean(hostProbe && hostProbe.casaosInstalled);
      const installed = Boolean(saved?.installed) || detectedInstalled;
      const enabled = installed
        ? hostProbe
          ? hostProbe.casaosRunning
          : Boolean(saved?.enabled)
        : false;
      const savedCfg = (saved?.config as Partial<CasaOsConfig>) || {};
      const cfg = sanitizeCasaOsConfig({
        ...savedCfg,
        casaosPort: savedCfg.casaosPort ?? hostProbe?.casaosPort ?? 81,
        casaosServices:
          savedCfg.casaosServices && savedCfg.casaosServices.length > 0
            ? savedCfg.casaosServices
            : hostProbe && hostProbe.casaosUnits.length > 0
            ? hostProbe.casaosUnits
            : undefined,
      });
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: cfg,
        live: hostProbe
          ? {
              os: hostProbe.os,
              arch: hostProbe.arch,
              casaosInstalled: hostProbe.casaosInstalled,
              casaosPort: hostProbe.casaosPort,
              casaosUnits: hostProbe.casaosUnits,
              devmonInstalled: hostProbe.devmonInstalled,
              devmonActive: hostProbe.devmonActive,
              running: hostProbe.casaosRunning,
              services: {
                casaos: hostProbe.services.casaos,
              },
              warnings: hostProbe.casaosWarnings,
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'docker') {
      const detectedInstalled = Boolean(hostProbe && hostProbe.dockerInstalled);
      const installed = Boolean(saved?.installed) || detectedInstalled;
      const enabled = installed
        ? hostProbe
          ? hostProbe.dockerRunning
          : Boolean(saved?.enabled)
        : false;
      const savedCfg = (saved?.config as Partial<DockerConfig>) || {};
      const cfg = sanitizeDockerConfig({
        ...savedCfg,
        dockerDataRoot: savedCfg.dockerDataRoot ?? hostProbe?.dockerDataRoot ?? undefined,
      });
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: cfg,
        live: hostProbe
          ? {
              os: hostProbe.os,
              arch: hostProbe.arch,
              rootDisk: hostProbe.rootDisk,
              usbMounts: hostProbe.usbMounts,
              dockerInstalled: hostProbe.dockerInstalled,
              dockerDataRoot: hostProbe.dockerDataRoot,
              runningContainers: hostProbe.runningContainers,
              running: hostProbe.dockerRunning,
              services: {
                docker: hostProbe.services.docker,
              },
              warnings: hostProbe.dockerWarnings,
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'samba-nas') {
      const detectedInstalled = Boolean(hostProbe && hostProbe.sambaInstalled);
      const installed = Boolean(saved?.installed) || detectedInstalled;
      const enabled = installed
        ? hostProbe
          ? hostProbe.sambaRunning
          : Boolean(saved?.enabled)
        : false;
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: saved?.config || {},
        live: hostProbe
          ? {
              sambaInstalled: hostProbe.sambaInstalled,
              running: hostProbe.sambaRunning,
              services: {
                smbd: hostProbe.services.smbd,
                nmbd: hostProbe.services.nmbd,
              },
              warnings: [],
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'gdrive-backup') {
      const gdriveRemotes = hostProbe?.gdriveRemotes || [];
      const detectedInstalled = Boolean(hostProbe?.rcloneInstalled || gdriveRemotes.length > 0);
      const installed = Boolean(saved?.installed) || detectedInstalled;
      const hasRemotes = gdriveRemotes.length > 0;
      const enabled = installed ? (saved ? Boolean(saved.enabled) && hasRemotes : hasRemotes) : false;
      const backupCount = backupStore
        .listByDevice(deviceId)
        .filter((b) => Boolean(b.rcloneRemote && gdriveRemotes.some((r) => b.rcloneRemote!.startsWith(`${r}:`))))
        .length;
      return {
        ...def,
        installed,
        enabled: installed && (saved ? Boolean(saved.enabled) : hasRemotes),
        status: !installed
          ? 'not_installed'
          : (saved ? Boolean(saved.enabled) : hasRemotes) && hasRemotes
            ? 'active'
            : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: saved?.config || {},
        live: hostProbe
          ? {
              rcloneInstalled: hostProbe.rcloneInstalled,
              rcloneVersion: hostProbe.rcloneVersion,
              remotes: gdriveRemotes,
              remoteCount: gdriveRemotes.length,
              backupJobCount: backupCount,
              warnings: [],
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'wifi-nmcli') {
      const detectedInstalled = Boolean(hostProbe && hostProbe.nmcliInstalled);
      const installed = Boolean(saved?.installed) || detectedInstalled;
      const enabled = installed
        ? hostProbe
          ? hostProbe.wifiRunning
          : Boolean(saved?.enabled)
        : false;
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: saved?.config || {},
        live: hostProbe
          ? {
              nmcliInstalled: hostProbe.nmcliInstalled,
              wifiRadio: hostProbe.wifiRadio,
              wifiSsid: hostProbe.wifiSsid,
              running: hostProbe.wifiRunning,
              services: {
                networkManager: hostProbe.services.networkManager,
              },
              warnings: [],
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'bluetooth') {
      const detectedInstalled = Boolean(hostProbe && (hostProbe.btHardware || hostProbe.bluezInstalled));
      const installed = Boolean(saved?.installed) || detectedInstalled;
      // Default mati: hanya dianggap aktif jika secara eksplisit diaktifkan & tidak diblokir rfkill
      const enabled = installed
        ? hostProbe
          ? Boolean(saved ? saved.enabled && !hostProbe.btBlocked : hostProbe.services.bluetooth === 'active' && !hostProbe.btBlocked)
          : Boolean(saved?.enabled)
        : false;
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: saved?.config || {},
        live: hostProbe
          ? {
              btHardware: hostProbe.btHardware,
              btDevice: hostProbe.btDevice,
              bluezInstalled: hostProbe.bluezInstalled,
              btBlocked: hostProbe.btBlocked,
              running: enabled,
              services: {
                bluetooth: hostProbe.services.bluetooth,
              },
              warnings: [],
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'tunnel-helper') {
      const detectedInstalled = Boolean(
        hostProbe && (hostProbe.tailscaleInstalled || hostProbe.cloudflaredInstalled)
      );
      const installed = Boolean(saved?.installed) || detectedInstalled;
      const enabled = installed
        ? hostProbe
          ? hostProbe.tunnelRunning
          : Boolean(saved?.enabled)
        : false;
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: saved?.config || {},
        live: hostProbe
          ? {
              tailscaleInstalled: hostProbe.tailscaleInstalled,
              cloudflaredInstalled: hostProbe.cloudflaredInstalled,
              tailscaleIp: hostProbe.tailscaleIp,
              running: hostProbe.tunnelRunning,
              services: {
                tailscaled: hostProbe.services.tailscaled,
                cloudflared: hostProbe.services.cloudflared,
              },
              warnings: [],
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'cloudflare-tunnel') {
      const cfAuth = cloudflareStore.getPublic(deviceId);
      const detectedInstalled = Boolean(
        hostProbe &&
          (hostProbe.cloudflaredInstalled ||
            hostProbe.cloudflaredCertExists ||
            hostProbe.cloudflaredServiceInstalled)
      );
      const installed = Boolean(saved?.installed) || detectedInstalled || cfAuth.connected;
      const enabled = installed
        ? hostProbe
          ? hostProbe.services.cloudflared === 'active'
          : Boolean(saved?.enabled)
        : false;
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: {},
        live: hostProbe
          ? {
              cloudflaredInstalled: hostProbe.cloudflaredInstalled,
              cloudflaredCertExists: hostProbe.cloudflaredCertExists,
              cloudflaredServiceInstalled: hostProbe.cloudflaredServiceInstalled,
              cloudflaredMode: hostProbe.cloudflaredMode,
              cloudflaredUnit: hostProbe.cloudflaredUnit,
              cloudflaredDocker: hostProbe.cloudflaredDocker,
              apiConnected: cfAuth.connected,
              accountName: cfAuth.accountName,
              selectedTunnelName: cfAuth.selectedTunnelName,
              running: hostProbe.services.cloudflared === 'active',
              services: {
                cloudflared: hostProbe.services.cloudflared,
              },
              warnings: [],
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'fluffychat') {
      const detectedInstalled = Boolean(hostProbe && hostProbe.fluffychatInstalled);
      const installed = Boolean(saved?.installed) || detectedInstalled;
      const nginxRunning = hostProbe?.services.nginx === 'active';
      const siteEnabled = Boolean(hostProbe?.fluffychatSiteEnabled);
      const standaloneRunning = hostProbe?.fluffychatStandaloneActive === 'active';
      const isRunning = standaloneRunning || (siteEnabled && nginxRunning);
      const enabled = installed ? (hostProbe ? isRunning : Boolean(saved?.enabled)) : false;
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: saved?.config || {},
        live: hostProbe
          ? {
              fluffychatInstalled: hostProbe.fluffychatInstalled,
              fluffychatSiteEnabled: hostProbe.fluffychatSiteEnabled,
              fluffychatPort: hostProbe.fluffychatPort,
              fluffychatHomeserver: hostProbe.fluffychatHomeserver,
              fluffychatMode: hostProbe.fluffychatStandaloneInstalled ? 'standalone' : hostProbe.fluffychatSiteEnabled ? 'nginx' : 'none',
              nginxInstalled: hostProbe.nginxInstalled,
              running: isRunning,
              services: {
                nginx: hostProbe.services.nginx,
                standalone: hostProbe.fluffychatStandaloneActive,
              },
              warnings: [],
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'aapanel-legacy') {
      const detectedInstalled = Boolean(hostProbe && hostProbe.aapanelDetected);
      const installed = Boolean(saved?.installed) || detectedInstalled;
      const webServer = hostProbe?.aapanelWebServer || 'nginx';
      const activeState =
        webServer === 'apache'
          ? hostProbe?.aapanelApacheActive || 'inactive'
          : hostProbe?.services.nginx || 'inactive';
      const enabled = installed
        ? hostProbe
          ? activeState === 'active'
          : Boolean(saved?.enabled)
        : false;
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || null,
        updatedAt: saved?.updatedAt || null,
        config: saved?.config || {},
        live: hostProbe
          ? {
              aapanelDetected: hostProbe.aapanelDetected,
              webServer,
              vhostCount: hostProbe.aapanelVhostCount,
              wwwrootCount: hostProbe.aapanelWwwrootCount,
              running: activeState === 'active',
              services: {
                nginx: hostProbe.services.nginx,
                apache: hostProbe.aapanelApacheActive,
              },
              warnings: [],
            }
          : null,
        probeError,
      };
    }

    if (def.id === 'telegram-notify') {
      const tgCfg = telegramBootStore.getRaw();
      const connected = telegramBootStore.isConnected(tgCfg);
      // Jika sudah tersimpan eksplisit (termasuk uninstalled=false), ikuti status itu.
      // Jika belum pernah tercatat (pengguna lama yang sudah terhubung), anggap terpasang.
      const installed = saved ? Boolean(saved.installed) : connected;
      const enabled = installed ? Boolean(tgCfg.enabled) : false;
      const monitorRunning = isTelegramBootMonitorRunning();
      return {
        ...def,
        installed,
        enabled,
        status: !installed ? 'not_installed' : enabled ? 'active' : 'disabled',
        installedAt: saved?.installedAt || (connected ? tgCfg.connectedAt || null : null),
        updatedAt: saved?.updatedAt || tgCfg.updatedAt || null,
        config: {},
        live: {
          connected,
          hasBotToken: Boolean(tgCfg.encryptedBotToken),
          botUsername: tgCfg.botUsername || '',
          accountName: tgCfg.accountName || '',
          accountUsername: tgCfg.accountUsername || '',
          hostname: os.hostname() || 'localhost',
          monitorRunning,
          controlEnabled: Boolean(tgCfg.controlEnabled),
          botControlRunning: getTelegramBotRuntimeStatus().running,
          lastSentAt: tgCfg.lastSentAt || null,
          lastError: tgCfg.lastError || null,
          warnings: [],
        },
        probeError: null,
      };
    }

    return {
      ...def,
      installed: Boolean(saved?.installed),
      enabled: Boolean(saved?.enabled),
      status: def.comingSoon
        ? 'coming_soon'
        : saved?.installed
        ? saved.enabled
          ? 'active'
          : 'disabled'
        : 'not_installed',
      installedAt: saved?.installedAt || null,
      updatedAt: saved?.updatedAt || null,
      config: saved?.config || {},
      live: null,
      probeError: null,
    };
  });

  res.json({ plugins });
});

// 2) Pre-flight check for a plugin
router.get('/:id/plugins/:pluginId/preflight', async (req, res) => {
  if (req.params.pluginId === 'telegram-notify') {
    const tgCfg = telegramBootStore.getRaw();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    res.json({
      os: `${os.type()} ${os.release()} (Host Panel)`,
      arch: os.arch(),
      memTotalBytes: totalMem,
      memAvailBytes: freeMem,
      rootDisk: { sizeBytes: 0, usedBytes: 0, availBytes: 0, usePercent: 0 },
      usbMounts: [],
      nginxInstalled: false,
      mariadbInstalled: false,
      phpFpmUnit: 'php8.2-fpm',
      dockerInstalled: false,
      casaosInstalled: false,
      tailscaleInstalled: false,
      cloudflaredInstalled: false,
      tailscaleIp: null,
      sambaInstalled: false,
      nmcliInstalled: false,
      wifiSsid: null,
      casaosPort: null,
      dockerDataRoot: null,
      casaosUnits: [],
      runningContainers: [],
      busyPorts: [],
      services: {
        nginx: 'inactive',
        mariadb: 'inactive',
        phpFpm: 'inactive',
        docker: 'inactive',
        casaos: 'inactive',
        tailscaled: 'inactive',
        cloudflared: 'inactive',
        smbd: 'inactive',
        nmbd: 'inactive',
        networkManager: 'inactive',
      },
      webRunning: false,
      casaosRunning: false,
      dockerRunning: false,
      tunnelRunning: false,
      sambaRunning: false,
      wifiRunning: false,
      casaosWarnings: [],
      dockerWarnings: [],
      telegramConnected: telegramBootStore.isConnected(tgCfg),
      telegramEnabled: Boolean(tgCfg.enabled),
      telegramBotUsername: tgCfg.botUsername || '',
      telegramMonitorRunning: isTelegramBootMonitorRunning(),
    });
    return;
  }
  try {
    const hostProbe = await probeHost(req.params.id);
    res.json(hostProbe);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal menjalankan pre-flight check',
    });
  }
});

function buildWifiOptimizeCommand(routeMetric: number): string {
  const safeMetric = Number.isInteger(routeMetric) && routeMetric >= -1 && routeMetric <= 65535 ? routeMetric : 600;
  return [
    'if ! command -v nmcli >/dev/null 2>&1; then echo "ERROR:NO_NMCLI"; exit 1; fi',
    'if [ "$(systemctl is-enabled NetworkManager 2>/dev/null | head -n 1 || echo unknown)" != "enabled" ]; then',
    '  systemctl enable NetworkManager >/dev/null 2>&1 || true',
    '  echo "FIX:NM_ENABLED"',
    'else',
    '  echo "OK:NM_ENABLED"',
    'fi',
    'if command -v rfkill >/dev/null 2>&1; then',
    '  if rfkill list wifi 2>/dev/null | grep -qi "Soft blocked: yes"; then',
    '    rfkill unblock wifi 2>/dev/null || true',
    '    echo "FIX:RFKILL_UNBLOCKED"',
    '  else',
    '    echo "OK:RFKILL_CLEAR"',
    '  fi',
    'fi',
    'nmcli radio wifi on >/dev/null 2>&1 || true',
    'echo "OK:RADIO_ON"',
    'if [ -d /etc/NetworkManager/conf.d ]; then',
    '  if grep -rEq "^[[:space:]]*wifi\\.powersave[[:space:]]*=[[:space:]]*2([[:space:]]|$)" /etc/NetworkManager/conf.d/*.conf 2>/dev/null; then',
    '    echo "OK:POWERSAVE_OFF"',
    '  else',
    '    cat > /etc/NetworkManager/conf.d/99-mylight-wifi-stability.conf <<\'EOF\'',
    '[connection]',
    'wifi.powersave = 2',
    '',
    '[device]',
    'wifi.scan-rand-mac-address = no',
    'EOF',
    '    nmcli general reload conf >/dev/null 2>&1 || true',
    '    echo "FIX:POWERSAVE_CONF_WRITTEN"',
    '  fi',
    'fi',
    'HAS_ETH=$(nmcli -t -f TYPE,STATE dev status 2>/dev/null | grep -E "^ethernet:(connected|connecting|disconnected)" || true)',
    'if [ -n "$HAS_ETH" ]; then',
    '  nmcli -t -f UUID,TYPE con show 2>/dev/null | grep -E ":(802-11-wireless|wifi)$" | cut -d: -f1 | while IFS= read -r u; do',
    '    [ -z "$u" ] && continue',
    '    m=$(nmcli -g ipv4.route-metric con show uuid "$u" 2>/dev/null | head -n 1 || true)',
    `    if [ -z "$m" ] || [ "$m" = "-1" ] || [ "$m" -lt 200 ] 2>/dev/null; then`,
    `      nmcli con mod uuid "$u" ipv4.route-metric ${safeMetric} >/dev/null 2>&1 || true`,
    `      echo "FIX:METRIC_${safeMetric}=$u"`,
    '    fi',
    '  done',
    'fi',
    'echo "OPTIMIZE_DONE"',
  ].join('\n');
}

// 2b) WiFi Manager: hardware, radio, LAN-safety, conflicts & saved WiFi profiles
router.get('/:id/plugins/wifi-nmcli/status', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cmd = [
      'echo "===META==="',
      'echo "nmcliInstalled=$( command -v nmcli >/dev/null 2>&1 && echo 1 || echo 0 )"',
      'echo "nmcliVersion=$( command -v nmcli >/dev/null 2>&1 && nmcli -v 2>/dev/null | head -n 1 || true )"',
      'echo "nmActive=$( systemctl is-active NetworkManager 2>/dev/null | head -n 1 || echo inactive )"',
      'echo "nmEnabled=$( systemctl is-enabled NetworkManager 2>/dev/null | head -n 1 || echo unknown )"',
      'echo "wifiRadio=$( command -v nmcli >/dev/null 2>&1 && nmcli radio wifi 2>/dev/null | head -n 1 || echo unknown )"',
      'wIface=$(command -v nmcli >/dev/null 2>&1 && nmcli -t -f DEVICE,TYPE dev status 2>/dev/null | awk -F: \'$2=="wifi"{print $1; exit}\' || true)',
      'if [ -n "$wIface" ] && [ -e "/sys/class/net/$wIface/device/driver" ]; then',
      '  echo "wifiDriver=$(basename "$(readlink -f "/sys/class/net/$wIface/device/driver")")"',
      'else',
      '  echo "wifiDriver="',
      'fi',
      'if [ -d /etc/NetworkManager/conf.d ] && grep -rEq "^[[:space:]]*wifi\\.powersave[[:space:]]*=[[:space:]]*2([[:space:]]|$)" /etc/NetworkManager/conf.d/*.conf 2>/dev/null; then',
      '  echo "powersaveDisabled=1"',
      'else',
      '  echo "powersaveDisabled=0"',
      'fi',
      'npRend=$(ls /etc/netplan/*.yaml >/dev/null 2>&1 && grep -hE "^[[:space:]]*renderer:[[:space:]]*" /etc/netplan/*.yaml 2>/dev/null | head -n 1 | awk \'{print $2}\' || true)',
      'echo "netplanRenderer=$npRend"',
      'if command -v rfkill >/dev/null 2>&1; then',
      '  rfOut=$(rfkill list wifi 2>/dev/null || true)',
      '  echo "rfkillSoft=$( echo "$rfOut" | grep -qi "Soft blocked: yes" && echo 1 || echo 0 )"',
      '  echo "rfkillHard=$( echo "$rfOut" | grep -qi "Hard blocked: yes" && echo 1 || echo 0 )"',
      'else',
      '  echo "rfkillSoft=0"',
      '  echo "rfkillHard=0"',
      'fi',
      'echo "===DEVS==="',
      'if command -v nmcli >/dev/null 2>&1; then nmcli -t -f DEVICE,TYPE,STATE,CONNECTION dev status 2>/dev/null || true; fi',
      'echo "===ROUTES==="',
      'ip route show default 2>/dev/null || true',
      'echo "===CONFLICTS==="',
      'if [ "$(systemctl is-active systemd-networkd 2>/dev/null || echo inactive)" = "active" ]; then echo "systemd-networkd aktif bersamaan dengan NetworkManager"; fi',
      'if [ "$(systemctl is-active dhcpcd 2>/dev/null || echo inactive)" = "active" ]; then echo "dhcpcd aktif bersamaan dengan NetworkManager"; fi',
      'if [ -f /etc/network/interfaces ] && grep -vE "^[[:space:]]*(#|$)" /etc/network/interfaces 2>/dev/null | grep -qiE "(^|[[:space:]])(wlan|wlx|wlp)"; then echo "Konfigurasi WiFi ditemukan di /etc/network/interfaces (ifupdown)"; fi',
      'if ls /etc/network/interfaces.d/* >/dev/null 2>&1 && grep -vE "^[[:space:]]*(#|$)" /etc/network/interfaces.d/* 2>/dev/null | grep -qiE "(^|[[:space:]])(wlan|wlx|wlp)"; then echo "Konfigurasi WiFi ditemukan di /etc/network/interfaces.d/*"; fi',
      'echo "===PROFILES==="',
      'if command -v nmcli >/dev/null 2>&1; then',
      '  nmcli -t -f NAME,UUID,TYPE,DEVICE,AUTOCONNECT,AUTOCONNECT-PRIORITY,STATE con show 2>/dev/null | while IFS= read -r line; do',
      '    case "$line" in',
      '      *:802-11-wireless:*|*:wifi:*)',
      '        echo "LINE:$line"',
      '        ;;',
      '    esac',
      '  done',
      'fi',
      'echo "===METRICS==="',
      'if command -v nmcli >/dev/null 2>&1; then',
      '  nmcli -t -f UUID,TYPE con show 2>/dev/null | grep -E ":(802-11-wireless|wifi)$" | cut -d: -f1 | while IFS= read -r u; do',
      '    [ -z "$u" ] && continue',
      '    m=$(nmcli -g ipv4.route-metric con show uuid "$u" 2>/dev/null | head -n 1 || true)',
      '    s=$(nmcli -g 802-11-wireless.ssid con show uuid "$u" 2>/dev/null | head -n 1 || true)',
      '    echo "$u|$m|$s"',
      '  done',
      'fi',
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 25000);
    const meta = parseKeyValues(extractSection(out.stdout, 'META'));

    const wifiDevices: Array<{ device: string; type: string; state: string; connection: string }> = [];
    const ethernetDevices: Array<{ device: string; type: string; state: string; connection: string }> = [];

    for (const rawLine of extractSection(out.stdout, 'DEVS').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = parseNmcliEscapedLine(line);
      if (parts.length < 3) continue;
      const info = {
        device: parts[0] || '',
        type: parts[1] || '',
        state: parts[2] || '',
        connection: parts[3] || '',
      };
      if (info.type === 'wifi') wifiDevices.push(info);
      else if (info.type === 'ethernet') ethernetDevices.push(info);
    }

    const defaultRoutes = extractSection(out.stdout, 'ROUTES')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const conflicts = extractSection(out.stdout, 'CONFLICTS')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const metricMap = new Map<string, { routeMetric: number | null; ssid: string }>();
    for (const rawLine of extractSection(out.stdout, 'METRICS').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const [u, m, s] = line.split('|');
      if (!u) continue;
      const parsed = m !== undefined && m !== '' && !Number.isNaN(Number(m)) ? Number(m) : null;
      metricMap.set(u.trim(), { routeMetric: parsed, ssid: (s || '').trim() });
    }

    const profiles: Array<{
      name: string;
      uuid: string;
      ssid: string;
      device: string;
      autoconnect: boolean;
      priority: number;
      routeMetric: number | null;
      state: string;
      active: boolean;
    }> = [];

    for (const rawLine of extractSection(out.stdout, 'PROFILES').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith('LINE:')) continue;
      const parts = parseNmcliEscapedLine(line.slice(5));
      if (parts.length < 7) continue;
      const [name, uuid, , device, autoconnectRaw, priorityRaw, state] = parts;
      const extra = metricMap.get(uuid);
      profiles.push({
        name,
        uuid,
        ssid: extra?.ssid || name,
        device: device || '',
        autoconnect: autoconnectRaw.toLowerCase() === 'yes',
        priority: Number(priorityRaw) || 0,
        routeMetric: extra?.routeMetric ?? null,
        state: state || '',
        active: state.toLowerCase() === 'activated',
      });
    }

    const saved = pluginStore.get(deviceId, 'wifi-nmcli');
    const config = sanitizeWifiNmcliConfig((saved?.config as Partial<WifiNmcliConfig>) || {});

    res.json({
      nmcliInstalled: parseBool(meta.nmcliInstalled),
      nmcliVersion: (meta.nmcliVersion || '').trim() || null,
      nmActive: normalizeSvcState(meta.nmActive),
      nmEnabled: (meta.nmEnabled || 'unknown').trim(),
      wifiRadio: (meta.wifiRadio || 'unknown').trim(),
      wifiDriver: (meta.wifiDriver || '').trim() || null,
      powersaveDisabled: parseBool(meta.powersaveDisabled),
      netplanRenderer: (meta.netplanRenderer || '').trim() || null,
      rfkillSoftBlocked: parseBool(meta.rfkillSoft),
      rfkillHardBlocked: parseBool(meta.rfkillHard),
      wifiDevices,
      ethernetDevices,
      defaultRoutes,
      conflicts,
      profiles,
      config,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca status WiFi STB',
    });
  }
});

// 2c) WiFi Manager: toggle auto-connect / priority / route-metric for a saved profile
router.put('/:id/plugins/wifi-nmcli/autoconnect', async (req, res) => {
  const deviceId = req.params.id;
  const uuid = String(req.body?.uuid || '').trim();
  const name = String(req.body?.name || '').trim();
  const autoconnect = Boolean(req.body?.autoconnect);
  const rawPriority = req.body?.priority;
  const rawMetric = req.body?.routeMetric;

  if (!uuid && !name) {
    res.status(400).json({ error: 'UUID atau nama profil WiFi wajib diisi.' });
    return;
  }

  const modArgs: string[] = [];
  if (uuid) {
    if (!/^[a-zA-Z0-9-]{8,64}$/.test(uuid)) {
      res.status(400).json({ error: 'UUID profil WiFi tidak valid.' });
      return;
    }
    modArgs.push('nmcli', 'con', 'mod', 'uuid', shellQuote(uuid));
  } else {
    modArgs.push('nmcli', 'con', 'mod', shellQuote(name));
  }

  modArgs.push('connection.autoconnect', autoconnect ? 'yes' : 'no');

  if (rawPriority !== undefined && rawPriority !== null && rawPriority !== '') {
    const priority = Number(rawPriority);
    if (!Number.isInteger(priority) || priority < -999 || priority > 999) {
      res.status(400).json({ error: 'Prioritas harus bilangan bulat -999 sampai 999.' });
      return;
    }
    modArgs.push('connection.autoconnect-priority', String(priority));
  }

  if (rawMetric !== undefined && rawMetric !== null && rawMetric !== '') {
    const metric = Number(rawMetric);
    if (!Number.isInteger(metric) || metric < -1 || metric > 65535) {
      res.status(400).json({ error: 'Route metric harus bilangan bulat -1 sampai 65535.' });
      return;
    }
    modArgs.push('ipv4.route-metric', String(metric));
  }

  try {
    const cmds = [`${modArgs.join(' ')} 2>&1`];
    if (autoconnect) {
      cmds.push('systemctl enable NetworkManager >/dev/null 2>&1 || true');
    }
    const out = await sshPool.exec(deviceId, cmds.join('\n'), 20000);
    if (out.code !== 0) {
      res.status(400).json({
        error: out.stdout.trim() || out.stderr.trim() || 'Gagal memperbarui pengaturan auto-connect WiFi.',
      });
      return;
    }
    const label = name || uuid;
    const notes = [`Auto-connect untuk "${label}" diatur ke ${autoconnect ? 'ON' : 'OFF'}.`];
    if (rawMetric !== undefined && rawMetric !== null && rawMetric !== '') {
      notes.push(`Route metric IPv4 diatur ke ${Number(rawMetric)} (berlaku pada reconnect/reboot berikutnya).`);
    }
    if (autoconnect) {
      notes.push('Service NetworkManager dipastikan enabled saat boot.');
    }
    res.json({
      ok: true,
      output: out.stdout.trim() ? `${out.stdout.trim()}\n${notes.join(' ')}` : notes.join(' '),
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memperbarui auto-connect WiFi',
    });
  }
});

// 2d) WiFi Manager: toggle WiFi radio ON/OFF without touching LAN/Ethernet
router.post('/:id/plugins/wifi-nmcli/radio', async (req, res) => {
  const deviceId = req.params.id;
  const enabled = Boolean(req.body?.enabled);
  try {
    const cmd = enabled
      ? 'if command -v rfkill >/dev/null 2>&1; then rfkill unblock wifi 2>/dev/null || true; fi\nnmcli radio wifi on 2>&1'
      : 'nmcli radio wifi off 2>&1';
    const out = await sshPool.exec(deviceId, cmd, 20000);
    if (out.code !== 0) {
      res.status(400).json({
        error: out.stdout.trim() || out.stderr.trim() || 'Gagal mengubah status radio WiFi.',
      });
      return;
    }
    res.json({
      ok: true,
      enabled,
      output: out.stdout.trim() || `Radio WiFi ${enabled ? 'diaktifkan' : 'dinonaktifkan'} (LAN tidak tersentuh).`,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal mengubah status radio WiFi',
    });
  }
});

// 2e) WiFi Manager: delete a saved WiFi profile
router.delete('/:id/plugins/wifi-nmcli/profiles/:uuid', async (req, res) => {
  const deviceId = req.params.id;
  const uuid = String(req.params.uuid || '').trim();
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(uuid)) {
    res.status(400).json({ error: 'UUID profil WiFi tidak valid.' });
    return;
  }
  try {
    const out = await sshPool.exec(deviceId, `nmcli con delete uuid ${shellQuote(uuid)} 2>&1`, 20000);
    if (out.code !== 0) {
      res.status(400).json({
        error: out.stdout.trim() || out.stderr.trim() || 'Gagal menghapus profil WiFi.',
      });
      return;
    }
    res.json({
      ok: true,
      output: out.stdout.trim() || 'Profil WiFi dihapus.',
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus profil WiFi',
    });
  }
});

// 2f) WiFi Manager: portable one-click optimize for any Armbian/Debian STB
router.post('/:id/plugins/wifi-nmcli/optimize', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const saved = pluginStore.get(deviceId, 'wifi-nmcli');
    const cfg = sanitizeWifiNmcliConfig((saved?.config as Partial<WifiNmcliConfig>) || {});
    const out = await sshPool.exec(deviceId, buildWifiOptimizeCommand(cfg.wifiRouteMetric), 25000);
    if (out.stdout.includes('ERROR:NO_NMCLI')) {
      res.status(400).json({ error: 'NetworkManager (nmcli) belum terpasang di STB ini.' });
      return;
    }
    const notes: string[] = [];
    if (out.stdout.includes('FIX:NM_ENABLED')) notes.push('NetworkManager diaktifkan saat boot (systemctl enable).');
    if (out.stdout.includes('FIX:RFKILL_UNBLOCKED')) notes.push('Blokir rfkill WiFi dibuka.');
    if (out.stdout.includes('FIX:POWERSAVE_CONF_WRITTEN')) {
      notes.push('Menulis /etc/NetworkManager/conf.d/99-mylight-wifi-stability.conf (wifi.powersave=2, rand-mac=no) & reload config NM.');
    } else if (out.stdout.includes('OK:POWERSAVE_OFF')) {
      notes.push('wifi.powersave=2 sudah aktif (bawaan sistem).');
    }
    const metricFixes = (out.stdout.match(/FIX:METRIC_\d+=/g) || []).length;
    if (metricFixes > 0) {
      notes.push(`Metric ${cfg.wifiRouteMetric} diterapkan ke ${metricFixes} profil WiFi agar LAN tetap prioritas utama.`);
    }
    if (notes.length === 0) notes.push('Konfigurasi WiFi STB sudah optimal.');
    res.json({
      ok: true,
      output: notes.join('\n'),
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal menjalankan optimasi WiFi STB',
    });
  }
});

// 3) WiFi Manager: scan nearby networks via nmcli
router.get('/:id/plugins/wifi-nmcli/scan', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cmd = [
      'if ! command -v nmcli >/dev/null 2>&1; then echo "ERROR:NO_NMCLI"; exit 1; fi',
      'nmcli -t -f IN-USE,SSID,SIGNAL,SECURITY,DEVICE dev wifi list --rescan yes 2>&1',
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 25000);
    if (out.stdout.includes('ERROR:NO_NMCLI')) {
      res.status(400).json({ error: 'NetworkManager (nmcli) belum terpasang di STB.' });
      return;
    }
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr || out.stdout || 'Gagal memindai WiFi sekitar.' });
      return;
    }

    const bySsid = new Map<
      string,
      {
        ssid: string;
        signal: number;
        security: string;
        device: string;
        active: boolean;
      }
    >();

    for (const rawLine of out.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = parseNmcliEscapedLine(line);
      if (parts.length < 5) continue;
      const [inUse, ssid, signalStr, security, device] = parts;
      if (!ssid) continue;
      const signal = Number(signalStr) || 0;
      const active = inUse.trim() === '*';
      const existing = bySsid.get(ssid);
      if (!existing || active || (!existing.active && signal > existing.signal)) {
        bySsid.set(ssid, {
          ssid,
          signal,
          security: security || 'Open',
          device: device || '',
          active,
        });
      }
    }

    const networks = Array.from(bySsid.values()).sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      return b.signal - a.signal;
    });

    res.json({ networks });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memindai jaringan WiFi',
    });
  }
});

// 4) WiFi Manager: connect to an SSID via nmcli
router.post('/:id/plugins/wifi-nmcli/connect', async (req, res) => {
  const deviceId = req.params.id;
  const ssid = String(req.body?.ssid || '').trim();
  const password = String(req.body?.password || '');
  const iface = String(req.body?.iface || '').trim();
  const autoconnect = req.body?.autoconnect !== undefined ? Boolean(req.body.autoconnect) : true;
  const rawMetric = req.body?.routeMetric;
  const saved = pluginStore.get(deviceId, 'wifi-nmcli');
  const savedCfg = sanitizeWifiNmcliConfig((saved?.config as Partial<WifiNmcliConfig>) || {});
  const routeMetric =
    rawMetric !== undefined && rawMetric !== null && rawMetric !== ''
      ? Number(rawMetric)
      : savedCfg.wifiRouteMetric;

  if (!ssid) {
    res.status(400).json({ error: 'SSID WiFi tidak boleh kosong.' });
    return;
  }
  if (!Number.isInteger(routeMetric) || routeMetric < -1 || routeMetric > 65535) {
    res.status(400).json({ error: 'Route metric tidak valid.' });
    return;
  }

  try {
    const args = ['nmcli', 'dev', 'wifi', 'connect', shellQuote(ssid)];
    if (password) {
      args.push('password', shellQuote(password));
    }
    if (iface) {
      args.push('ifname', shellQuote(iface));
    }
    const postCmds = [
      'if command -v rfkill >/dev/null 2>&1; then rfkill unblock wifi 2>/dev/null || true; fi',
      'nmcli radio wifi on >/dev/null 2>&1 || true',
      `${args.join(' ')} 2>&1`,
      'RC=$?',
      'if [ $RC -ne 0 ]; then exit $RC; fi',
      'ACTIVE_UUID=$(nmcli -t -f UUID,TYPE,DEVICE con show --active 2>/dev/null | awk -F: \'$2=="802-11-wireless" || $2=="wifi"{print $1; exit}\')',
      'if [ -n "$ACTIVE_UUID" ]; then',
      `  nmcli con mod uuid "$ACTIVE_UUID" connection.autoconnect ${autoconnect ? 'yes' : 'no'} ipv4.route-metric ${routeMetric} 2>&1 || true`,
      '  echo "PROFILE_UPDATED=$ACTIVE_UUID"',
      'else',
      `  nmcli con mod ${shellQuote(ssid)} connection.autoconnect ${autoconnect ? 'yes' : 'no'} ipv4.route-metric ${routeMetric} 2>/dev/null || true`,
      'fi',
      ...(autoconnect ? ['systemctl enable NetworkManager >/dev/null 2>&1 || true'] : []),
      `echo "AUTOCONNECT=${autoconnect ? 'yes' : 'no'} METRIC=${routeMetric}"`,
    ];
    const out = await sshPool.exec(deviceId, postCmds.join('\n'), 35000);
    if (out.code !== 0) {
      res.status(400).json({
        error: out.stdout.trim() || out.stderr.trim() || `Gagal terhubung ke ${ssid}.`,
      });
      return;
    }
    res.json({
      ok: true,
      output: out.stdout.trim() || `Terhubung ke ${ssid}.`,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : `Gagal terhubung ke ${ssid}`,
    });
  }
});

// 5) WiFi Manager: disconnect a WiFi interface via nmcli
router.post('/:id/plugins/wifi-nmcli/disconnect', async (req, res) => {
  const deviceId = req.params.id;
  const iface = String(req.body?.iface || '').trim();

  try {
    const cmd = iface
      ? `nmcli dev disconnect ${shellQuote(iface)} 2>&1`
      : `IFACE=$(nmcli -t -f DEVICE,TYPE,STATE dev status 2>/dev/null | awk -F: '$2=="wifi" && $3=="connected"{print $1; exit}'); if [ -z "$IFACE" ]; then echo "Tidak ada WiFi aktif."; exit 0; fi; nmcli dev disconnect "$IFACE" 2>&1`;
    const out = await sshPool.exec(deviceId, cmd, 20000);
    if (out.code !== 0) {
      res.status(400).json({
        error: out.stdout.trim() || out.stderr.trim() || 'Gagal memutuskan koneksi WiFi.',
      });
      return;
    }
    res.json({
      ok: true,
      output: out.stdout.trim() || 'Koneksi WiFi diputus.',
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memutuskan koneksi WiFi',
    });
  }
});

// 5b) Samba / NAS Share: list shares from /etc/samba/smb.conf
router.get('/:id/plugins/samba-nas/shares', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cmd = [
      'if [ ! -f /etc/samba/smb.conf ]; then echo "NO_CONF"; exit 0; fi',
      'cat /etc/samba/smb.conf',
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 15000);
    if (out.stdout.trim() === 'NO_CONF') {
      res.json({ configExists: false, shares: [] });
      return;
    }

    const ignored = new Set(['global', 'homes', 'printers', 'print$']);
    const shares: Array<{
      name: string;
      path: string;
      comment: string;
      readOnly: boolean;
      guestOk: boolean;
      browseable: boolean;
    }> = [];

    let current: {
      name: string;
      path: string;
      comment: string;
      readOnly: boolean;
      guestOk: boolean;
      browseable: boolean;
    } | null = null;

    for (const rawLine of out.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith(';')) continue;
      const secMatch = line.match(/^\[([^\]]+)\]$/);
      if (secMatch) {
        if (current && !ignored.has(current.name.toLowerCase())) {
          shares.push(current);
        }
        current = {
          name: secMatch[1].trim(),
          path: '',
          comment: '',
          readOnly: false,
          guestOk: false,
          browseable: true,
        };
        continue;
      }
      if (!current) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim().toLowerCase();
      const val = line.slice(eqIdx + 1).trim();
      const boolVal = val.toLowerCase() === 'yes' || val.toLowerCase() === 'true' || val === '1';
      if (key === 'path') current.path = val;
      else if (key === 'comment') current.comment = val;
      else if (key === 'read only') current.readOnly = boolVal;
      else if (key === 'writable' || key === 'writeable') current.readOnly = !boolVal;
      else if (key === 'guest ok' || key === 'public') current.guestOk = boolVal;
      else if (key === 'browseable' || key === 'browsable') current.browseable = boolVal;
    }
    if (current && !ignored.has(current.name.toLowerCase())) {
      shares.push(current);
    }

    res.json({ configExists: true, shares });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca konfigurasi Samba',
    });
  }
});

// 5c) Samba / NAS Share: add or update share in /etc/samba/smb.conf
router.post('/:id/plugins/samba-nas/shares', async (req, res) => {
  const deviceId = req.params.id;
  const name = String(req.body?.name || '').trim();
  const sharePath = String(req.body?.path || '').trim();
  const comment = String(req.body?.comment || '').trim().replace(/[\r\n]/g, ' ');
  const readOnly = Boolean(req.body?.readOnly);
  const guestOk = req.body?.guestOk !== false;
  const ownerUser = String(req.body?.ownerUser || '').trim();

  if (ownerUser && !/^[a-zA-Z0-9._-]{1,32}$/.test(ownerUser)) {
    res.status(400).json({ error: 'Username pemilik tidak valid (hanya huruf, angka, ., _, -).' });
    return;
  }

  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(name)) {
    res.status(400).json({ error: 'Nama share hanya boleh huruf, angka, _ atau - (maks 32 karakter).' });
    return;
  }
  if (['global', 'homes', 'printers', 'print$'].includes(name.toLowerCase())) {
    res.status(400).json({ error: 'Nama share tersebut dicadangkan oleh sistem Samba.' });
    return;
  }
  if (!sharePath.startsWith('/') || /[\r\n"'`$\\]/.test(sharePath)) {
    res.status(400).json({ error: 'Path folder harus path absolut yang valid (contoh: /mnt/usb/share).' });
    return;
  }

  try {
    const block = [
      `[${name}]`,
      comment ? `   comment = ${comment}` : `   comment = STB Panel Share (${name})`,
      `   path = ${sharePath}`,
      `   browseable = yes`,
      `   read only = ${readOnly ? 'yes' : 'no'}`,
      `   guest ok = ${guestOk ? 'yes' : 'no'}`,
      ...(guestOk && !readOnly ? [`   force user = root`] : []),
      ...(!guestOk && ownerUser ? [`   valid users = ${ownerUser}`, `   force user = ${ownerUser}`] : []),
      `   create mask = ${guestOk && !readOnly ? '0777' : '0775'}`,
      `   directory mask = ${guestOk && !readOnly ? '0777' : '0775'}`,
    ].join('\n');
    const blockB64 = Buffer.from(block + '\n', 'utf8').toString('base64');

    const pyScript = [
      'import base64, os, re, sys',
      'p = "/etc/samba/smb.conf"',
      `name = ${JSON.stringify(name)}`,
      `block = base64.b64decode(${JSON.stringify(blockB64)}).decode("utf-8")`,
      'txt = open(p, "r", encoding="utf-8", errors="ignore").read() if os.path.exists(p) else ""',
      'lines = txt.splitlines(True)',
      'out, skip = [], False',
      'for ln in lines:',
      '  m = re.match(r"^\\s*\\[([^\\]]+)\\]\\s*$", ln)',
      '  if m:',
      '    skip = (m.group(1).strip().lower() == name.lower())',
      '  if not skip:',
      '    out.append(ln)',
      'new_txt = "".join(out).rstrip() + "\\n\\n" + block',
      'open(p, "w", encoding="utf-8").write(new_txt)',
    ].join('\n');
    const pyB64 = Buffer.from(pyScript, 'utf8').toString('base64');

    const cmd = [
      `mkdir -p ${shellQuote(sharePath)}`,
      ...(guestOk && !readOnly ? [`chmod 0777 ${shellQuote(sharePath)} 2>/dev/null || true`] : []),
      ...(!guestOk && ownerUser
        ? [
            `chown ${shellQuote(ownerUser)}:${shellQuote(ownerUser)} ${shellQuote(sharePath)} 2>/dev/null || chown ${shellQuote(ownerUser)} ${shellQuote(sharePath)} 2>/dev/null || true`,
            `chmod 0775 ${shellQuote(sharePath)} 2>/dev/null || true`,
          ]
        : !guestOk && !readOnly
        ? [`chmod 0775 ${shellQuote(sharePath)} 2>/dev/null || true`]
        : []),
      'mkdir -p /etc/samba',
      'if [ -f /etc/samba/smb.conf ] && [ ! -f /etc/samba/smb.conf.stbpanel.bak ]; then cp /etc/samba/smb.conf /etc/samba/smb.conf.stbpanel.bak; fi',
      `echo ${shellQuote(pyB64)} | base64 -d | python3 -`,
      'if systemctl is-active --quiet smbd 2>/dev/null; then systemctl reload smbd 2>/dev/null || systemctl restart smbd 2>/dev/null || true; fi',
      `echo "SHARE_SAVED=${name}"`,
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 25000);
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr || out.stdout || 'Gagal menyimpan share Samba.' });
      return;
    }
    res.json({ ok: true, output: `Share [${name}] -> ${sharePath} disimpan dan smbd di-reload.` });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal menambah share Samba',
    });
  }
});

// 5d) Samba / NAS Share: remove share section (keeps files on disk)
router.delete('/:id/plugins/samba-nas/shares/:name', async (req, res) => {
  const deviceId = req.params.id;
  const name = String(req.params.name || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(name)) {
    res.status(400).json({ error: 'Nama share tidak valid.' });
    return;
  }

  try {
    const pyScript = [
      'import os, re',
      'p = "/etc/samba/smb.conf"',
      `name = ${JSON.stringify(name)}`,
      'if not os.path.exists(p): raise SystemExit(0)',
      'lines = open(p, "r", encoding="utf-8", errors="ignore").read().splitlines(True)',
      'out, skip = [], False',
      'for ln in lines:',
      '  m = re.match(r"^\\s*\\[([^\\]]+)\\]\\s*$", ln)',
      '  if m:',
      '    skip = (m.group(1).strip().lower() == name.lower())',
      '  if not skip:',
      '    out.append(ln)',
      'open(p, "w", encoding="utf-8").write("".join(out).rstrip() + "\\n")',
    ].join('\n');
    const pyB64 = Buffer.from(pyScript, 'utf8').toString('base64');

    const cmd = [
      `echo ${shellQuote(pyB64)} | base64 -d | python3 -`,
      'if systemctl is-active --quiet smbd 2>/dev/null; then systemctl reload smbd 2>/dev/null || systemctl restart smbd 2>/dev/null || true; fi',
      `echo "SHARE_DELETED=${name}"`,
    ].join('\n');

    const out = await sshPool.exec(deviceId, cmd, 20000);
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr || out.stdout || 'Gagal menghapus share Samba.' });
      return;
    }
    res.json({ ok: true, output: `Share [${name}] dihapus dari smb.conf (folder & file di disk tetap aman).` });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus share Samba',
    });
  }
});

// 5e) Samba / NAS Share: add or update Samba user password
router.post('/:id/plugins/samba-nas/users', async (req, res) => {
  const deviceId = req.params.id;
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(username)) {
    res.status(400).json({ error: 'Username Linux tidak valid.' });
    return;
  }
  if (!password || password.length < 4) {
    res.status(400).json({ error: 'Password Samba minimal 4 karakter.' });
    return;
  }

  try {
    const cmd = [
      `if ! command -v smbpasswd >/dev/null 2>&1; then echo "ERR:NO_SMBPASSWD"; exit 1; fi`,
      `if ! id ${shellQuote(username)} >/dev/null 2>&1; then useradd -M -s /usr/sbin/nologin ${shellQuote(username)} 2>&1 || true; fi`,
      `printf '%s\\n%s\\n' ${shellQuote(password)} ${shellQuote(password)} | smbpasswd -s -a ${shellQuote(username)} 2>&1`,
      `smbpasswd -e ${shellQuote(username)} 2>&1 || true`,
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 20000);
    if (out.stdout.includes('ERR:NO_SMBPASSWD')) {
      res.status(400).json({ error: 'Perintah smbpasswd tidak ditemukan. Pastikan paket samba sudah terpasang.' });
      return;
    }
    if (out.code !== 0) {
      res.status(400).json({ error: out.stdout.trim() || out.stderr.trim() || 'Gagal menambah user Samba.' });
      return;
    }
    res.json({ ok: true, output: `User Samba "${username}" berhasil ditambahkan/diperbarui.` });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal menambah user Samba',
    });
  }
});

// 5f) Tunnel & HTTPS Helper: live Tailscale Serve/Funnel & Cloudflared status
function normalizeTailscalePath(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s || s === '/') return '/';
  const withSlash = s.startsWith('/') ? s : `/${s}`;
  const cleaned = withSlash.replace(/\/+$/, '');
  if (!/^\/[a-zA-Z0-9._/-]{1,64}$/.test(cleaned) || cleaned.includes('..') || cleaned.includes('//')) {
    throw new Error(`Path Tailscale tidak valid: ${s} (contoh: /umpeg atau /chat)`);
  }
  return cleaned;
}

function parseTailscaleRoutes(
  jsonText: string,
  dnsName: string | null
): Array<{
  mode: 'serve' | 'funnel';
  httpsPort: number;
  path: string;
  target: string;
  url: string | null;
}> {
  if (!jsonText.trim()) return [];
  let parsed: {
    Web?: Record<string, { Handlers?: Record<string, { Proxy?: string; Path?: string; Text?: string }> }>;
    AllowFunnel?: Record<string, boolean>;
  };
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  const web = parsed?.Web || {};
  const allowFunnel = parsed?.AllowFunnel || {};
  const out: Array<{
    mode: 'serve' | 'funnel';
    httpsPort: number;
    path: string;
    target: string;
    url: string | null;
  }> = [];

  for (const [hostPort, cfg] of Object.entries(web)) {
    const portMatch = hostPort.match(/:(\d+)$/);
    const httpsPort = portMatch ? Number(portMatch[1]) : 443;
    const isFunnel = Boolean(allowFunnel[hostPort]);
    const handlers = cfg?.Handlers || {};
    const baseHost = dnsName || hostPort.replace(/:\d+$/, '');
    const portSuffix = httpsPort === 443 ? '' : `:${httpsPort}`;
    for (const [routePath, handler] of Object.entries(handlers)) {
      const p = routePath || '/';
      const target = handler?.Proxy || handler?.Path || handler?.Text || '';
      out.push({
        mode: isFunnel ? 'funnel' : 'serve',
        httpsPort,
        path: p,
        target,
        url: baseHost ? `https://${baseHost}${portSuffix}${p === '/' ? '' : p}` : null,
      });
    }
  }
  return out;
}

router.get('/:id/plugins/tunnel-helper/status', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cmd = [
      'svc_state() { systemctl is-active "$1" 2>/dev/null | head -n 1 || echo inactive; }',
      'echo "===INFO==="',
      'echo "tailscaleInstalled=$( command -v tailscale >/dev/null 2>&1 && echo 1 || echo 0 )"',
      'echo "tailscaleActive=$(svc_state tailscaled)"',
      'echo "tailscaleIp=$( command -v tailscale >/dev/null 2>&1 && timeout 3 tailscale ip -4 2>/dev/null | head -n 1 || true )"',
      'echo "cloudflaredInstalled=$( (command -v cloudflared >/dev/null 2>&1 || [ -x /usr/local/bin/cloudflared ]) && echo 1 || echo 0 )"',
      'echo "cloudflaredActive=$(svc_state cloudflared)"',
      'echo "cloudflaredVersion=$( command -v cloudflared >/dev/null 2>&1 && timeout 3 cloudflared --version 2>/dev/null | head -n 1 || true )"',
      'echo "===TS_SELF==="',
      'if command -v tailscale >/dev/null 2>&1; then timeout 4 tailscale status --json 2>/dev/null || true; echo; fi',
      'echo "===SERVE_JSON==="',
      'if command -v tailscale >/dev/null 2>&1; then timeout 4 tailscale serve status --json 2>/dev/null || true; echo; fi',
      'echo "===SERVE==="',
      'if command -v tailscale >/dev/null 2>&1; then timeout 4 tailscale serve status 2>&1 || true; fi',
      'echo "===FUNNEL==="',
      'if command -v tailscale >/dev/null 2>&1; then timeout 4 tailscale funnel status 2>&1 || true; fi',
      'echo "===PORTS==="',
      'ss -tlnp 2>/dev/null | awk \'NR>1 {print $4"|"$6}\' | head -n 30 || true',
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 20000);
    const info = parseKeyValues(extractSection(out.stdout, 'INFO'));

    let tailscaleDnsName: string | null = null;
    let tailscaleBackendState: string | null = null;
    let tailscaleAuthUrl: string | null = null;
    const tsSelfRaw = extractSection(out.stdout, 'TS_SELF');
    if (tsSelfRaw) {
      try {
        const tsJson = JSON.parse(tsSelfRaw) as {
          BackendState?: string;
          AuthURL?: string;
          Self?: { DNSName?: string };
        };
        tailscaleBackendState = tsJson.BackendState || null;
        tailscaleAuthUrl = tsJson.AuthURL || null;
        const rawDns = tsJson.Self?.DNSName || '';
        tailscaleDnsName = rawDns.replace(/\.+$/, '') || null;
      } catch {
        // ignore JSON parse errors
      }
    }

    const routes = parseTailscaleRoutes(extractSection(out.stdout, 'SERVE_JSON'), tailscaleDnsName);
    const portMap = new Map<number, string>();
    for (const line of extractSection(out.stdout, 'PORTS').split(/\r?\n/)) {
      const [addr, proc] = line.split('|');
      const pm = addr?.match(/:(\d+)$/);
      const portNum = pm ? Number(pm[1]) : 0;
      if (!portNum || [22, 21, 53, 111, 3306, 6379, 20241].includes(portNum)) continue;
      const pr = proc?.match(/"([^"]+)"/)?.[1] || 'service';
      if (!portMap.has(portNum)) portMap.set(portNum, pr);
    }
    const localPorts = Array.from(portMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([port, process]) => ({ port, process }));

    res.json({
      tailscaleInstalled: parseBool(info.tailscaleInstalled),
      tailscaleActive: normalizeSvcState(info.tailscaleActive),
      tailscaleIp: (info.tailscaleIp || '').trim() || null,
      tailscaleDnsName,
      tailscaleBackendState,
      tailscaleAuthUrl,
      tailscaleServeStatus: extractSection(out.stdout, 'SERVE') || '',
      tailscaleFunnelStatus: extractSection(out.stdout, 'FUNNEL') || '',
      routes,
      localPorts,
      cloudflaredInstalled: parseBool(info.cloudflaredInstalled),
      cloudflaredActive: normalizeSvcState(info.cloudflaredActive),
      cloudflaredVersion: (info.cloudflaredVersion || '').trim() || null,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca status Tunnel',
    });
  }
});

// 5g-login) Tunnel & HTTPS Helper: start Tailscale web login (tailscale up) and return AuthURL
router.post('/:id/plugins/tunnel-helper/tailscale/login', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const cmd = [
      'if ! command -v tailscale >/dev/null 2>&1; then echo "ERROR:NO_TAILSCALE"; exit 1; fi',
      'systemctl start tailscaled 2>/dev/null || true',
      'rm -f /tmp/mylight-ts-login.log',
      'nohup setsid tailscale up > /tmp/mylight-ts-login.log 2>&1 < /dev/null &',
      'for i in 1 2 3 4 5 6 7 8; do',
      '  if grep -q "https://login.tailscale.com/" /tmp/mylight-ts-login.log 2>/dev/null; then break; fi',
      '  ST=$(timeout 3 tailscale status --json 2>/dev/null | grep -o \'"AuthURL": *"[^"]*"\' | head -n 1 || true)',
      '  if [ -n "$ST" ] && ! echo "$ST" | grep -q \'""\'; then break; fi',
      '  sleep 0.7',
      'done',
      'echo "===LOG==="',
      'cat /tmp/mylight-ts-login.log 2>/dev/null || true; echo',
      'echo "===JSON==="',
      'timeout 4 tailscale status --json 2>/dev/null || true; echo',
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 25000);
    if (out.stdout.includes('ERROR:NO_TAILSCALE')) {
      res.status(400).json({ error: 'Tailscale belum terpasang di server ini.' });
      return;
    }
    const logText = extractSection(out.stdout, 'LOG');
    let authUrl = logText.match(/https:\/\/login\.tailscale\.com\/[^\s"'<>]+/i)?.[0] || null;
    let backendState: string | null = null;
    const jsonRaw = extractSection(out.stdout, 'JSON');
    if (jsonRaw) {
      try {
        const tsJson = JSON.parse(jsonRaw) as { BackendState?: string; AuthURL?: string };
        backendState = tsJson.BackendState || null;
        if (!authUrl && tsJson.AuthURL) authUrl = tsJson.AuthURL;
      } catch {
        // ignore
      }
    }
    res.json({ ok: true, backendState, authUrl, output: logText.trim() });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memulai login web Tailscale',
    });
  }
});

router.post('/:id/plugins/tunnel-helper/tailscale/logout', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const out = await sshPool.exec(
      deviceId,
      'tailscale logout 2>&1 || true; rm -f /tmp/mylight-ts-login.log; pkill -x "tailscale" 2>/dev/null || true; echo "LOGGED_OUT"',
      15000
    );
    res.json({ ok: true, output: out.stdout.trim() || 'Logout Tailscale berhasil.' });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal logout Tailscale',
    });
  }
});

// 5g) Tunnel & HTTPS Helper: quick Tailscale Serve / Funnel / Subpath / Off / Reset
router.post('/:id/plugins/tunnel-helper/tailscale', async (req, res) => {
  const deviceId = req.params.id;
  const action = String(req.body?.action || '').trim();
  const port = Number(req.body?.port ?? 80);
  const httpsPort = Number(req.body?.httpsPort ?? 443);

  if (!['serve', 'funnel', 'off', 'reset'].includes(action)) {
    res.status(400).json({ error: 'Aksi harus serve, funnel, off, atau reset.' });
    return;
  }
  if ((action === 'serve' || action === 'funnel') && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    res.status(400).json({ error: 'Port tidak valid (1–65535).' });
    return;
  }
  if (action !== 'reset' && (!Number.isInteger(httpsPort) || ![80, 443, 8443, 10000].includes(httpsPort))) {
    res.status(400).json({ error: 'Port HTTPS Tailscale harus 443, 8443, atau 10000.' });
    return;
  }

  let routePath = '/';
  try {
    routePath = action === 'reset' ? '/' : normalizeTailscalePath(req.body?.path);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Path tidak valid.' });
    return;
  }

  try {
    let cmd = '';
    if (action === 'reset') {
      cmd = 'tailscale serve reset 2>&1 || true; tailscale funnel reset 2>&1 || true; echo "RESET_DONE"';
    } else if (action === 'off') {
      const modeHint = req.body?.mode === 'funnel' ? 'funnel' : 'serve';
      cmd = `tailscale ${modeHint} --https=${httpsPort} --set-path=${shellQuote(routePath)} off 2>&1 || tailscale serve --https=${httpsPort} --set-path=${shellQuote(routePath)} off 2>&1 || true; echo "OFF_DONE"`;
    } else {
      const setPathArg = routePath === '/' ? '' : ` --set-path=${shellQuote(routePath)}`;
      const preservePath =
        req.body?.preservePath === true ||
        routePath === '/_matrix' ||
        routePath.startsWith('/.well-known/');
      const targetSuffix = preservePath && routePath !== '/' ? routePath : '';
      cmd = `tailscale ${action} --bg --https=${httpsPort}${setPathArg} http://127.0.0.1:${port}${targetSuffix} 2>&1`;
    }

    const out = await sshPool.exec(deviceId, cmd, 25000);
    if (out.code !== 0 && action !== 'reset' && action !== 'off') {
      res.status(400).json({
        error: out.stdout.trim() || out.stderr.trim() || `Gagal menjalankan tailscale ${action}.`,
      });
      return;
    }
    res.json({
      ok: true,
      output: out.stdout.trim() || `tailscale ${action} berhasil dijalankan.`,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : `Gagal menjalankan tailscale ${action}`,
    });
  }
});

// 5f) CasaOS User Management (/var/lib/casaos/db/user.db -> table o_users)
const CASAOS_USER_DB = '/var/lib/casaos/db/user.db';

function buildCasaOsUserPyScript(pyCode: string): string {
  const b64 = Buffer.from(pyCode, 'utf8').toString('base64');
  return [
    'if ! command -v python3 >/dev/null 2>&1; then echo "ERROR:NO_PYTHON3"; exit 1; fi',
    `echo ${shellQuote(b64)} | base64 -d | python3 -`,
  ].join('\n');
}

router.get('/:id/plugins/casaos/users', async (req, res) => {
  const deviceId = req.params.id;
  try {
    const py = [
      'import json, os, sqlite3',
      `p = ${JSON.stringify(CASAOS_USER_DB)}`,
      'if not os.path.exists(p):',
      '  print(json.dumps({"dbExists": False, "users": []}))',
      'else:',
      '  con = sqlite3.connect(p)',
      '  cur = con.cursor()',
      '  rows = cur.execute("SELECT id, username, role, email, nickname, description, created_at, updated_at FROM o_users ORDER BY id ASC").fetchall()',
      '  con.close()',
      '  users = [{"id": r[0], "username": r[1] or "", "role": r[2] or "admin", "email": r[3] or "", "nickname": r[4] or "", "description": r[5] or "", "createdAt": str(r[6] or ""), "updatedAt": str(r[7] or "")} for r in rows]',
      '  print(json.dumps({"dbExists": True, "users": users}))',
    ].join('\n');
    const out = await sshPool.exec(deviceId, buildCasaOsUserPyScript(py), 15000);
    if (out.stdout.includes('ERROR:NO_PYTHON3')) {
      res.status(400).json({ error: 'python3 tidak tersedia di STB.' });
      return;
    }
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr || out.stdout || 'Gagal membaca user CasaOS.' });
      return;
    }
    const parsed = JSON.parse(out.stdout.trim() || '{"dbExists":false,"users":[]}');
    res.json(parsed);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal membaca daftar user CasaOS',
    });
  }
});

router.post('/:id/plugins/casaos/users', async (req, res) => {
  const deviceId = req.params.id;
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const role = String(req.body?.role || 'admin').trim() === 'user' ? 'user' : 'admin';
  const email = String(req.body?.email || '').trim().slice(0, 120);
  const nickname = String(req.body?.nickname || '').trim().slice(0, 64);
  const description = String(req.body?.description || '').trim().slice(0, 200);

  if (!/^[a-zA-Z0-9._-]{2,32}$/.test(username)) {
    res.status(400).json({ error: 'Username harus 2-32 karakter (huruf, angka, ., _, -).' });
    return;
  }
  if (password.length < 5) {
    res.status(400).json({ error: 'Password minimal 5 karakter (sesuai aturan CasaOS).' });
    return;
  }

  try {
    const py = [
      'import datetime, hashlib, os, shutil, sqlite3, sys',
      `p = ${JSON.stringify(CASAOS_USER_DB)}`,
      'if not os.path.exists(p):',
      '  print("ERROR:NO_DB"); sys.exit(1)',
      'bak = p + ".stbpanel.bak"',
      'if not os.path.exists(bak): shutil.copy2(p, bak)',
      `username = ${JSON.stringify(username)}`,
      `pw_hash = hashlib.md5(${JSON.stringify(password)}.encode("utf-8")).hexdigest()`,
      `role = ${JSON.stringify(role)}`,
      `email = ${JSON.stringify(email)}`,
      `nickname = ${JSON.stringify(nickname)}`,
      `desc = ${JSON.stringify(description)}`,
      'now = datetime.datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S.%f+00:00")',
      'con = sqlite3.connect(p)',
      'cur = con.cursor()',
      'exists = cur.execute("SELECT 1 FROM o_users WHERE lower(username)=lower(?)", (username,)).fetchone()',
      'if exists:',
      '  con.close(); print("ERROR:DUPLICATE"); sys.exit(1)',
      'cur.execute("INSERT INTO o_users (username, password, role, email, nickname, avatar, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", (username, pw_hash, role, email, nickname, "", desc, now, now))',
      'con.commit(); con.close()',
      'print("OK:CREATED")',
    ].join('\n');
    const cmd = [
      buildCasaOsUserPyScript(py),
      'if systemctl is-active --quiet casaos-user-service 2>/dev/null; then systemctl restart casaos-user-service 2>/dev/null || true; fi',
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 25000);
    if (out.stdout.includes('ERROR:NO_DB')) {
      res.status(400).json({ error: 'Database user CasaOS (/var/lib/casaos/db/user.db) tidak ditemukan.' });
      return;
    }
    if (out.stdout.includes('ERROR:DUPLICATE')) {
      res.status(400).json({ error: `Username "${username}" sudah terdaftar di CasaOS.` });
      return;
    }
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr || out.stdout || 'Gagal menambah user CasaOS.' });
      return;
    }
    res.json({ ok: true, output: `User CasaOS "${username}" (${role}) berhasil ditambahkan.` });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal menambah user CasaOS',
    });
  }
});

router.put('/:id/plugins/casaos/users/:userId', async (req, res) => {
  const deviceId = req.params.id;
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'ID user CasaOS tidak valid.' });
    return;
  }

  const username = req.body?.username !== undefined ? String(req.body.username).trim() : undefined;
  const password = req.body?.password !== undefined ? String(req.body.password) : '';
  const role = req.body?.role !== undefined ? (String(req.body.role).trim() === 'user' ? 'user' : 'admin') : undefined;
  const email = req.body?.email !== undefined ? String(req.body.email).trim().slice(0, 120) : undefined;
  const nickname = req.body?.nickname !== undefined ? String(req.body.nickname).trim().slice(0, 64) : undefined;
  const description = req.body?.description !== undefined ? String(req.body.description).trim().slice(0, 200) : undefined;

  if (username !== undefined && !/^[a-zA-Z0-9._-]{2,32}$/.test(username)) {
    res.status(400).json({ error: 'Username harus 2-32 karakter (huruf, angka, ., _, -).' });
    return;
  }
  if (password && password.length < 5) {
    res.status(400).json({ error: 'Password baru minimal 5 karakter.' });
    return;
  }

  try {
    const py = [
      'import datetime, hashlib, os, shutil, sqlite3, sys',
      `p = ${JSON.stringify(CASAOS_USER_DB)}`,
      'if not os.path.exists(p):',
      '  print("ERROR:NO_DB"); sys.exit(1)',
      'bak = p + ".stbpanel.bak"',
      'if not os.path.exists(bak): shutil.copy2(p, bak)',
      `uid = ${userId}`,
      'con = sqlite3.connect(p)',
      'cur = con.cursor()',
      'row = cur.execute("SELECT id, username FROM o_users WHERE id=?", (uid,)).fetchone()',
      'if not row:',
      '  con.close(); print("ERROR:NOT_FOUND"); sys.exit(1)',
      'sets, params = [], []',
      ...(username !== undefined
        ? [
            `dup = cur.execute("SELECT 1 FROM o_users WHERE lower(username)=lower(?) AND id<>?", (${JSON.stringify(username)}, uid)).fetchone()`,
            'if dup:',
            '  con.close(); print("ERROR:DUPLICATE"); sys.exit(1)',
            `sets.append("username=?"); params.append(${JSON.stringify(username)})`,
          ]
        : []),
      ...(password
        ? [
            `pw_hash = hashlib.md5(${JSON.stringify(password)}.encode("utf-8")).hexdigest()`,
            'sets.append("password=?"); params.append(pw_hash)',
          ]
        : []),
      ...(role !== undefined ? [`sets.append("role=?"); params.append(${JSON.stringify(role)})`] : []),
      ...(email !== undefined ? [`sets.append("email=?"); params.append(${JSON.stringify(email)})`] : []),
      ...(nickname !== undefined ? [`sets.append("nickname=?"); params.append(${JSON.stringify(nickname)})`] : []),
      ...(description !== undefined ? [`sets.append("description=?"); params.append(${JSON.stringify(description)})`] : []),
      'now = datetime.datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S.%f+00:00")',
      'sets.append("updated_at=?"); params.append(now)',
      'params.append(uid)',
      'cur.execute("UPDATE o_users SET " + ", ".join(sets) + " WHERE id=?", params)',
      'con.commit(); con.close()',
      'print("OK:UPDATED")',
    ].join('\n');
    const cmd = [
      buildCasaOsUserPyScript(py),
      'if systemctl is-active --quiet casaos-user-service 2>/dev/null; then systemctl restart casaos-user-service 2>/dev/null || true; fi',
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 25000);
    if (out.stdout.includes('ERROR:NOT_FOUND')) {
      res.status(404).json({ error: 'User CasaOS tidak ditemukan.' });
      return;
    }
    if (out.stdout.includes('ERROR:DUPLICATE')) {
      res.status(400).json({ error: `Username "${username}" sudah dipakai user lain.` });
      return;
    }
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr || out.stdout || 'Gagal memperbarui user CasaOS.' });
      return;
    }
    res.json({
      ok: true,
      output: password
        ? 'Profil & password user CasaOS berhasil diperbarui (casaos-user-service di-restart).'
        : 'Profil user CasaOS berhasil diperbarui.',
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal memperbarui user CasaOS',
    });
  }
});

router.delete('/:id/plugins/casaos/users/:userId', async (req, res) => {
  const deviceId = req.params.id;
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'ID user CasaOS tidak valid.' });
    return;
  }
  try {
    const py = [
      'import os, shutil, sqlite3, sys',
      `p = ${JSON.stringify(CASAOS_USER_DB)}`,
      'if not os.path.exists(p):',
      '  print("ERROR:NO_DB"); sys.exit(1)',
      'bak = p + ".stbpanel.bak"',
      'if not os.path.exists(bak): shutil.copy2(p, bak)',
      'con = sqlite3.connect(p)',
      'cur = con.cursor()',
      `cur.execute("DELETE FROM o_users WHERE id=?", (${userId},))`,
      'deleted = cur.rowcount',
      'con.commit(); con.close()',
      'print(f"OK:DELETED={deleted}")',
    ].join('\n');
    const cmd = [
      buildCasaOsUserPyScript(py),
      'if systemctl is-active --quiet casaos-user-service 2>/dev/null; then systemctl restart casaos-user-service 2>/dev/null || true; fi',
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 25000);
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr || out.stdout || 'Gagal menghapus user CasaOS.' });
      return;
    }
    res.json({ ok: true, output: 'User CasaOS dihapus.' });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus user CasaOS',
    });
  }
});

router.post('/:id/plugins/casaos/users/reset', async (req, res) => {
  const deviceId = req.params.id;
  const confirmText = String(req.body?.confirmText || '').trim();
  if (confirmText !== 'RESET') {
    res.status(400).json({ error: 'Ketik RESET untuk konfirmasi reset akun CasaOS.' });
    return;
  }
  try {
    const py = [
      'import os, shutil, sqlite3, sys',
      `p = ${JSON.stringify(CASAOS_USER_DB)}`,
      'if not os.path.exists(p):',
      '  print("ERROR:NO_DB"); sys.exit(1)',
      'bak = p + ".stbpanel.bak"',
      'shutil.copy2(p, bak)',
      'con = sqlite3.connect(p)',
      'cur = con.cursor()',
      'cur.execute("DELETE FROM o_users")',
      'con.commit(); con.close()',
      'print("OK:RESET")',
    ].join('\n');
    const cmd = [
      buildCasaOsUserPyScript(py),
      'if systemctl is-active --quiet casaos-user-service 2>/dev/null; then systemctl restart casaos-user-service 2>/dev/null || true; fi',
    ].join('\n');
    const out = await sshPool.exec(deviceId, cmd, 25000);
    if (out.code !== 0) {
      res.status(400).json({ error: out.stderr || out.stdout || 'Gagal mereset akun CasaOS.' });
      return;
    }
    res.json({
      ok: true,
      output: 'Semua user CasaOS direset (backup disimpan di user.db.stbpanel.bak). Buka URL CasaOS untuk membuat akun admin baru.',
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gagal mereset akun CasaOS',
    });
  }
});

// 6) Install plugin (independent)
router.post('/:id/plugins/:pluginId/install', async (req, res) => {
  const { id: deviceId, pluginId } = req.params;
  const def = getPluginDefinition(pluginId);
  if (!def || def.comingSoon) {
    res.status(404).json({ error: `Plugin "${pluginId}" belum tersedia untuk dipasang` });
    return;
  }

  try {
    if (pluginId === 'telegram-notify') {
      const wantStart = req.body?.startNow === true;
      const tgCfg = telegramBootStore.getRaw();
      const connected = telegramBootStore.isConnected(tgCfg);
      const enableNow = wantStart && connected;
      telegramBootStore.updateSettings({ enabled: enableNow });
      if (enableNow) {
        startTelegramBootNotifier();
        syncTelegramBotController();
      } else {
        stopTelegramBootNotifier();
        void stopTelegramBotController();
      }
      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: enableNow,
        version: def.version,
        config: {},
      });
      const installLogs = [
        'Plugin Notifikasi IP Telegram berhasil dipasang dan akan tampil di Home.',
        enableNow
          ? 'Monitor Telegram diaktifkan.'
          : wantStart && !connected
            ? 'Bot Telegram belum terhubung — monitor tetap OFF (0 beban RAM) sampai Anda menghubungkan Telegram.'
            : 'Monitor Telegram default OFF agar tidak memakan RAM. Aktifkan kapan saja dari Home atau halaman Plugins.',
      ];
      res.json({ ok: true, plugin: stored, output: installLogs.join('\n') });
      return;
    }

    const logs: string[] = [];
    const probe = await probeHost(deviceId);
    const startNow = req.body?.startNow !== false;

    if (pluginId === 'web-stack') {
      const webServices = ['nginx', 'mariadb', probe.phpFpmUnit || 'php8.2-fpm'];
      const cfg = sanitizeWebStackConfig({ webServices });

      if (startNow) {
        const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', cfg.webServices), 30000);
        if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
        logs.push('Service Web Stack (Nginx, MariaDB, PHP-FPM) dijalankan.');
      }

      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: startNow,
        version: def.version,
        config: cfg,
      });

      res.json({
        ok: true,
        plugin: stored,
        output: logs.join('\n') || 'Plugin Web Stack berhasil dipasang.',
      });
      return;
    }

    if (pluginId === 'docker') {
      const rawUsbMount = String(req.body?.usbMount || '').trim();
      const usbMount = rawUsbMount ? assertValidMountPoint(rawUsbMount) : undefined;
      const installDocker = Boolean(req.body?.installDocker);
      const configureDockerUsb = Boolean(req.body?.configureDockerUsb && usbMount);

      if (installDocker && !probe.dockerInstalled) {
        logs.push('Menginstall Docker Engine via get.docker.com ...');
        const dRes = await sshPool.exec(
          deviceId,
          'curl -fsSL https://get.docker.com | sh 2>&1',
          300000
        );
        if (dRes.code !== 0) {
          throw new Error(`Install Docker gagal:\n${dRes.stdout || dRes.stderr}`);
        }
        logs.push('Docker Engine berhasil dipasang.');
      }

      if (configureDockerUsb && usbMount) {
        const dataRoot = `${usbMount}/docker`;
        logs.push(`Mengarahkan Docker data-root ke ${dataRoot} ...`);
        const rootCmd = [
          `mkdir -p /etc/docker ${shellQuote(dataRoot)}`,
          `if [ -f /etc/docker/daemon.json ]; then cp /etc/docker/daemon.json /etc/docker/daemon.json.stbpanel.bak; fi`,
          `python3 -c "import json, os; p='/etc/docker/daemon.json'; d=json.load(open(p)) if os.path.exists(p) and os.path.getsize(p)>0 else {}; d['data-root']=${JSON.stringify(dataRoot)}; open(p,'w').write(json.dumps(d, indent=2))" 2>/dev/null || echo '{"data-root": "${dataRoot}"}' > /etc/docker/daemon.json`,
          'if systemctl is-active docker >/dev/null 2>&1; then systemctl restart docker 2>/dev/null || true; fi',
        ].join('\n');
        await sshPool.exec(deviceId, rootCmd, 30000);
        logs.push(`Docker data-root diarahkan ke ${dataRoot}.`);
      }

      const cfg = sanitizeDockerConfig({
        usbMount,
        dockerDataRoot:
          configureDockerUsb && usbMount
            ? `${usbMount}/docker`
            : probe.dockerDataRoot || undefined,
        rememberContainers: true,
        lastContainers: probe.runningContainers,
        dockerServices: ['docker', 'docker.socket', 'containerd'],
      });

      if (startNow) {
        const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', cfg.dockerServices), 45000);
        if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
        logs.push('Service Docker Engine dijalankan.');
      }

      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: startNow,
        version: def.version,
        config: cfg,
      });

      res.json({
        ok: true,
        plugin: stored,
        output: logs.join('\n') || 'Plugin Docker Engine berhasil dipasang.',
      });
      return;
    }

    if (pluginId === 'casaos') {
      const rawPort = Number(req.body?.casaosPort ?? 81);
      const casaosPort =
        Number.isInteger(rawPort) && rawPort >= 80 && rawPort <= 65535 ? rawPort : 81;
      const installCasaos = Boolean(req.body?.installCasaos);

      if (installCasaos && !probe.casaosInstalled) {
        if (probe.rootDisk.availBytes > 0 && probe.rootDisk.availBytes < 512 * 1024 * 1024) {
          throw new Error(
            'Ruang kosong eMMC / kurang dari 512 MB. Kosongkan ruang terlebih dahulu sebelum install CasaOS.'
          );
        }
        logs.push('Menginstall CasaOS via get.casaos.io ...');
        const cRes = await sshPool.exec(
          deviceId,
          'curl -fsSL https://get.casaos.io | bash 2>&1',
          360000
        );
        if (cRes.code !== 0) {
          throw new Error(`Install CasaOS gagal:\n${cRes.stdout || cRes.stderr}`);
        }
        logs.push('CasaOS berhasil dipasang.');
      }

      if (casaosPort !== 80) {
        const portCmd = [
          'if [ -f /etc/casaos/gateway.ini ]; then',
          '  if [ ! -f /etc/casaos/gateway.ini.stbpanel.bak ]; then cp /etc/casaos/gateway.ini /etc/casaos/gateway.ini.stbpanel.bak; fi',
          `  sed -i -E 's/^port[[:space:]]*=.*/port=${casaosPort}/' /etc/casaos/gateway.ini`,
          '  if systemctl is-active --quiet casaos-gateway 2>/dev/null; then systemctl restart casaos-gateway 2>/dev/null || true; fi',
          `  echo "PORT_UPDATED=${casaosPort}"`,
          'fi',
        ].join('\n');
        const pRes = await sshPool.exec(deviceId, portCmd, 15000);
        if (pRes.stdout.includes('PORT_UPDATED=')) {
          logs.push(`Port CasaOS diatur ke :${casaosPort}.`);
        }
      }

      const casaosServices =
        probe.casaosUnits.length > 0
          ? probe.casaosUnits
          : [
              'casaos-message-bus',
              'casaos-local-storage',
              'casaos-user-service',
              'casaos-app-management',
              'casaos-gateway',
              'casaos',
            ];

      const cfg = sanitizeCasaOsConfig({
        casaosPort,
        casaosServices,
      });

      if (startNow) {
        const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', cfg.casaosServices), 45000);
        if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
        if (cfg.automountUsb) {
          const dRes = await sshPool.exec(deviceId, buildDevmonCommand('start'), 15000);
          if (dRes.stdout.trim()) {
            logs.push(dRes.stdout.trim());
            logs.push('Automount USB (devmon@devmon.service) diaktifkan.');
          }
        }
        logs.push('Service CasaOS dijalankan.');
      }

      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: startNow,
        version: def.version,
        config: cfg,
      });

      res.json({
        ok: true,
        plugin: stored,
        output: logs.join('\n') || 'Plugin CasaOS berhasil dipasang.',
      });
      return;
    }

    if (pluginId === 'samba-nas') {
      if (!probe.sambaInstalled) {
        throw new Error('Paket Samba (smbd) belum terpasang di STB.');
      }
      const svcs = ['smbd', 'nmbd'];
      if (startNow) {
        const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', svcs), 30000);
        if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
        logs.push('Service Samba (smbd/nmbd) dijalankan.');
      }
      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: startNow,
        version: def.version,
        config: { sambaServices: svcs },
      });
      res.json({
        ok: true,
        plugin: stored,
        output: logs.join('\n') || 'Plugin Samba / NAS Share berhasil didaftarkan.',
      });
      return;
    }

    if (pluginId === 'gdrive-backup') {
      if (!probe.rcloneInstalled) {
        const instRes = await sshPool.exec(
          deviceId,
          'export DEBIAN_FRONTEND=noninteractive && apt-get update -qq 2>&1 && apt-get install -y rclone 2>&1 && rclone version | head -n 1',
          180000
        );
        if (instRes.stdout.trim()) logs.push(instRes.stdout.trim());
        if (instRes.code !== 0) {
          throw new Error(`Gagal menginstall rclone:\n${instRes.stdout}\n${instRes.stderr}`.trim());
        }
        logs.push('rclone berhasil diinstall.');
      }
      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: probe.gdriveRemotes.length > 0,
        version: def.version,
        config: {
          defaultRemote: probe.gdriveRemotes[0] || 'gdrive',
          defaultFolder: 'MyLight-Backups',
        },
      });
      res.json({
        ok: true,
        plugin: stored,
        output:
          logs.join('\n') ||
          'Plugin Google Drive Cloud Backup aktif. Klik "Kelola Google Drive" untuk login web & atur jadwal backup.',
      });
      return;
    }

    if (pluginId === 'wifi-nmcli') {
      if (!probe.nmcliInstalled) {
        throw new Error('NetworkManager (nmcli) belum terpasang di STB.');
      }
      const cfg = sanitizeWifiNmcliConfig({});
      if (startNow) {
        const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', cfg.wifiServices), 30000);
        if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
        const optRes = await sshPool.exec(deviceId, buildWifiOptimizeCommand(cfg.wifiRouteMetric), 25000);
        if (optRes.stdout.includes('FIX:NM_ENABLED')) logs.push('NetworkManager diaktifkan saat boot.');
        if (optRes.stdout.includes('FIX:RFKILL_UNBLOCKED')) logs.push('Blokir rfkill WiFi dibuka.');
        if (optRes.stdout.includes('FIX:POWERSAVE_CONF_WRITTEN')) {
          logs.push('Konfigurasi stabilitas WiFi (/etc/NetworkManager/conf.d/99-mylight-wifi-stability.conf) diterapkan.');
        }
        logs.push(`Plugin siap dengan Auto-Connect default ON & metric ${cfg.wifiRouteMetric} (aman LAN).`);
      }
      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: startNow,
        version: def.version,
        config: cfg,
      });
      res.json({
        ok: true,
        plugin: stored,
        output: logs.join('\n') || 'Plugin WiFi Manager (nmcli) berhasil didaftarkan.',
      });
      return;
    }

    if (pluginId === 'bluetooth') {
      if (!probe.btHardware && !probe.bluezInstalled) {
        throw new Error('Perangkat keras Bluetooth (hci*) tidak terdeteksi di STB ini.');
      }
      const wantStart = Boolean(req.body?.startNow === true);
      if (wantStart) {
        const resOn = await sshPool.exec(
          deviceId,
          [
            'if command -v rfkill >/dev/null 2>&1; then rfkill unblock bluetooth 2>/dev/null || true; fi',
            'if [ -f /lib/systemd/system/bluetooth.service ] || [ -f /etc/systemd/system/bluetooth.service ]; then systemctl start bluetooth 2>/dev/null || true; echo "BT_STARTED"; fi',
            'echo "BT_UNBLOCKED"',
          ].join('\n'),
          20000
        );
        if (resOn.stdout.includes('BT_UNBLOCKED')) logs.push('Radio Bluetooth diaktifkan (rfkill unblock).');
        if (resOn.stdout.includes('BT_STARTED')) logs.push('Service bluetooth dijalankan (tetap disabled saat boot agar hemat RAM).');
      } else {
        const resOff = await sshPool.exec(
          deviceId,
          [
            'if [ -f /lib/systemd/system/bluetooth.service ] || [ -f /etc/systemd/system/bluetooth.service ]; then systemctl stop bluetooth 2>/dev/null || true; systemctl disable bluetooth 2>/dev/null || true; fi',
            'if command -v rfkill >/dev/null 2>&1; then rfkill block bluetooth 2>/dev/null || true; fi',
            'echo "BT_OFF"',
          ].join('\n'),
          20000
        );
        if (resOff.stdout.includes('BT_OFF')) logs.push('Bluetooth dimatikan (default hemat daya & 0 beban RAM).');
      }
      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: wantStart,
        version: def.version,
        config: { autoStartOnBoot: false },
      });
      res.json({
        ok: true,
        plugin: stored,
        output: logs.join('\n') || 'Plugin Bluetooth Control berhasil didaftarkan (default OFF).',
      });
      return;
    }

    if (pluginId === 'tunnel-helper') {
      const svcs: string[] = [];
      if (probe.tailscaleInstalled) svcs.push('tailscaled');
      if (probe.cloudflaredInstalled) svcs.push('cloudflared');
      if (svcs.length === 0) {
        throw new Error('Tailscale maupun Cloudflared belum terpasang di STB.');
      }
      if (startNow) {
        const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', svcs), 30000);
        if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
        logs.push(`Service tunnel dijalankan: ${svcs.join(', ')}`);
      }
      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: startNow,
        version: def.version,
        config: { tunnelServices: svcs },
      });
      res.json({
        ok: true,
        plugin: stored,
        output: logs.join('\n') || 'Plugin Tailscale Tunnel berhasil didaftarkan.',
      });
      return;
    }

    if (pluginId === 'cloudflare-tunnel') {
      if (startNow && probe.cloudflaredServiceInstalled) {
        const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', ['cloudflared']), 30000);
        if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
        logs.push('Service cloudflared dijalankan.');
      }
      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: startNow && probe.cloudflaredServiceInstalled && probe.services.cloudflared === 'active',
        version: def.version,
        config: {},
      });
      res.json({
        ok: true,
        plugin: stored,
        output:
          logs.join('\n') ||
          'Plugin Cloudflare Tunnel Controller aktif. Buka "Kelola Cloudflare" untuk login OAuth atau API Token.',
      });
      return;
    }

    if (pluginId === 'fluffychat') {
      const isRunning =
        probe.fluffychatStandaloneActive === 'active' ||
        Boolean(probe.fluffychatSiteEnabled && probe.services.nginx === 'active');
      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: isRunning,
        version: def.version,
        config: {
          installDir: '/var/www/fluffychat',
          port: probe.fluffychatPort || 8088,
        },
      });
      res.json({
        ok: true,
        plugin: stored,
        output: probe.fluffychatInstalled
          ? 'FluffyChat Web terdeteksi! Klik "Kelola FluffyChat" untuk mengatur homeserver, port/domain Nginx, dan update.'
          : 'Plugin FluffyChat didaftarkan. Klik "Kelola FluffyChat" untuk mengunduh & menginstall FluffyChat Web.',
      });
      return;
    }

    if (pluginId === 'aapanel-legacy') {
      const isRunning =
        probe.aapanelWebServer === 'apache'
          ? probe.aapanelApacheActive === 'active'
          : probe.services.nginx === 'active';
      const stored = pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: isRunning,
        version: def.version,
        config: {},
      });
      res.json({
        ok: true,
        plugin: stored,
        output: probe.aapanelDetected
          ? `Environment bekas aaPanel (${probe.aapanelWebServer === 'apache' ? 'Apache' : 'Nginx'}) terdeteksi dan plugin berhasil diaktifkan.`
          : 'Plugin aaPanel Legacy didaftarkan (folder /www/server atau /www/wwwroot belum terdeteksi).',
      });
      return;
    }

    res.status(400).json({ error: `Plugin "${pluginId}" belum didukung.` });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memasang plugin',
    });
  }
});

async function ensureSavedPlugin(deviceId: string, pluginId: string, defaultEnabled: boolean) {
  const def = getPluginDefinition(pluginId);
  if (!def || def.comingSoon) return null;
  let saved = pluginStore.get(deviceId, pluginId);
  if (saved) return saved;

  if (pluginId === 'telegram-notify') {
    const tgCfg = telegramBootStore.getRaw();
    if (telegramBootStore.isConnected(tgCfg)) {
      return pluginStore.upsert({
        deviceId,
        pluginId,
        installed: true,
        enabled: Boolean(tgCfg.enabled),
        version: def.version,
        config: {},
      });
    }
    return null;
  }

  const probe = await probeHost(deviceId);
  if (pluginId === 'web-stack' && (probe.nginxInstalled || probe.mariadbInstalled)) {
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: defaultEnabled,
      version: def.version,
      config: sanitizeWebStackConfig({
        webServices: ['nginx', 'mariadb', probe.phpFpmUnit || 'php8.2-fpm'],
      }),
    });
  } else if (pluginId === 'casaos' && probe.casaosInstalled) {
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: defaultEnabled,
      version: def.version,
      config: sanitizeCasaOsConfig({
        casaosPort: probe.casaosPort || 81,
        casaosServices: probe.casaosUnits.length > 0 ? probe.casaosUnits : undefined,
      }),
    });
  } else if (pluginId === 'docker' && probe.dockerInstalled) {
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: defaultEnabled,
      version: def.version,
      config: sanitizeDockerConfig({
        dockerDataRoot: probe.dockerDataRoot || undefined,
      }),
    });
  } else if (pluginId === 'samba-nas' && probe.sambaInstalled) {
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: defaultEnabled,
      version: def.version,
      config: { sambaServices: ['smbd', 'nmbd'] },
    });
  } else if (pluginId === 'wifi-nmcli' && probe.nmcliInstalled) {
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: defaultEnabled,
      version: def.version,
      config: sanitizeWifiNmcliConfig({}),
    });
  } else if (pluginId === 'bluetooth' && (probe.btHardware || probe.bluezInstalled)) {
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: false,
      version: def.version,
      config: { autoStartOnBoot: false },
    });
  } else if (pluginId === 'tunnel-helper' && (probe.tailscaleInstalled || probe.cloudflaredInstalled)) {
    const svcs: string[] = [];
    if (probe.tailscaleInstalled) svcs.push('tailscaled');
    if (probe.cloudflaredInstalled) svcs.push('cloudflared');
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: defaultEnabled,
      version: def.version,
      config: { tunnelServices: svcs },
    });
  } else if (pluginId === 'cloudflare-tunnel') {
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: defaultEnabled,
      version: def.version,
      config: {},
    });
  } else if (pluginId === 'gdrive-backup') {
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: probe.gdriveRemotes.length > 0,
      version: def.version,
      config: { defaultRemote: probe.gdriveRemotes[0] || 'gdrive', defaultFolder: 'MyLight-Backups' },
    });
  } else if (pluginId === 'fluffychat') {
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: defaultEnabled,
      version: def.version,
      config: { installDir: '/var/www/fluffychat', port: 8088 },
    });
  } else if (pluginId === 'aapanel-legacy' && probe.aapanelDetected) {
    saved = pluginStore.upsert({
      deviceId,
      pluginId,
      installed: true,
      enabled: defaultEnabled,
      version: def.version,
      config: {},
    });
  }
  return saved;
}

// 7) Enable (Active) plugin — starts only this plugin's services
router.post('/:id/plugins/:pluginId/enable', async (req, res) => {
  const { id: deviceId, pluginId } = req.params;
  try {
    const saved = await ensureSavedPlugin(deviceId, pluginId, false);
    if (!saved || !saved.installed) {
      res.status(400).json({ error: 'Plugin belum terpasang. Silakan Install terlebih dahulu.' });
      return;
    }

    const logs: string[] = [];

    if (pluginId === 'telegram-notify') {
      const tgCfg = telegramBootStore.updateSettings({ enabled: true });
      const connected = telegramBootStore.isConnected(tgCfg);
      if (connected) {
        startTelegramBootNotifier();
        syncTelegramBotController();
        logs.push('Monitor Notifikasi IP & Bot Telegram diaktifkan.');
      } else {
        stopTelegramBootNotifier();
        void stopTelegramBotController();
        logs.push(
          'Plugin Telegram diaktifkan. Hubungkan Bot Token dari Home/Kelola Telegram agar monitor mulai berjalan.'
        );
      }
      pluginStore.setEnabledByPlugin('telegram-notify', true);
      const updated = pluginStore.upsert({
        ...saved,
        installed: true,
        enabled: true,
      });
      res.json({ ok: true, plugin: updated, output: logs.join('\n') });
      return;
    }

    if (pluginId === 'web-stack') {
      const cfg = sanitizeWebStackConfig(saved.config as Partial<WebStackConfig>);
      const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', cfg.webServices), 45000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('Web Stack diaktifkan.');
    } else if (pluginId === 'casaos') {
      const cfg = sanitizeCasaOsConfig(saved.config as Partial<CasaOsConfig>);
      // Pastikan casaos-gateway jalan paling awal agar /var/run/casaos/management.url tersedia tanpa timeout
      const orderedCasaOsServices = [...cfg.casaosServices].sort((a, b) =>
        a === 'casaos-gateway' ? -1 : b === 'casaos-gateway' ? 1 : 0
      );
      const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', orderedCasaOsServices), 60000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      if (cfg.automountUsb) {
        const dRes = await sshPool.exec(deviceId, buildDevmonCommand('start'), 15000);
        if (dRes.stdout.trim()) {
          logs.push(dRes.stdout.trim());
          logs.push('Automount USB (devmon@devmon.service) diaktifkan.');
        }
      }
      logs.push('CasaOS diaktifkan.');
    } else if (pluginId === 'docker') {
      const cfg = sanitizeDockerConfig(saved.config as Partial<DockerConfig>);
      const sRes = await sshPool.exec(
        deviceId,
        `${buildServiceCommand('enable', cfg.dockerServices)}\n${buildServiceCommand('start', cfg.dockerServices)}`,
        60000
      );
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      if (cfg.rememberContainers && cfg.lastContainers.length > 0) {
        const restoreCmd = cfg.lastContainers
          .map((c) => `timeout 15 docker start ${shellQuote(c)} >/dev/null 2>&1 || true`)
          .join('\n');
        await sshPool.exec(deviceId, restoreCmd, 45000);
        logs.push(`Restore container terakhir: ${cfg.lastContainers.join(', ')}`);
      }
      logs.push('Docker Engine diaktifkan.');
    } else if (pluginId === 'samba-nas') {
      const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', ['smbd', 'nmbd']), 30000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('Samba / NAS Share diaktifkan.');
    } else if (pluginId === 'wifi-nmcli') {
      const sRes = await sshPool.exec(
        deviceId,
        [
          buildServiceCommand('start', ['NetworkManager']),
          'if command -v rfkill >/dev/null 2>&1; then rfkill unblock wifi 2>/dev/null || true; fi',
          'if command -v nmcli >/dev/null 2>&1; then nmcli radio wifi on 2>&1 || true; fi',
        ].join('\n'),
        30000
      );
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('WiFi Manager (NetworkManager + radio WiFi) diaktifkan.');
    } else if (pluginId === 'bluetooth') {
      const btRes = await sshPool.exec(
        deviceId,
        [
          'if command -v rfkill >/dev/null 2>&1; then rfkill unblock bluetooth 2>/dev/null || true; echo "BT_UNBLOCKED"; fi',
          'if [ -f /lib/systemd/system/bluetooth.service ] || [ -f /etc/systemd/system/bluetooth.service ]; then systemctl start bluetooth 2>/dev/null || true; echo "BT_STARTED"; else echo "BT_NO_BLUEZ"; fi',
        ].join('\n'),
        20000
      );
      if (btRes.stdout.includes('BT_UNBLOCKED')) logs.push('Radio Bluetooth diaktifkan (rfkill unblock bluetooth).');
      if (btRes.stdout.includes('BT_STARTED')) {
        logs.push('Service bluetooth dijalankan (tidak di-enable saat boot agar hemat RAM).');
      } else if (btRes.stdout.includes('BT_NO_BLUEZ')) {
        logs.push('Hardware Bluetooth siap & terbuka. Paket bluez belum terpasang (opsional untuk pairing: apt install bluez).');
      }
    } else if (pluginId === 'tunnel-helper') {
      const rawSvcs = (saved.config as { tunnelServices?: string[] })?.tunnelServices;
      const svcs = Array.isArray(rawSvcs) && rawSvcs.length > 0 ? rawSvcs : ['tailscaled', 'cloudflared'];
      const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', svcs), 30000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('Tailscale Tunnel diaktifkan.');
    } else if (pluginId === 'cloudflare-tunnel') {
      const sRes = await sshPool.exec(deviceId, buildServiceCommand('start', ['cloudflared']), 30000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('Cloudflare Tunnel (cloudflared) diaktifkan.');
    } else if (pluginId === 'gdrive-backup') {
      logs.push('Plugin Google Drive Cloud Backup diaktifkan.');
    } else if (pluginId === 'fluffychat') {
      const enableCmd = [
        'if [ -f /etc/systemd/system/fluffychat-web.service ]; then systemctl enable fluffychat-web.service 2>/dev/null || true; systemctl start fluffychat-web.service 2>&1; echo "FC_STANDALONE";',
        'else',
        '  if [ -f /etc/nginx/sites-available/fluffychat ]; then ln -sf /etc/nginx/sites-available/fluffychat /etc/nginx/sites-enabled/fluffychat; fi',
        '  if command -v nginx >/dev/null 2>&1; then nginx -t 2>&1 && (systemctl is-active --quiet nginx && systemctl reload nginx || systemctl start nginx); fi',
        'fi',
        'echo "FC_ENABLED"',
      ].join('\n');
      const sRes = await sshPool.exec(deviceId, enableCmd, 30000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('FluffyChat Web diaktifkan.');
    } else if (pluginId === 'aapanel-legacy') {
      const sRes = await sshPool.exec(
        deviceId,
        'if [ -x /www/server/apache/bin/httpd ] && [ ! -x /www/server/nginx/sbin/nginx ] && ! command -v nginx >/dev/null 2>&1; then [ -x /etc/init.d/httpd ] && /etc/init.d/httpd start 2>&1 || /www/server/apache/bin/httpd -k start 2>&1; echo "ENGINE=Apache"; elif [ -x /etc/init.d/nginx ]; then /etc/init.d/nginx start 2>&1; echo "ENGINE=Nginx"; elif systemctl cat nginx >/dev/null 2>&1; then systemctl start nginx 2>&1; echo "ENGINE=Nginx"; elif [ -x /www/server/nginx/sbin/nginx ]; then /www/server/nginx/sbin/nginx 2>&1; echo "ENGINE=Nginx"; fi',
        30000
      );
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push(
        sRes.stdout.includes('ENGINE=Apache')
          ? 'aaPanel Legacy (Apache) diaktifkan.'
          : 'aaPanel Legacy (Nginx) diaktifkan.'
      );
    }

    const updated = pluginStore.upsert({
      ...saved,
      installed: true,
      enabled: true,
    });
    res.json({ ok: true, plugin: updated, output: logs.join('\n') });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal mengaktifkan plugin',
    });
  }
});

// 8) Disable plugin — stops only this plugin's services
router.post('/:id/plugins/:pluginId/disable', async (req, res) => {
  const { id: deviceId, pluginId } = req.params;
  try {
    const saved = await ensureSavedPlugin(deviceId, pluginId, true);
    if (!saved || !saved.installed) {
      res.status(400).json({ error: 'Plugin belum terpasang.' });
      return;
    }

    const logs: string[] = [];
    const dropCache = Boolean(req.body?.dropCache);
    let nextConfig = saved.config;

    if (pluginId === 'telegram-notify') {
      telegramBootStore.updateSettings({ enabled: false });
      stopTelegramBootNotifier();
      await stopTelegramBotController();
      pluginStore.setEnabledByPlugin('telegram-notify', false);
      const updated = pluginStore.upsert({
        ...saved,
        installed: true,
        enabled: false,
      });
      res.json({
        ok: true,
        plugin: updated,
        output:
          'Notifikasi IP & Bot Kontrol Telegram dinonaktifkan — monitor, bot poller & timer dihentikan penuh (tidak memakan RAM).',
      });
      return;
    }

    if (pluginId === 'web-stack') {
      const cfg = sanitizeWebStackConfig(saved.config as Partial<WebStackConfig>);
      const sRes = await sshPool.exec(deviceId, buildServiceCommand('stop', cfg.webServices), 45000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('Web Stack dinonaktifkan.');
    } else if (pluginId === 'casaos') {
      const cfg = sanitizeCasaOsConfig(saved.config as Partial<CasaOsConfig>);
      const sRes = await sshPool.exec(deviceId, buildServiceCommand('stop', cfg.casaosServices), 60000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      const dRes = await sshPool.exec(deviceId, buildDevmonCommand('stop'), 15000);
      if (dRes.stdout.trim()) {
        logs.push(dRes.stdout.trim());
        logs.push('Automount USB (devmon@devmon.service) dinonaktifkan.');
      }
      logs.push('CasaOS dinonaktifkan.');
    } else if (pluginId === 'docker') {
      const cfg = sanitizeDockerConfig(saved.config as Partial<DockerConfig>);
      if (cfg.rememberContainers) {
        const psRes = await sshPool.exec(
          deviceId,
          'if command -v docker >/dev/null 2>&1 && systemctl is-active --quiet docker 2>/dev/null; then timeout 5 docker ps --format "{{.Names}}" 2>/dev/null || true; fi',
          15000
        );
        const running = psRes.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (running.length > 0) {
          cfg.lastContainers = running;
          nextConfig = cfg;
          logs.push(`Menyimpan container aktif: ${running.join(', ')}`);
        }
      }
      const sRes = await sshPool.exec(
        deviceId,
        `${buildServiceCommand('stop', cfg.dockerServices)}\n${buildServiceCommand('disable', cfg.dockerServices)}`,
        60000
      );
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('Docker Engine dinonaktifkan & tidak akan auto-start saat boot.');
    } else if (pluginId === 'samba-nas') {
      const sRes = await sshPool.exec(deviceId, buildServiceCommand('stop', ['smbd', 'nmbd']), 30000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('Samba / NAS Share dinonaktifkan.');
    } else if (pluginId === 'wifi-nmcli') {
      // Aman untuk LAN/SSH: jangan stop NetworkManager jika interface ethernet dikelola oleh NM
      const safeDisableCmd = [
        'if command -v nmcli >/dev/null 2>&1; then',
        '  has_eth=$(nmcli -t -f TYPE,STATE dev status 2>/dev/null | grep -E "^ethernet:(connected|connecting|disconnected)" || true)',
        '  nmcli radio wifi off 2>&1 || true',
        '  if [ -n "$has_eth" ]; then',
        '    echo "SAFE_MODE:LAN_PROTECTED"',
        '  else',
        '    echo "SAFE_MODE:WIFI_RADIO_OFF"',
        '  fi',
        'else',
        `  ${buildServiceCommand('stop', ['NetworkManager'])}`,
        'fi',
      ].join('\n');
      const sRes = await sshPool.exec(deviceId, safeDisableCmd, 30000);
      if (sRes.stdout.includes('SAFE_MODE:LAN_PROTECTED')) {
        logs.push('Radio WiFi dimatikan. NetworkManager tetap dibiarkan aktif agar koneksi LAN & SSH tidak terputus.');
      } else if (sRes.stdout.includes('SAFE_MODE:WIFI_RADIO_OFF')) {
        logs.push('Radio WiFi dimatikan (NetworkManager tetap siaga agar SSH/manajemen jaringan aman).');
      } else {
        if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
        logs.push('WiFi Manager (NetworkManager) dinonaktifkan.');
      }
    } else if (pluginId === 'bluetooth') {
      const btRes = await sshPool.exec(
        deviceId,
        [
          'if [ -f /lib/systemd/system/bluetooth.service ] || [ -f /etc/systemd/system/bluetooth.service ]; then systemctl stop bluetooth 2>/dev/null || true; systemctl disable bluetooth 2>/dev/null || true; echo "BT_STOPPED"; fi',
          'if command -v rfkill >/dev/null 2>&1; then rfkill block bluetooth 2>/dev/null || true; echo "BT_BLOCKED"; fi',
        ].join('\n'),
        20000
      );
      if (btRes.stdout.includes('BT_STOPPED')) logs.push('Service bluetooth dihentikan & dinonaktifkan saat boot.');
      if (btRes.stdout.includes('BT_BLOCKED')) logs.push('Radio Bluetooth dimatikan (rfkill block bluetooth) — hemat daya & RAM.');
      if (!btRes.stdout.trim()) logs.push('Bluetooth dinonaktifkan.');
    } else if (pluginId === 'tunnel-helper') {
      const rawSvcs = (saved.config as { tunnelServices?: string[] })?.tunnelServices;
      const svcs = Array.isArray(rawSvcs) && rawSvcs.length > 0 ? rawSvcs : ['tailscaled', 'cloudflared'];
      const sRes = await sshPool.exec(deviceId, buildServiceCommand('stop', svcs), 30000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('Tailscale Tunnel dinonaktifkan.');
    } else if (pluginId === 'cloudflare-tunnel') {
      const sRes = await sshPool.exec(deviceId, buildServiceCommand('stop', ['cloudflared']), 30000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('Cloudflare Tunnel (cloudflared) dinonaktifkan.');
    } else if (pluginId === 'gdrive-backup') {
      logs.push('Plugin Google Drive Cloud Backup dinonaktifkan (remote rclone tetap aman).');
    } else if (pluginId === 'fluffychat') {
      const disableCmd = [
        'if [ -f /etc/systemd/system/fluffychat-web.service ]; then systemctl stop fluffychat-web.service 2>/dev/null || true; systemctl disable fluffychat-web.service 2>/dev/null || true; fi',
        'rm -f /etc/nginx/sites-enabled/fluffychat',
        'if command -v nginx >/dev/null 2>&1 && systemctl is-active --quiet nginx; then nginx -t 2>&1 && systemctl reload nginx; fi',
        'echo "FC_DISABLED"',
      ].join('\n');
      const sRes = await sshPool.exec(deviceId, disableCmd, 30000);
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push('FluffyChat Web dinonaktifkan (file tetap aman).');
    } else if (pluginId === 'aapanel-legacy') {
      const sRes = await sshPool.exec(
        deviceId,
        'if [ -x /www/server/apache/bin/httpd ] && [ ! -x /www/server/nginx/sbin/nginx ] && ! command -v nginx >/dev/null 2>&1; then [ -x /etc/init.d/httpd ] && /etc/init.d/httpd stop 2>&1 || /www/server/apache/bin/httpd -k stop 2>&1; echo "ENGINE=Apache"; elif [ -x /etc/init.d/nginx ]; then /etc/init.d/nginx stop 2>&1; echo "ENGINE=Nginx"; elif systemctl cat nginx >/dev/null 2>&1; then systemctl stop nginx 2>&1; echo "ENGINE=Nginx"; elif [ -x /www/server/nginx/sbin/nginx ]; then /www/server/nginx/sbin/nginx -s stop 2>&1; echo "ENGINE=Nginx"; fi',
        30000
      );
      if (sRes.stdout.trim()) logs.push(sRes.stdout.trim());
      logs.push(
        sRes.stdout.includes('ENGINE=Apache')
          ? 'aaPanel Legacy (Apache) dinonaktifkan.'
          : 'aaPanel Legacy (Nginx) dinonaktifkan.'
      );
    }

    if (dropCache) {
      await sshPool.exec(deviceId, 'sync && echo 3 > /proc/sys/vm/drop_caches 2>/dev/null || true', 10000);
      logs.push('Cache RAM dibersihkan.');
    }

    const updated = pluginStore.upsert({
      ...saved,
      installed: true,
      enabled: false,
      config: nextConfig,
    });
    res.json({ ok: true, plugin: updated, output: logs.join('\n') });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menonaktifkan plugin',
    });
  }
});

// 9) Delete (Uninstall) plugin
router.delete('/:id/plugins/:pluginId', async (req, res) => {
  const { id: deviceId, pluginId } = req.params;
  const purgeApps = Boolean(req.body?.purgeApps);
  const confirmText = String(req.body?.confirmText || '').trim();

  if (pluginId === 'casaos' && purgeApps && confirmText !== 'HAPUS') {
    res.status(400).json({
      error: 'Untuk menghapus CasaOS dari STB, ketik HAPUS sebagai konfirmasi.',
    });
    return;
  }

  const logs: string[] = [];
  try {
    if (pluginId === 'casaos' && purgeApps) {
      logs.push('Menghentikan dan menghapus CasaOS dari STB...');
      const purgeCmd = [
        'systemctl stop casaos casaos-gateway casaos-app-management casaos-local-storage casaos-user-service casaos-message-bus 2>/dev/null || true',
        buildDevmonCommand('stop'),
        'if command -v casaos-uninstall >/dev/null 2>&1; then yes | casaos-uninstall 2>&1 || true; fi',
        'echo "PURGE_DONE"',
      ].join('\n');
      const pRes = await sshPool.exec(deviceId, purgeCmd, 120000);
      if (pRes.stdout.trim()) logs.push(pRes.stdout.trim());
    }

    if (pluginId === 'cloudflare-tunnel' && req.body?.purgeApps) {
      cloudflareStore.clearApiAuth(deviceId);
      logs.push('Kredensial Cloudflare API Token yang tersimpan telah dihapus.');
    }

    if (pluginId === 'gdrive-backup' && req.body?.purgeApps) {
      gdriveStore.removeDevice(deviceId);
      logs.push('Metadata & kredensial OAuth Google Drive di panel telah dihapus (remote rclone di STB tetap aman).');
    }

    if (pluginId === 'telegram-notify') {
      if (purgeApps) {
        await disconnectTelegram();
        pluginStore.remove(deviceId, pluginId);
        logs.push('Kredensial & koneksi Bot Telegram telah dihapus.');
        logs.push('Monitor & timer Telegram dihentikan penuh (0 beban RAM).');
      } else {
        const def = getPluginDefinition('telegram-notify');
        pluginStore.upsert({
          deviceId,
          pluginId,
          installed: false,
          enabled: false,
          version: def?.version || '1.0.0',
          config: {},
        });
        const anyOtherInstalled = pluginStore
          .listByPlugin('telegram-notify')
          .some((p) => p.deviceId !== deviceId && p.installed);
        if (!anyOtherInstalled) {
          telegramBootStore.updateSettings({ enabled: false });
          stopTelegramBootNotifier();
          await stopTelegramBotController();
          logs.push('Monitor, bot poller & timer Telegram dihentikan penuh (0 beban RAM).');
        }
        logs.push('Plugin Notifikasi IP Telegram disembunyikan dari Home.');
      }
      res.json({ ok: true, output: logs.join('\n') });
      return;
    }

    pluginStore.remove(deviceId, pluginId);
    logs.push(`Plugin ${pluginId} dihapus dari STB Panel.`);
    res.json({ ok: true, output: logs.join('\n') });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus plugin',
    });
  }
});

// 10) Update plugin config
router.put('/:id/plugins/:pluginId/config', async (req, res) => {
  const { id: deviceId, pluginId } = req.params;
  try {
    const saved = await ensureSavedPlugin(deviceId, pluginId, true);
    if (!saved) {
      res.status(400).json({ error: 'Plugin belum terpasang.' });
      return;
    }

    const logs: string[] = [];
    if (pluginId === 'web-stack') {
      const nextCfg = sanitizeWebStackConfig(
        req.body || {},
        saved.config as Partial<WebStackConfig>
      );
      const updated = pluginStore.upsert({ ...saved, config: nextCfg });
      res.json({ ok: true, plugin: updated, output: 'Pengaturan Web Stack disimpan.' });
      return;
    }

    if (pluginId === 'casaos') {
      const prevCfg = sanitizeCasaOsConfig(saved.config as Partial<CasaOsConfig>);
      const nextCfg = sanitizeCasaOsConfig(
        req.body || {},
        saved.config as Partial<CasaOsConfig>
      );
      if (nextCfg.casaosPort) {
        const pRes = await sshPool.exec(
          deviceId,
          [
            'if [ -f /etc/casaos/gateway.ini ]; then',
            '  if [ ! -f /etc/casaos/gateway.ini.stbpanel.bak ]; then cp /etc/casaos/gateway.ini /etc/casaos/gateway.ini.stbpanel.bak; fi',
            `  sed -i -E 's/^port[[:space:]]*=.*/port=${nextCfg.casaosPort}/' /etc/casaos/gateway.ini`,
            '  if systemctl is-active --quiet casaos-gateway 2>/dev/null; then systemctl restart casaos-gateway 2>/dev/null || true; fi',
            '  echo "PORT_UPDATED"',
            'fi',
          ].join('\n'),
          15000
        );
        if (pRes.stdout.includes('PORT_UPDATED')) {
          logs.push(`Port CasaOS diperbarui ke :${nextCfg.casaosPort}.`);
        }
      }
      if (req.body && req.body.automountUsb !== undefined) {
        if (nextCfg.automountUsb) {
          const dRes = await sshPool.exec(
            deviceId,
            [
              'if systemctl is-active --quiet casaos 2>/dev/null || systemctl is-active --quiet casaos-gateway 2>/dev/null; then',
              `  ${buildDevmonCommand('start')}`,
              'else',
              '  echo "DEVMON_DEFERRED"',
              'fi',
            ].join('\n'),
            15000
          );
          if (dRes.stdout.includes('start:devmon@devmon.service')) {
            logs.push('Automount USB (devmon@devmon.service) diaktifkan.');
          } else if (dRes.stdout.includes('DEVMON_DEFERRED')) {
            logs.push('Automount USB disimpan — akan otomatis aktif saat CasaOS dinyalakan.');
          }
        } else if (prevCfg.automountUsb !== false || req.body.automountUsb === false) {
          const dRes = await sshPool.exec(deviceId, buildDevmonCommand('stop'), 15000);
          if (dRes.stdout.includes('stop:devmon@devmon.service')) {
            logs.push('Automount USB (devmon@devmon.service) dinonaktifkan.');
          }
        }
      }
      const updated = pluginStore.upsert({ ...saved, config: nextCfg });
      res.json({
        ok: true,
        plugin: updated,
        output: logs.join('\n') || 'Pengaturan CasaOS disimpan.',
      });
      return;
    }

    if (pluginId === 'docker') {
      const nextCfg = sanitizeDockerConfig(
        req.body || {},
        saved.config as Partial<DockerConfig>
      );
      const updated = pluginStore.upsert({ ...saved, config: nextCfg });
      res.json({
        ok: true,
        plugin: updated,
        output: 'Pengaturan Docker Engine disimpan.',
      });
      return;
    }

    if (pluginId === 'wifi-nmcli') {
      const nextCfg = sanitizeWifiNmcliConfig(
        req.body || {},
        saved.config as Partial<WifiNmcliConfig>
      );
      const updated = pluginStore.upsert({ ...saved, config: nextCfg });
      res.json({
        ok: true,
        plugin: updated,
        output: `Pengaturan WiFi Manager disimpan (Auto-Connect default: ${nextCfg.autoConnectEnabled ? 'ON' : 'OFF'}, route metric: ${nextCfg.wifiRouteMetric}).`,
      });
      return;
    }

    res.status(400).json({ error: `Konfigurasi plugin "${pluginId}" belum didukung.` });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi plugin',
    });
  }
});

export default router;
