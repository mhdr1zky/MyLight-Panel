import { execFile } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type {
  DiskInfo,
  NetworkInterfaceMetrics,
  PinnedServiceStatus,
  SystemMetrics,
  ThermalZone,
} from '../types';
import { sshPool } from '../ssh/sshPool';
import { assertValidServiceName, shellQuote } from '../utils/sanitize';

interface CpuSample {
  total: number;
  idle: number;
}

interface PrevCpuSnapshot {
  aggregate: CpuSample;
  cores: CpuSample[];
}

interface PrevNetSnapshot {
  timestamp: number;
  counters: Map<string, { rx: number; tx: number }>;
}

interface StaticHostCacheEntry {
  hostname: string;
  os: string;
  kernel: string;
  arch: string;
  model: string;
  coreCount: number;
  availableGovernors: string[];
  fetchedAt: number;
}

interface SlowMetricsCacheEntry {
  disks: DiskInfo[];
  counts: SystemMetrics['counts'];
  fetchedAt: number;
}

const STATIC_CACHE_TTL_MS = 10 * 60 * 1000;
const rawSlowMs = Number(process.env.METRICS_SLOW_INTERVAL_MS);
const SLOW_CACHE_TTL_MS =
  Number.isFinite(rawSlowMs) && rawSlowMs > 0
    ? Math.max(15_000, Math.min(300_000, Math.floor(rawSlowMs)))
    : 30_000;

const prevCpuMap = new Map<string, PrevCpuSnapshot>();
const prevNetMap = new Map<string, PrevNetSnapshot>();
const staticHostCache = new Map<string, StaticHostCacheEntry>();
const slowMetricsCache = new Map<string, SlowMetricsCacheEntry>();

export function clearMetricsCache(deviceId: string): void {
  prevCpuMap.delete(deviceId);
  prevNetMap.delete(deviceId);
  staticHostCache.delete(deviceId);
  slowMetricsCache.delete(deviceId);
}

function splitSections(raw: string): Record<string, string> {
  const sections: Record<string, string> = {};
  const lines = raw.split(/\r?\n/);
  let current = '';
  for (const line of lines) {
    const match = line.match(/^===([A-Z0-9_]+)===$/);
    if (match) {
      current = match[1];
      sections[current] = '';
    } else if (current) {
      sections[current] += (sections[current] ? '\n' : '') + line;
    }
  }
  return sections;
}

function parseCpuStat(block: string): PrevCpuSnapshot {
  let aggregate: CpuSample = { total: 0, idle: 0 };
  const cores: CpuSample[] = [];

  for (const line of block.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (!parts[0] || !parts[0].startsWith('cpu')) continue;
    const nums = parts.slice(1).map((n) => Number(n) || 0);
    if (nums.length < 4) continue;
    const idle = nums[3] + (nums[4] || 0);
    const total = nums.reduce((acc, v) => acc + v, 0);
    if (parts[0] === 'cpu') {
      aggregate = { total, idle };
    } else if (/^cpu\d+$/.test(parts[0])) {
      cores.push({ total, idle });
    }
  }

  return { aggregate, cores };
}

function calcUsage(prev: CpuSample, curr: CpuSample): number {
  const totalDelta = curr.total - prev.total;
  const idleDelta = curr.idle - prev.idle;
  if (totalDelta <= 0) return 0;
  const pct = ((totalDelta - idleDelta) / totalDelta) * 100;
  return Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
}

function parseThermal(block: string): ThermalZone[] {
  const zones: ThermalZone[] = [];
  for (const line of block.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('|');
    if (parts.length < 3) continue;
    const rawTemp = Number(parts[2]);
    if (!Number.isFinite(rawTemp)) continue;
    const tempC = rawTemp > 1000 ? rawTemp / 1000 : rawTemp;
    if (tempC < -20 || tempC > 150) continue;
    zones.push({
      zone: parts[0],
      type: parts[1] || parts[0],
      tempC: Math.round(tempC * 10) / 10,
    });
  }
  return zones;
}

