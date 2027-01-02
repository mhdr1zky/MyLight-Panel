import { evaluateDeviceAlerts } from '../alerts/watchdog';
import { collectMetrics } from '../metrics/collector';
import { buildIpMessage, collectServerIps } from '../notifications/telegramBootNotifier';
import { sshPool } from '../ssh/sshPool';
import { deviceStore } from '../store/deviceStore';
import type { PublicDeviceProfile, SystemMetrics } from '../types';
import {
  assertValidDockerAction,
  assertValidDockerRef,
  assertValidGovernor,
  assertValidPowerAction,
  assertValidServiceAction,
  assertValidServiceName,
  shellQuote,
} from '../utils/sanitize';
import {
  getWebServerStatus,
  startWebServer,
  stopWebServer,
  type WebServerStatus,
} from '../webServerController';

const PROTECTED_PROCESS_NAMES = new Set(['sshd', 'systemd', 'systemd-journald', 'init']);
const SECRET_REDACTION_PATTERNS: Array<[RegExp, string]> = [
  [/(\d{7,12}:[A-Za-z0-9_-]{25,})/g, '[REDACTED_BOT_TOKEN]'],
  [/((?:MYLIGHT_PASSWORD|STBPANEL_PASSWORD|PASSWORD|TOKEN|SECRET|API_KEY)\s*=\s*)([^\s'"]+)/gi, '$1[REDACTED]'],
];

export interface FleetDeviceSummary {
  device: PublicDeviceProfile;
  online: boolean;
  latencyMs: number | null;
  hostname: string;
  os: string;
  uptimeSec: number;
  load1m: number;
  ramPercent: number;
  diskPercent: number;
  tempC: number | null;
  ips: string[];
  error: string | null;
}

export interface TelegramServiceEntry {
  unit: string;
  active: string;
  pinned: boolean;
}

export interface DeviceServicesSnapshot {
  runningCount: number;
  failedCount: number;
  items: TelegramServiceEntry[];
}

export interface TelegramDockerContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
}

export interface DeviceDockerSnapshot {
  available: boolean;
  serviceStatus: string;
  containers: TelegramDockerContainer[];
}

export interface TelegramProcessEntry {
  pid: number;
  user: string;
  cpuPercent: number;
  memPercent: number;
  rssKb: number;
  comm: string;
  protected: boolean;
}

function redactSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_REDACTION_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function listSavedDevices(): PublicDeviceProfile[] {
  return deviceStore.listPublic((id) => sshPool.getStatus(id));
}

export function getSavedDevice(deviceId: string): PublicDeviceProfile | null {
  return listSavedDevices().find((d) => d.id === deviceId) || null;
}

export async function listDevicesSummary(): Promise<FleetDeviceSummary[]> {
  const devices = listSavedDevices();
  if (devices.length === 0) return [];

  const probeCmd = [
    'hostname 2>/dev/null || echo unknown',
    '(grep -m1 "^PRETTY_NAME=" /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d \'"\') || uname -s',
    'cat /proc/uptime 2>/dev/null | awk \'{print $1}\' || echo 0',
    'cat /proc/loadavg 2>/dev/null | awk \'{print $1}\' || echo 0',
    'awk \'/MemTotal/{t=$2} /MemAvailable/{a=$2} END{if(t>0) printf "%.1f", ((t-a)/t)*100; else print 0}\' /proc/meminfo 2>/dev/null || echo 0',
    'df -P / 2>/dev/null | tail -n1 | awk \'{gsub("%","",$5); print $5}\' || echo 0',
    'cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || echo ""',
    'ip -brief addr 2>/dev/null | awk \'/tailscale0|eth0|wlan0/{print $1":"$3}\' | tr \'\\n\' \',\' || echo ""',
  ].join('; echo "---F---"; ');

  const results = await Promise.allSettled(
    devices.map(async (device) => {
      const started = Date.now();
      const execRes = await sshPool.exec(device.id, probeCmd, 8000);
      const latencyMs = Date.now() - started;
      const parts = execRes.stdout.split('---F---').map((s) => s.trim());
      const rawTemp = Number(parts[6]);
      const tempC =
        Number.isFinite(rawTemp) && rawTemp > 0
          ? Math.round((rawTemp > 1000 ? rawTemp / 1000 : rawTemp) * 10) / 10
          : null;

      return {
        device,
        online: true,
        latencyMs,
        hostname: parts[0] || device.host,
        os: parts[1] || 'Linux',
        uptimeSec: Math.floor(Number(parts[2]) || 0),
        load1m: Number(parts[3]) || 0,
        ramPercent: Number(parts[4]) || 0,
        diskPercent: Number(parts[5]) || 0,
        tempC,
        ips: (parts[7] || '').split(',').filter(Boolean),
        error: null,
      };
    })
  );

  return results.map((r, idx) => {
    if (r.status === 'fulfilled') return r.value;
    return {
      device: devices[idx],
      online: false,
      latencyMs: null,
      hostname: devices[idx].host,
      os: '',
      uptimeSec: 0,
      load1m: 0,
      ramPercent: 0,
      diskPercent: 0,
      tempC: null,
      ips: [],
      error: r.reason instanceof Error ? r.reason.message : 'Offline / tidak terjangkau',
    };
  });
}

export async function getDeviceMetrics(deviceId: string): Promise<SystemMetrics> {
  const pinned = deviceStore.getPinnedServices(deviceId);
  if (pinned === null) {
    throw new Error('Server profile tidak ditemukan');
  }
  return collectMetrics(deviceId, pinned);
}

export async function getServerIpReport(): Promise<string> {
  const ips = await collectServerIps(true);
  return buildIpMessage('manual', ips);
}

export async function listDeviceServices(deviceId: string): Promise<DeviceServicesSnapshot> {
  const pinnedRaw = deviceStore.getPinnedServices(deviceId);
  if (pinnedRaw === null) {
    throw new Error('Server profile tidak ditemukan');
  }
  const safePinned = pinnedRaw
    .map((u) => {
      try {
        return assertValidServiceName(u);
      } catch {
        return null;
      }
    })
    .filter((u): u is string => Boolean(u));

  const pinnedArgs = safePinned.map(shellQuote).join(' ');
  const cmd = [
    'echo "===RUN_COUNT==="',
    '(systemctl list-units --type=service --state=running --no-pager --no-legend 2>/dev/null | wc -l) || echo 0',
    'echo "===FAILED==="',
    'systemctl list-units --type=service --state=failed --no-pager --no-legend --plain 2>/dev/null | awk \'{print $1}\' || true',
    'echo "===PINNED==="',
    safePinned.length > 0 ? `systemctl is-active ${pinnedArgs} 2>/dev/null || true` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const res = await sshPool.exec(deviceId, cmd, 12000);
  const runMatch = res.stdout.match(/===RUN_COUNT===\s*\r?\n([^\r\n]+)/);
  const failedMatch = res.stdout.match(/===FAILED===\s*\r?\n([\s\S]*?)===PINNED===/);
  const pinnedMatch = res.stdout.match(/===PINNED===\s*\r?\n([\s\S]*)$/);

  const runningCount = Number((runMatch?.[1] || '0').trim()) || 0;
  const failedUnits = (failedMatch?.[1] || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((u) => u && /^[a-zA-Z0-9@_.:-]+$/.test(u));

  const pinnedStates = (pinnedMatch?.[1] || '').split(/\r?\n/);
  const pinnedSet = new Set(safePinned);
  const items: TelegramServiceEntry[] = [];

  for (const unit of failedUnits) {
    if (!pinnedSet.has(unit)) {
      items.push({ unit, active: 'failed', pinned: false });
    }
  }

  safePinned.forEach((unit, idx) => {
    const active = (pinnedStates[idx] || '').trim() || 'inactive';
    items.push({ unit, active, pinned: true });
  });

  // Sort failed first, then active, then inactive
  items.sort((a, b) => {
    const rank = (s: string) => (s === 'failed' ? 0 : s === 'active' ? 1 : 2);
    return rank(a.active) - rank(b.active) || a.unit.localeCompare(b.unit);
  });

  return {
    runningCount,
    failedCount: failedUnits.length,
    items,
  };
}

export async function runServiceAction(
  deviceId: string,
  unitRaw: string,
  actionRaw: string
): Promise<{ unit: string; action: string; active: string; output: string }> {
  const unit = assertValidServiceName(unitRaw);
  const action = assertValidServiceAction(actionRaw);
  const qUnit = shellQuote(unit);
  const cmd = `systemctl ${action} ${qUnit} 2>&1; echo "STATE:$(systemctl is-active ${qUnit} 2>/dev/null || echo unknown)"`;
  const result = await sshPool.exec(deviceId, cmd, 20000);
  const stateMatch = result.stdout.match(/STATE:(\S+)/);
  const active = stateMatch ? stateMatch[1] : 'unknown';

  if (result.code !== 0 && active === 'unknown') {
    throw new Error(result.stdout.trim() || result.stderr.trim() || 'Aksi service gagal');
  }

  return {
    unit,
    action,
    active,
    output: result.stdout.replace(/STATE:\S+/g, '').trim(),
  };
}

export async function getServiceLogs(
  deviceId: string,
  unitRaw: string,
  lines = 35
): Promise<{ unit: string; logs: string }> {
  const unit = assertValidServiceName(unitRaw);
  const safeLines = Math.max(10, Math.min(80, Math.floor(Number(lines) || 35)));
  const res = await sshPool.exec(
    deviceId,
    `journalctl -u ${shellQuote(unit)} -n ${safeLines} --no-pager 2>&1`,
    12000
  );
  return {
    unit,
    logs: redactSecrets(res.stdout.trim() || '(tidak ada log)'),
  };
}

export async function listDockerContainers(deviceId: string): Promise<DeviceDockerSnapshot> {
  const cmd = [
    'if ! command -v docker >/dev/null 2>&1; then echo "NO_DOCKER"; exit 0; fi',
    'echo "===STATUS==="',
    'systemctl is-active docker 2>/dev/null || echo inactive',
    'echo "===CONTAINERS==="',
    'docker ps -a --format "{{.ID}}|{{.Names}}|{{.Image}}|{{.State}}|{{.Status}}" 2>/dev/null || true',
  ].join('\n');

  const res = await sshPool.exec(deviceId, cmd, 15000);
  if (res.stdout.trim() === 'NO_DOCKER') {
    return { available: false, serviceStatus: 'not-installed', containers: [] };
  }

  const statusMatch = res.stdout.match(/===STATUS===\s*\r?\n([^\r\n]+)/);
  const cMatch = res.stdout.match(/===CONTAINERS===\s*\r?\n([\s\S]*)$/);
  const containers: TelegramDockerContainer[] = (cMatch?.[1] || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [id, name, image, state, status] = line.split('|');
      return {
        id: id || '',
        name: name || id || '',
        image: image || '',
        state: state || 'unknown',
        status: status || '',
      };
    });

  return {
    available: true,
    serviceStatus: statusMatch?.[1]?.trim() || 'unknown',
    containers,
  };
}

export async function runDockerAction(
  deviceId: string,
  refRaw: string,
  actionRaw: string
): Promise<{ ref: string; action: string; output: string }> {
  const ref = assertValidDockerRef(refRaw);
  const action = assertValidDockerAction(actionRaw);
  const cmd =
    action === 'remove'
      ? `docker rm -f ${shellQuote(ref)} 2>&1`
      : `docker ${action} ${shellQuote(ref)} 2>&1`;
  const res = await sshPool.exec(deviceId, cmd, 30000);
  if (res.code !== 0) {
    throw new Error(res.stdout.trim() || res.stderr.trim() || 'Aksi container gagal');
  }
  return { ref, action, output: res.stdout.trim() || 'OK' };
}

export async function getDockerLogs(
  deviceId: string,
  refRaw: string,
  lines = 35
): Promise<{ ref: string; logs: string }> {
  const ref = assertValidDockerRef(refRaw);
  const safeLines = Math.max(10, Math.min(80, Math.floor(Number(lines) || 35)));
  const res = await sshPool.exec(
    deviceId,
    `docker logs --tail ${safeLines} ${shellQuote(ref)} 2>&1`,
    12000
  );
  return {
    ref,
    logs: redactSecrets(res.stdout.trim() || '(tidak ada log)'),
  };
}

export async function runPowerAction(
  deviceId: string,
  actionRaw: string
): Promise<{ action: string; output: string }> {
  const action = assertValidPowerAction(actionRaw);
  let cmd = '';
  switch (action) {
    case 'drop_caches':
      cmd = 'sync && echo 3 > /proc/sys/vm/drop_caches';
      break;
    case 'sync_ntp':
      cmd = 'chronyc makestep 2>/dev/null || timedatectl set-ntp true 2>/dev/null || echo "Synced"';
      break;
    case 'restart_network':
      cmd =
        "nohup sh -c 'sleep 1; systemctl restart NetworkManager 2>/dev/null || systemctl restart networking' >/dev/null 2>&1 &";
      break;
    case 'reboot':
      cmd = "nohup sh -c 'sleep 1; reboot' >/dev/null 2>&1 &";
      break;
    case 'shutdown':
      cmd = "nohup sh -c 'sleep 1; poweroff' >/dev/null 2>&1 &";
      break;
  }

  const res = await sshPool.exec(deviceId, cmd, 10000);
  if (action === 'reboot' || action === 'shutdown') {
    sshPool.disconnect(deviceId);
  }
  return {
    action,
    output: res.stdout.trim() || res.stderr.trim() || 'Perintah berhasil dikirim',
  };
}

export async function setCpuGovernor(
  deviceId: string,
  governorRaw: string
): Promise<{ governor: string }> {
  const governor = assertValidGovernor(governorRaw);
  const qGov = shellQuote(governor);
  const cmd = `for f in /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor; do [ -w "$f" ] && echo ${qGov} > "$f"; done; cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor 2>/dev/null`;
  const res = await sshPool.exec(deviceId, cmd, 10000);
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || 'Gagal mengganti CPU governor');
  }
  return { governor: res.stdout.trim() || governor };
}

export async function getTopProcesses(
  deviceId: string,
  sort: 'mem' | 'cpu' = 'mem',
  limit = 10
): Promise<TelegramProcessEntry[]> {
  const sortFlag = sort === 'cpu' ? '-pcpu' : '-pmem';
  const safeLimit = Math.max(5, Math.min(15, Math.floor(limit)));
  const cmd = `ps -eo pid,user,%cpu,%mem,rss,comm --sort=${sortFlag} | head -n ${safeLimit + 1}`;
  const res = await sshPool.exec(deviceId, cmd, 10000);
  const lines = res.stdout.split(/\r?\n/).slice(1).filter(Boolean);
  const out: TelegramProcessEntry[] = [];

  for (const line of lines) {
    const m = line.trim().match(/^(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\S+)/);
    if (!m) continue;
    const pid = Number(m[1]);
    const comm = m[6];
    out.push({
      pid,
      user: m[2],
      cpuPercent: Number(m[3]),
      memPercent: Number(m[4]),
      rssKb: Number(m[5]),
      comm,
      protected: pid <= 1 || PROTECTED_PROCESS_NAMES.has(comm),
    });
  }
  return out;
}

export async function killDeviceProcess(
  deviceId: string,
  pidRaw: number,
  signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'
): Promise<{ pid: number; comm: string; signal: string }> {
  const pid = Math.floor(Number(pidRaw));
  if (!Number.isInteger(pid) || pid <= 1) {
    throw new Error('PID sistem tidak boleh dihentikan.');
  }
  const check = await sshPool.exec(
    deviceId,
    `ps -p ${pid} -o comm= 2>/dev/null || echo ""`,
    6000
  );
  const comm = check.stdout.trim();
  if (!comm) {
    throw new Error(`Proses PID ${pid} tidak ditemukan.`);
  }
  if (PROTECTED_PROCESS_NAMES.has(comm)) {
    throw new Error(`Proses kritis "${comm}" dilindungi dan tidak boleh dihentikan.`);
  }
  const sigNum = signal === 'SIGKILL' ? '9' : '15';
  const res = await sshPool.exec(deviceId, `kill -${sigNum} ${pid} 2>&1`, 8000);
  if (res.code !== 0) {
    throw new Error(res.stdout.trim() || res.stderr.trim() || `Gagal menghentikan PID ${pid}`);
  }
  return { pid, comm, signal };
}

export async function runAlertCheckNow(deviceId: string) {
  return evaluateDeviceAlerts(deviceId);
}

export async function runShellExec(
  deviceId: string,
  commandRaw: string
): Promise<{ code: number; output: string }> {
  const command = commandRaw.trim();
  if (!command) {
    throw new Error('Perintah shell tidak boleh kosong.');
  }
  const res = await sshPool.exec(deviceId, command, 15000);
  const combined = [res.stdout.trim(), res.stderr.trim() ? `[stderr]\n${res.stderr.trim()}` : '']
    .filter(Boolean)
    .join('\n');
  const safeOutput = redactSecrets(combined || '(tidak ada output)').slice(0, 3200);
  return { code: res.code, output: safeOutput };
}

export function getWebStatus(): WebServerStatus {
  return getWebServerStatus();
}

export async function startWebOnDemand(
  minutes?: number | null,
  onAutoStop?: (clampedMinutes: number) => void
): Promise<WebServerStatus> {
  if (minutes === null || minutes === undefined || minutes <= 0) {
    return startWebServer({ autoStopMinutes: 0 });
  }
  const safeMinutes = Math.max(1, Math.min(240, Math.floor(Number(minutes) || 15)));
  return startWebServer({ autoStopMinutes: safeMinutes, onAutoStop });
}

export async function stopWebNow(): Promise<WebServerStatus> {
  return stopWebServer();
}