function parseMemory(block: string): SystemMetrics['memory'] {
  const kv: Record<string, number> = {};
  for (const line of block.split('\n')) {
    const match = line.match(/^([A-Za-z0-9_()]+):\s+(\d+)/);
    if (match) {
      kv[match[1]] = Number(match[2]) * 1024;
    }
  }
  const totalBytes = kv.MemTotal || 0;
  const freeBytes = kv.MemFree || 0;
  const buffers = kv.Buffers || 0;
  const cached = (kv.Cached || 0) + (kv.SReclaimable || 0);
  const availableBytes = kv.MemAvailable || freeBytes + buffers + cached;
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const swapTotalBytes = kv.SwapTotal || 0;
  const swapFreeBytes = kv.SwapFree || 0;
  const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);

  return {
    totalBytes,
    usedBytes,
    availableBytes,
    cachedBytes: cached + buffers,
    swapTotalBytes,
    swapUsedBytes,
  };
}

function parseDisks(block: string): DiskInfo[] {
  const disks: DiskInfo[] = [];
  const seenMounts = new Set<string>();
  const lines = block.split('\n');

  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].trim().split(/\s+/);
    if (parts.length < 6) continue;
    const [fsName, sizeStr, usedStr, availStr, , mount] = parts;
    const isRealDev = fsName.startsWith('/dev/') && !fsName.startsWith('/dev/loop');
    const isVarLog = mount === '/var/log';
    if (!isRealDev && !isVarLog) continue;
    if (seenMounts.has(mount)) continue;
    seenMounts.add(mount);

    const sizeBytes = Number(sizeStr) || 0;
    const usedBytes = Number(usedStr) || 0;
    const availBytes = Number(availStr) || 0;
    if (sizeBytes <= 0) continue;

    disks.push({
      filesystem: fsName,
      mount,
      sizeBytes,
      usedBytes,
      availBytes,
      usePercent: Math.round((usedBytes / sizeBytes) * 1000) / 10,
    });
  }

  return disks.sort((a, b) => {
    if (a.mount === '/') return -1;
    if (b.mount === '/') return 1;
    return a.mount.localeCompare(b.mount);
  });
}

function sortInterfaces(interfaces: NetworkInterfaceMetrics[]): NetworkInterfaceMetrics[] {
  return interfaces.sort((a, b) => {
    const rank = (n: string) => {
      if (n === 'eth0') return 0;
      if (n === 'tailscale0') return 1;
      if (n === 'wlan0') return 2;
      return 10;
    };
    return rank(a.name) - rank(b.name) || a.name.localeCompare(b.name);
  });
}

function parseNetwork(
  deviceId: string,
  netDevBlock: string,
  ipMap: Map<string, { state: string; ips: string[] }>,
  nowMs: number
): NetworkInterfaceMetrics[] {
  const prev = prevNetMap.get(deviceId);
  const elapsedSec = prev ? Math.max(0.25, (nowMs - prev.timestamp) / 1000) : 0;
  const currCounters = new Map<string, { rx: number; tx: number }>();
  const interfaces: NetworkInterfaceMetrics[] = [];

  for (const line of netDevBlock.split('\n')) {
    const match = line.trim().match(/^([^:]+):\s*(.+)$/);
    if (!match) continue;
    const name = match[1].trim();
    if (name === 'lo' || name.startsWith('sit') || name.startsWith('ip6tnl')) continue;

    const nums = match[2].trim().split(/\s+/);
    if (nums.length < 10) continue;
    const rxTotalBytes = Number(nums[0]) || 0;
    const txTotalBytes = Number(nums[8]) || 0;
    currCounters.set(name, { rx: rxTotalBytes, tx: txTotalBytes });

    let rxBytesPerSec = 0;
    let txBytesPerSec = 0;
    const prevC = prev?.counters.get(name);
    if (prevC && elapsedSec > 0) {
      rxBytesPerSec = Math.max(0, Math.round((rxTotalBytes - prevC.rx) / elapsedSec));
      txBytesPerSec = Math.max(0, Math.round((txTotalBytes - prevC.tx) / elapsedSec));
    }

    const meta = ipMap.get(name);
    interfaces.push({
      name,
      state: meta?.state || 'UNKNOWN',
      ips: meta?.ips || [],
      rxBytesPerSec,
      txBytesPerSec,
      rxTotalBytes,
      txTotalBytes,
    });
  }

  prevNetMap.set(deviceId, { timestamp: nowMs, counters: currCounters });
  return sortInterfaces(interfaces);
}

function parseIpBlock(ipBlock: string): Map<string, { state: string; ips: string[] }> {
  const ipMap = new Map<string, { state: string; ips: string[] }>();
  for (const line of ipBlock.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const rawName = parts[0].split('@')[0];
    const state = parts[1];
    const ips = parts.slice(2).filter((p) => /^\d+\.\d+\.\d+\.\d+/.test(p));
    ipMap.set(rawName, { state, ips });
  }
  return ipMap;
}

function sanitizePinned(pinnedServices: string[]): string[] {
  return pinnedServices
    .map((u) => {
      try {
        return assertValidServiceName(u);
      } catch {
        return null;
      }
    })
    .filter((u): u is string => Boolean(u));
}

function parseCountsLines(raw: string): SystemMetrics['counts'] {
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  const websitesEnabled = Number(lines[0]) || 0;
  const databases = Number(lines[1]) || 0;
  const dockerLine = lines[2] || '0|0';
  const [dRunStr, dTotStr] = dockerLine.split('|');
  const dockerRunning = Number(dRunStr) || 0;
  const dockerTotal = Number(dTotStr) || 0;
  const servicesRunning = Number(lines[3]) || 0;
  return {
    websitesEnabled,
    databases,
    dockerRunning,
    dockerTotal,
    servicesRunning,
  };
}

function execFileStdout(
  file: string,
  args: string[],
  timeoutMs = 8000
): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (_err, stdout) => {
      // Intentionally resolve stdout even on non-zero exit (e.g. systemctl is-active returns 3 when inactive)
      resolve(String(stdout || ''));
    });
  });
}

async function readTextSafe(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return '';
  }
}

async function collectStaticHostLocal(): Promise<StaticHostCacheEntry> {
  const [osReleaseRaw, modelRaw, availGovRaw, archStdout] = await Promise.all([
    readTextSafe('/etc/os-release'),
    readTextSafe('/proc/device-tree/model'),
    readTextSafe('/sys/devices/system/cpu/cpu0/cpufreq/scaling_available_governors'),
    execFileStdout('uname', ['-m'], 3000),
  ]);

  let osName = 'Linux';
  for (const line of osReleaseRaw.split(/\r?\n/)) {
    if (line.startsWith('PRETTY_NAME=')) {
      osName = line.slice('PRETTY_NAME='.length).trim().replace(/^["']|["']$/g, '') || 'Linux';
      break;
    }
  }

  const model = modelRaw.replace(/\0/g, '').trim() || 'Linux Host';
  const arch = archStdout.trim() || os.arch();
  const availableGovernors = availGovRaw.trim().split(/\s+/).filter(Boolean);

  return {
    hostname: os.hostname() || 'unknown',
    os: osName,
    kernel: os.release(),
    arch,
    model,
    coreCount: Math.max(1, os.cpus().length || 1),
    availableGovernors,
    fetchedAt: Date.now(),
  };
}

async function readLocalThermal(): Promise<ThermalZone[]> {
  try {
    const entries = await fs.readdir('/sys/class/thermal');
    const zoneNames = entries.filter((name) => name.startsWith('thermal_zone')).sort();
    const results = await Promise.all(
      zoneNames.map(async (zone) => {
        const base = path.posix.join('/sys/class/thermal', zone);
        const [typeRaw, tempRaw] = await Promise.all([
          readTextSafe(`${base}/type`),
          readTextSafe(`${base}/temp`),
        ]);
        const val = Number(tempRaw.trim());
        if (!tempRaw.trim() || !Number.isFinite(val)) return null;
        const tempC = val > 1000 ? val / 1000 : val;
        if (tempC < -20 || tempC > 150) return null;
        return {
          zone,
          type: typeRaw.trim() || zone,
          tempC: Math.round(tempC * 10) / 10,
        };
      })
    );
    return results.filter((z): z is ThermalZone => Boolean(z));
  } catch {
    return [];
  }
}

async function readLocalIpMap(): Promise<Map<string, { state: string; ips: string[] }>> {
  const ifaces = os.networkInterfaces();
  const map = new Map<string, { state: string; ips: string[] }>();
  const names = Object.keys(ifaces).filter(
    (name) => name !== 'lo' && !name.startsWith('sit') && !name.startsWith('ip6tnl')
  );

  await Promise.all(
    names.map(async (name) => {
      const entries = ifaces[name] || [];
      const ips = entries
        .filter((e) => e.family === 'IPv4' && e.address)
        .map((e) => {
          const prefix = e.cidr?.includes('/') ? `/${e.cidr.split('/')[1]}` : '';
          return `${e.address}${prefix}`;
        });
      const operstateRaw = await readTextSafe(`/sys/class/net/${name}/operstate`);
      const state = operstateRaw.trim().toUpperCase() || 'UNKNOWN';
      map.set(name, { state, ips });
    })
  );

  return map;
}

async function countLocalNginxSites(): Promise<number> {
  let count = 0;
  try {
    const entries = await fs.readdir('/etc/nginx/sites-enabled', { withFileTypes: true });
    for (const e of entries) {
      if (e.isSymbolicLink() || e.isFile()) count += 1;
    }
  } catch {
    // nginx not installed
  }
  try {
    const entries = await fs.readdir('/etc/nginx/conf.d', { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.conf')) count += 1;
    }
  } catch {
    // ignore
  }
  return count;
}

async function collectSlowMetricsLocal(): Promise<SlowMetricsCacheEntry> {
  const [dfRaw, websitesEnabled, activeStatesRaw, svcRunningRaw] = await Promise.all([
    execFileStdout('df', ['-P', '-B1'], 6000),
    countLocalNginxSites(),
    execFileStdout('systemctl', ['is-active', 'mariadb', 'mysql', 'docker'], 4000),
    execFileStdout(
      'systemctl',
      ['list-units', '--type=service', '--state=running', '--no-pager', '--no-legend'],
      5000
    ),
  ]);

  const activeLines = activeStatesRaw.split(/\r?\n/).map((l) => l.trim());
  const mariadbActive = activeLines[0] === 'active' || activeLines[1] === 'active';
  const dockerActive = activeLines[2] === 'active';

  const [dbCount, dockerCounts] = await Promise.all([
    mariadbActive
      ? execFileStdout('mysql', ['-N', '-e', 'SHOW DATABASES;'], 5000).then((out) =>
          out
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(
              (l) =>
                l &&
                !['information_schema', 'performance_schema', 'mysql', 'sys'].includes(l)
            ).length
        )
      : Promise.resolve(0),
    dockerActive
      ? execFileStdout('docker', ['ps', '-a', '--format', '{{.State}}'], 5000).then((out) => {
          const states = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          return {
            running: states.filter((s) => s === 'running').length,
            total: states.length,
          };
        })
      : Promise.resolve({ running: 0, total: 0 }),
  ]);

  const servicesRunning = svcRunningRaw
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0).length;

  return {
    disks: parseDisks(dfRaw),
    counts: {
      websitesEnabled,
      databases: dbCount,
      dockerRunning: dockerCounts.running,
      dockerTotal: dockerCounts.total,
      servicesRunning,
    },
    fetchedAt: Date.now(),
  };
}

async function collectMetricsLocal(
  deviceId: string,
  safePinned: string[]
): Promise<SystemMetrics> {
  const nowMs = Date.now();
  const needTwoSamples = !prevCpuMap.has(deviceId);
  const cachedStatic = staticHostCache.get(deviceId);
  const needStatic = !cachedStatic || nowMs - cachedStatic.fetchedAt >= STATIC_CACHE_TTL_MS;
  const cachedSlow = slowMetricsCache.get(deviceId);
  const needSlow = !cachedSlow || nowMs - cachedSlow.fetchedAt >= SLOW_CACHE_TTL_MS;

  const [
    stat1Raw,
    uptimeRaw,
    loadavgRaw,
    memRaw,
    netDevRaw,
    freqRaw,
    govRaw,
    thermal,
    ipMap,
    staticHost,
    slowMetrics,
    pinnedRaw,
  ] = await Promise.all([
    readTextSafe('/proc/stat'),
    readTextSafe('/proc/uptime'),
    readTextSafe('/proc/loadavg'),
    readTextSafe('/proc/meminfo'),
    readTextSafe('/proc/net/dev'),
    readTextSafe('/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq'),
    readTextSafe('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor'),
    readLocalThermal(),
    readLocalIpMap(),
    needStatic ? collectStaticHostLocal() : Promise.resolve(cachedStatic),
    needSlow ? collectSlowMetricsLocal() : Promise.resolve(cachedSlow),
    safePinned.length > 0
      ? execFileStdout('systemctl', ['is-active', ...safePinned], 4000)
      : Promise.resolve(''),
  ]);

  if (needStatic) {
    staticHostCache.set(deviceId, staticHost);
  }
  if (needSlow) {
    slowMetricsCache.set(deviceId, slowMetrics);
  }

  let stat2Raw = '';
  if (needTwoSamples) {
    await new Promise((r) => setTimeout(r, 250));
    stat2Raw = await readTextSafe('/proc/stat');
  }

  const stat1 = parseCpuStat(stat1Raw);
  let totalPercent = 0;
  let corePercents: number[] = [];

  if (needTwoSamples && stat2Raw) {
    const stat2 = parseCpuStat(stat2Raw);
    totalPercent = calcUsage(stat1.aggregate, stat2.aggregate);
    corePercents = stat2.cores.map((c, i) => (stat1.cores[i] ? calcUsage(stat1.cores[i], c) : 0));
    prevCpuMap.set(deviceId, stat2);
  } else {
    const prev = prevCpuMap.get(deviceId);
    if (prev) {
      totalPercent = calcUsage(prev.aggregate, stat1.aggregate);
      corePercents = stat1.cores.map((c, i) => (prev.cores[i] ? calcUsage(prev.cores[i], c) : 0));
    }
    prevCpuMap.set(deviceId, stat1);
  }

  const uptimeSec = Math.floor(Number((uptimeRaw.trim().split(/\s+/)[0]) || 0));
  const loadParts = (loadavgRaw.trim() || '0 0 0').split(/\s+/);
  const loadAvg: [number, number, number] = [
    Number(loadParts[0]) || 0,
    Number(loadParts[1]) || 0,
    Number(loadParts[2]) || 0,
  ];

  const rawFreqKhz = Number(freqRaw.trim());
  const freqMhz = Number.isFinite(rawFreqKhz) && rawFreqKhz > 0 ? Math.round(rawFreqKhz / 1000) : null;
  const governor = govRaw.trim() || null;

  const pinnedLines = pinnedRaw.split(/\r?\n/);
  const pinnedServices: PinnedServiceStatus[] = safePinned.map((unit, idx) => ({
    unit,
    active: (pinnedLines[idx] || '').trim() || 'inactive',
  }));

  return {
    timestamp: nowMs,
    hostname: staticHost.hostname,
    os: staticHost.os,
    kernel: staticHost.kernel,
    arch: staticHost.arch,
    model: staticHost.model,
    uptimeSec,
    coreCount: staticHost.coreCount,
    loadAvg,
    cpu: {
      totalPercent,
      cores: corePercents,
      freqMhz,
      governor,
      availableGovernors: staticHost.availableGovernors,
    },
    thermal,
    memory: parseMemory(memRaw),
    disks: slowMetrics.disks,
    network: {
      interfaces: parseNetwork(deviceId, netDevRaw, ipMap, nowMs),
    },
    counts: slowMetrics.counts,
    pinnedServices,
  };
}

export async function collectMetrics(
  deviceId: string,
  pinnedServices: string[]
): Promise<SystemMetrics> {
  const safePinned = sanitizePinned(pinnedServices);

  if (sshPool.isLocalFastPath(deviceId)) {
    return collectMetricsLocal(deviceId, safePinned);
  }

  const nowMs = Date.now();
  const needTwoSamples = !prevCpuMap.has(deviceId);
  const cachedStatic = staticHostCache.get(deviceId);
  const needStatic = !cachedStatic || nowMs - cachedStatic.fetchedAt >= STATIC_CACHE_TTL_MS;
  const cachedSlow = slowMetricsCache.get(deviceId);
  const needSlow = !cachedSlow || nowMs - cachedSlow.fetchedAt >= SLOW_CACHE_TTL_MS;
  const pinnedArgs = safePinned.map(shellQuote).join(' ');

  const cmd = [
    needStatic ? 'echo "===STATIC==="' : '',
    needStatic ? 'hostname 2>/dev/null || echo unknown' : '',
    needStatic
      ? '(grep -m1 "^PRETTY_NAME=" /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d \'"\') || uname -s'
      : '',
    needStatic ? 'uname -r' : '',
    needStatic ? 'uname -m' : '',
    needStatic ? 'tr -d "\\0" < /proc/device-tree/model 2>/dev/null || echo "Linux Host"' : '',
    needStatic ? 'echo' : '',
    needStatic ? 'nproc 2>/dev/null || echo 1' : '',
    needStatic
      ? 'cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_available_governors 2>/dev/null || echo ""'
      : '',
    'echo "===HOST==="',
    'cat /proc/uptime 2>/dev/null || echo "0 0"',
    'cat /proc/loadavg 2>/dev/null || echo "0 0 0"',
    'echo "===STAT1==="',
    'grep "^cpu" /proc/stat 2>/dev/null',
    needTwoSamples ? 'sleep 0.25' : '',
    needTwoSamples ? 'echo "===STAT2==="' : '',
    needTwoSamples ? 'grep "^cpu" /proc/stat 2>/dev/null' : '',
    'echo "===THERMAL==="',
    'for z in /sys/class/thermal/thermal_zone*; do [ -r "$z/temp" ] && echo "$(basename "$z")|$(cat "$z/type" 2>/dev/null)|$(cat "$z/temp" 2>/dev/null)"; done',
    'echo "===CPUFREQ==="',
    'cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq 2>/dev/null || echo ""',
    'cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor 2>/dev/null || echo ""',
    'echo "===MEM==="',
    'cat /proc/meminfo 2>/dev/null',
    needSlow ? 'echo "===DISK==="' : '',
    needSlow ? 'df -P -B1 2>/dev/null' : '',
    'echo "===NETDEV==="',
    'cat /proc/net/dev 2>/dev/null',
    'echo "===IP==="',
    'ip -brief addr 2>/dev/null',
    needSlow ? 'echo "===COUNTS==="' : '',
    needSlow
      ? '(find /etc/nginx/sites-enabled -maxdepth 1 \\( -type l -o -type f \\) 2>/dev/null; find /etc/nginx/conf.d -maxdepth 1 -type f -name "*.conf" 2>/dev/null) | wc -l'
      : '',
    needSlow
      ? '( (systemctl is-active -q mariadb 2>/dev/null || systemctl is-active -q mysql 2>/dev/null) && mysql -N -e "SHOW DATABASES;" 2>/dev/null | grep -Ev "^(information_schema|performance_schema|mysql|sys)$" | wc -l ) || echo 0'
      : '',
    needSlow
      ? '( systemctl is-active -q docker 2>/dev/null && command -v docker >/dev/null 2>&1 && docker ps -a --format "{{.State}}" 2>/dev/null | awk \'BEGIN{r=0;t=0} {t++; if($1=="running") r++} END{print r"|"t}\' ) || echo "0|0"'
      : '',
    needSlow
      ? '(systemctl list-units --type=service --state=running --no-pager --no-legend 2>/dev/null | wc -l) || echo 0'
      : '',
    'echo "===PINNED==="',
    safePinned.length > 0 ? `systemctl is-active ${pinnedArgs} 2>/dev/null || true` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const res = await sshPool.exec(deviceId, cmd, 15000);
  const sections = splitSections(res.stdout);

  let staticHost: StaticHostCacheEntry;
  if (needStatic && sections.STATIC) {
    const sLines = sections.STATIC.split('\n').map((l) => l.trim());
    staticHost = {
      hostname: sLines[0] || 'unknown',
      os: sLines[1] || 'Linux',
      kernel: sLines[2] || '',
      arch: sLines[3] || '',
      model: sLines[4] || 'Linux Host',
      coreCount: Math.max(1, Number(sLines[5]) || 1),
      availableGovernors: (sLines[6] || '').split(/\s+/).filter(Boolean),
      fetchedAt: nowMs,
    };
    staticHostCache.set(deviceId, staticHost);
  } else {
    staticHost = cachedStatic || {
      hostname: 'unknown',
      os: 'Linux',
      kernel: '',
      arch: '',
      model: 'Linux Host',
      coreCount: 1,
      availableGovernors: [],
      fetchedAt: 0,
    };
  }

  let slowMetrics: SlowMetricsCacheEntry;
  if (needSlow && (sections.DISK !== undefined || sections.COUNTS !== undefined)) {
    slowMetrics = {
      disks: parseDisks(sections.DISK || ''),
      counts: parseCountsLines(sections.COUNTS || ''),
      fetchedAt: nowMs,
    };
    slowMetricsCache.set(deviceId, slowMetrics);
  } else {
    slowMetrics = cachedSlow || {
      disks: [],
      counts: {
        websitesEnabled: 0,
        databases: 0,
        dockerRunning: 0,
        dockerTotal: 0,
        servicesRunning: 0,
      },
      fetchedAt: 0,
    };
  }

  const hostLines = (sections.HOST || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const uptimeParts = (hostLines[0] || '0').split(/\s+/);
  const uptimeSec = Math.floor(Number(uptimeParts[0]) || 0);
  const loadParts = (hostLines[1] || '0 0 0').split(/\s+/);
  const loadAvg: [number, number, number] = [
    Number(loadParts[0]) || 0,
    Number(loadParts[1]) || 0,
    Number(loadParts[2]) || 0,
  ];

  const stat1 = parseCpuStat(sections.STAT1 || '');
  let totalPercent = 0;
  let corePercents: number[] = [];

  if (needTwoSamples && sections.STAT2) {
    const stat2 = parseCpuStat(sections.STAT2);
    totalPercent = calcUsage(stat1.aggregate, stat2.aggregate);
    corePercents = stat2.cores.map((c, i) => (stat1.cores[i] ? calcUsage(stat1.cores[i], c) : 0));
    prevCpuMap.set(deviceId, stat2);
  } else {
    const prev = prevCpuMap.get(deviceId);
    if (prev) {
      totalPercent = calcUsage(prev.aggregate, stat1.aggregate);
      corePercents = stat1.cores.map((c, i) => (prev.cores[i] ? calcUsage(prev.cores[i], c) : 0));
    }
    prevCpuMap.set(deviceId, stat1);
  }

  const freqLines = (sections.CPUFREQ || '').split('\n').map((l) => l.trim());
  const rawFreqKhz = Number(freqLines[0]);
  const freqMhz = Number.isFinite(rawFreqKhz) && rawFreqKhz > 0 ? Math.round(rawFreqKhz / 1000) : null;
  const governor = freqLines[1] || null;

  const pinnedLines = (sections.PINNED || '').split(/\r?\n/);
  const pinnedStatus: PinnedServiceStatus[] = safePinned.map((unit, idx) => ({
    unit,
    active: (pinnedLines[idx] || '').trim() || 'inactive',
  }));

  return {
    timestamp: nowMs,
    hostname: staticHost.hostname,
    os: staticHost.os,
    kernel: staticHost.kernel,
    arch: staticHost.arch,
    model: staticHost.model,
    uptimeSec,
    coreCount: staticHost.coreCount,
    loadAvg,
    cpu: {
      totalPercent,
      cores: corePercents,
      freqMhz,
      governor,
      availableGovernors: staticHost.availableGovernors,
    },
    thermal: parseThermal(sections.THERMAL || ''),
    memory: parseMemory(sections.MEM || ''),
    disks: slowMetrics.disks,
    network: {
      interfaces: parseNetwork(
        deviceId,
        sections.NETDEV || '',
        parseIpBlock(sections.IP || ''),
        nowMs
      ),
    },
    counts: slowMetrics.counts,
    pinnedServices: pinnedStatus,
  };
}
