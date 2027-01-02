import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Cpu,
  Globe,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Skull,
  Trash2,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import type { AntiCrashShieldStatus, ProcessItem } from '../types';

type ProcessSortKey = 'pid' | 'user' | 'cpu' | 'mem' | 'args';
type SortDirection = 'asc' | 'desc';

interface HealthPageProps {
  deviceId: string;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}

export function HealthPage({ deviceId, onNotify }: HealthPageProps) {
  const [subTab, setSubTab] = useState<'processes' | 'tuning' | 'tunnels' | 'anticrash'>('processes');
  const [sortBy, setSortBy] = useState<'mem' | 'cpu'>('mem');
  const [tableSort, setTableSort] = useState<{ key: ProcessSortKey; dir: SortDirection }>({
    key: 'mem',
    dir: 'desc',
  });
  const [processes, setProcesses] = useState<ProcessItem[]>([]);
  const [tuning, setTuning] = useState<{
    varlogDisk: { sizeBytes: number; usedBytes: number; availBytes: number; usePercent: number } | null;
    varlogFiles: Array<{ sizeBytes: number; path: string }>;
    phpFpm: Record<string, string>;
    phpIni: Record<string, string>;
    mariadb: Record<string, string>;
  } | null>(null);
  const [tunnels, setTunnels] = useState<{
    tailscaleServeAvailable: boolean;
    tailscaleServeStatus: string;
    cloudflaredInstalled: boolean;
    cloudflaredStatus: string;
    enabledSites: string[];
  } | null>(null);
  const [shield, setShield] = useState<AntiCrashShieldStatus | null>(null);
  const [shieldBusy, setShieldBusy] = useState(false);
  const [shieldSelectedSvcs, setShieldSelectedSvcs] = useState<string[]>([]);
  const [shieldForm, setShieldForm] = useState({
    bootDelaySec: 25,
    stepDelaySec: 5,
    minFreeMb: 150,
    maxTempC: 83,
    maxLoadInt: 6,
    maxDiskPct: 95,
    maxUncleanBoots: 3,
  });
  const [loading, setLoading] = useState(true);

  const syncShieldState = useCallback((s: AntiCrashShieldStatus | null) => {
    setShield(s);
    if (!s) return;
    setShieldForm(s.thresholds);
    if (s.staggerServices.length > 0) {
      setShieldSelectedSvcs(s.staggerServices);
    } else {
      const skip = new Set(['docker.service', 'docker.socket', 'containerd.service', 'samba-ad-dc.service', 'openvpn.service']);
      setShieldSelectedSvcs(
        s.detectedHeavyServices.filter((c) => (c.enabled || c.active) && !skip.has(c.unit)).map((c) => c.unit)
      );
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [pRes, tRes, tunRes, acRes] = await Promise.all([
        api.listProcesses(deviceId, sortBy),
        api.getHealthTuning(deviceId),
        api.getTunnelsStatus(deviceId),
        api.getAntiCrashStatus(deviceId).catch(() => null),
      ]);
      setProcesses(pRes.processes);
      setTuning(tRes);
      setTunnels(tunRes);
      if (acRes) syncShieldState(acRes);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat Health & Processes');
    } finally {
      setLoading(false);
    }
  }, [deviceId, sortBy, onNotify, syncShieldState]);

  const toggleShieldSvc = (unit: string) => {
    setShieldSelectedSvcs((prev) =>
      prev.includes(unit) ? prev.filter((u) => u !== unit) : [...prev, unit]
    );
  };

  const handleInstallShield = async () => {
    setShieldBusy(true);
    try {
      const res = await api.installAntiCrashShield(deviceId, {
        staggeredServices: shieldSelectedSvcs,
        ...shieldForm,
      });
      syncShieldState(res.status);
      onNotify('success', res.message);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memasang Anti-Crash Shield');
    } finally {
      setShieldBusy(false);
    }
  };

  const handleResetSafeMode = async () => {
    setShieldBusy(true);
    try {
      const res = await api.resetAntiCrashSafeMode(deviceId);
      syncShieldState(res.status);
      onNotify('success', res.message);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mereset Safe Mode');
    } finally {
      setShieldBusy(false);
    }
  };

  const handleUninstallShield = async () => {
    if (!window.confirm('Copot Anti-Crash Shield dan aktifkan kembali service staggered saat boot?')) {
      return;
    }
    setShieldBusy(true);
    try {
      const res = await api.uninstallAntiCrashShield(deviceId, true);
      syncShieldState(res.status);
      onNotify('success', res.message);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mencopot Anti-Crash Shield');
    } finally {
      setShieldBusy(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleQuickSort = (mode: 'mem' | 'cpu') => {
    setSortBy(mode);
    setTableSort({ key: mode, dir: 'desc' });
  };

  const handleColumnSort = (key: ProcessSortKey) => {
    if (tableSort.key === key) {
      setTableSort((prev) => ({ key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }));
      return;
    }
    const defaultDir: SortDirection = key === 'cpu' || key === 'mem' ? 'desc' : 'asc';
    if (key === 'cpu' || key === 'mem') {
      setSortBy(key);
    }
    setTableSort({ key, dir: defaultDir });
  };

  const sortedProcesses = useMemo(() => {
    const dir = tableSort.dir === 'asc' ? 1 : -1;
    return [...processes].sort((a, b) => {
      let cmp = 0;
      switch (tableSort.key) {
        case 'pid':
          cmp = a.pid - b.pid;
          break;
        case 'user':
          cmp = a.user.localeCompare(b.user, undefined, { sensitivity: 'base' });
          break;
        case 'cpu':
          cmp = a.cpuPercent - b.cpuPercent;
          break;
        case 'mem':
          cmp = a.memPercent - b.memPercent || a.rssKb - b.rssKb;
          break;
        case 'args':
          cmp = a.args.localeCompare(b.args, undefined, { sensitivity: 'base' });
          break;
      }
      if (cmp !== 0) return cmp * dir;
      return a.pid - b.pid;
    });
  }, [processes, tableSort]);

  const renderSortHeader = (key: ProcessSortKey, label: string) => {
    const isActive = tableSort.key === key;
    return (
      <th
        className="px-4 py-2"
        aria-sort={isActive ? (tableSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      >
        <button
          type="button"
          onClick={() => handleColumnSort(key)}
          title={`Urutkan berdasarkan ${label}`}
          className={`inline-flex items-center gap-1 uppercase transition-colors hover:text-slate-200 ${
            isActive ? 'text-cyan-300' : 'text-slate-500'
          }`}
        >
          <span>{label}</span>
          {isActive ? (
            tableSort.dir === 'asc' ? (
              <ArrowUp className="h-3 w-3 shrink-0" />
            ) : (
              <ArrowDown className="h-3 w-3 shrink-0" />
            )
          ) : (
            <ArrowUpDown className="h-3 w-3 shrink-0 opacity-45" />
          )}
        </button>
      </th>
    );
  };

  const handleKill = async (p: ProcessItem) => {
    try {
      await api.killProcess(deviceId, p.pid, 'SIGTERM');
      onNotify('success', `SIGTERM dikirim ke ${p.comm} (PID ${p.pid})`);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghentikan proses');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-100">
            <Cpu className="h-5 w-5 text-cyan-400" />
            Health, Processes &amp; HTTPS
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Pantau proses hidup, optimasi PHP 8.2 / MariaDB / ZRAM <code>/var/log</code>, dan status
            tunnel HTTPS.
          </p>
        </div>
        <button
          onClick={() => void loadAll()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-2">
        {[
          { id: 'processes' as const, label: 'Process Manager', icon: Activity },
          { id: 'tuning' as const, label: 'Performance & /var/log', icon: Cpu },
          { id: 'tunnels' as const, label: 'HTTPS & Tunnel', icon: Globe },
          { id: 'anticrash' as const, label: 'Anti-Crash Shield', icon: ShieldCheck },
        ].map((item) => {
          const Icon = item.icon;
          const showDot =
            item.id === 'anticrash' &&
            Boolean(shield?.supported && (!shield.installed || shield.needsUpgrade || shield.safeModeActive));
          return (
            <button
              key={item.id}
              onClick={() => setSubTab(item.id)}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold ${
                subTab === item.id
                  ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-inset ring-cyan-500/30'
                  : 'text-slate-400 hover:bg-slate-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
              {showDot && (
                <span
                  className={`h-2 w-2 rounded-full ${
                    shield?.safeModeActive ? 'bg-rose-400' : 'bg-amber-400'
                  }`}
                />
              )}
            </button>
          );
        })}
      </div>

      {subTab === 'processes' && (
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-[#0f172a]">
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3 text-xs">
            <span className="font-semibold text-slate-200">Top {processes.length} Proses</span>
            <div className="flex gap-1.5">
              <button
                onClick={() => handleQuickSort('mem')}
                className={`rounded-lg px-2.5 py-1 ${
                  sortBy === 'mem' ? 'bg-cyan-600 text-white' : 'bg-slate-800 text-slate-300'
                }`}
              >
                Urut RAM
              </button>
              <button
                onClick={() => handleQuickSort('cpu')}
                className={`rounded-lg px-2.5 py-1 ${
                  sortBy === 'cpu' ? 'bg-cyan-600 text-white' : 'bg-slate-800 text-slate-300'
                }`}
              >
                Urut CPU
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-900/60 text-[11px] uppercase text-slate-500">
                <tr>
                  {renderSortHeader('pid', 'PID')}
                  {renderSortHeader('user', 'User')}
                  {renderSortHeader('cpu', 'CPU')}
                  {renderSortHeader('mem', 'RAM')}
                  {renderSortHeader('args', 'Proses')}
                  <th className="px-4 py-2 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {sortedProcesses.map((p) => (
                  <tr key={p.pid} className="hover:bg-slate-800/30">
                    <td className="px-4 py-2 font-mono text-slate-300">{p.pid}</td>
                    <td className="px-4 py-2 text-slate-400">{p.user}</td>
                    <td className="px-4 py-2 font-mono text-cyan-300">{p.cpuPercent.toFixed(1)}%</td>
                    <td className="px-4 py-2 font-mono text-emerald-300">
                      {p.memPercent.toFixed(1)}% ({formatBytes(p.rssKb * 1024)})
                    </td>
                    <td className="max-w-md truncate px-4 py-2 font-mono text-[11px] text-slate-300">
                      {p.args}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {p.protected ? (
                        <span className="inline-flex items-center gap-1 text-[10px] text-amber-400/80">
                          <Lock className="h-3 w-3" />
                          Sistem
                        </span>
                      ) : (
                        <button
                          onClick={() => void handleKill(p)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] font-semibold text-rose-300 hover:bg-rose-500/20"
                        >
                          <Skull className="h-3 w-3" />
                          Kill
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'tuning' && tuning && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="rounded-2xl border border-slate-800 bg-[#0f172a] p-4">
              <div className="mb-2 text-sm font-bold text-slate-100">PHP 8.2-FPM &amp; INI</div>
              <div className="space-y-1 font-mono text-[11px] text-slate-300">
                {Object.entries({ ...tuning.phpFpm, ...tuning.phpIni }).map(([k, v]) => (
                  <div key={k} className="flex justify-between border-b border-slate-800/60 py-1">
                    <span className="text-slate-400">{k}</span>
                    <span className="text-cyan-300">{v}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-[#0f172a] p-4">
              <div className="mb-2 text-sm font-bold text-slate-100">MariaDB Key Variables</div>
              <div className="space-y-1 font-mono text-[11px] text-slate-300">
                {Object.entries(tuning.mariadb).map(([k, v]) => (
                  <div key={k} className="flex justify-between border-b border-slate-800/60 py-1">
                    <span className="text-slate-400">{k}</span>
                    <span className="text-emerald-300">
                      {k === 'innodb_buffer_pool_size' ? formatBytes(Number(v)) : v}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-[#0f172a] p-4">
            <div className="mb-3 flex items-center justify-between">
              <div className="text-sm font-bold text-slate-100">ZRAM /var/log Guard</div>
              {tuning.varlogDisk && (
                <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 font-mono text-[11px] text-amber-300">
                  {tuning.varlogDisk.usePercent}% ({formatBytes(tuning.varlogDisk.usedBytes)} /{' '}
                  {formatBytes(tuning.varlogDisk.sizeBytes)})
                </span>
              )}
            </div>
            <div className="space-y-1.5">
              {tuning.varlogFiles.map((f) => (
                <div
                  key={f.path}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs"
                >
                  <span className="truncate font-mono text-[11px] text-slate-300">{f.path}</span>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-slate-400">{formatBytes(f.sizeBytes)}</span>
                    <button
                      onClick={async () => {
                        await api.truncateVarLog(deviceId, f.path);
                        onNotify('success', `Log ${f.path} dikosongkan`);
                        await loadAll();
                      }}
                      className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/20"
                    >
                      <Trash2 className="h-3 w-3" />
                      Truncate
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {subTab === 'tunnels' && tunnels && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-slate-800 bg-[#0f172a] p-5">
            <div className="text-sm font-bold text-slate-100">Tailscale Serve</div>
            <pre className="mt-3 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-300">
              {tunnels.tailscaleServeAvailable
                ? tunnels.tailscaleServeStatus || 'Belum ada mapping tailscale serve aktif.'
                : 'Tailscale tidak tersedia.'}
            </pre>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-[#0f172a] p-5">
            <div className="flex items-center justify-between">
              <div className="text-sm font-bold text-slate-100">Cloudflare Tunnel (cloudflared)</div>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                  tunnels.cloudflaredStatus === 'active'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                {tunnels.cloudflaredInstalled ? tunnels.cloudflaredStatus : 'Belum Terpasang'}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-400">
              Site Nginx aktif: <code className="text-cyan-300">{tunnels.enabledSites.join(', ') || '-'}</code>
            </p>
          </div>
        </div>
      )}

      {subTab === 'anticrash' && (
        <div className="space-y-4">
          {!shield ? (
            <div className="rounded-2xl border border-slate-800 bg-[#0f172a] p-5 text-xs text-slate-400">
              Status Anti-Crash Shield belum termuat. Klik Refresh untuk mendeteksi.
            </div>
          ) : !shield.supported ? (
            <div className="rounded-2xl border border-slate-800 bg-[#0f172a] p-5 text-xs text-slate-400">
              Perangkat target tidak mendukung systemd Anti-Crash Shield.
            </div>
          ) : (
            <>
              <div
                className={`flex flex-wrap items-start justify-between gap-4 rounded-2xl border p-5 ${
                  shield.safeModeActive
                    ? 'border-rose-500/40 bg-rose-500/10'
                    : !shield.installed || shield.needsUpgrade
                      ? 'border-amber-500/35 bg-amber-500/10'
                      : 'border-emerald-500/30 bg-emerald-500/10'
                }`}
              >
                <div className="flex items-start gap-3">
                  {shield.installed && !shield.needsUpgrade && !shield.safeModeActive ? (
                    <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                  ) : (
                    <ShieldAlert
                      className={`mt-0.5 h-5 w-5 shrink-0 ${
                        shield.safeModeActive ? 'text-rose-400' : 'text-amber-400'
                      }`}
                    />
                  )}
                  <div>
                    <div className="text-sm font-bold text-slate-100">
                      {shield.recommendation.title}
                    </div>
                    <p className="mt-1 text-xs text-slate-300">{shield.recommendation.message}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={shieldBusy}
                    onClick={() => void handleInstallShield()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {shieldBusy
                      ? 'Memproses...'
                      : shield.installed && !shield.needsUpgrade
                        ? 'Perbarui Shield'
                        : '1-Klik Pasang Shield'}
                  </button>
                  {(shield.safeModeActive || shield.uncleanBoots > 0) && (
                    <button
                      type="button"
                      disabled={shieldBusy}
                      onClick={() => void handleResetSafeMode()}
                      className="rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                    >
                      Reset Safe Mode
                    </button>
                  )}
                  {(shield.installed || shield.needsUpgrade) && (
                    <button
                      type="button"
                      disabled={shieldBusy}
                      onClick={() => void handleUninstallShield()}
                      className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                    >
                      Copot
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                <div className="rounded-xl border border-slate-800 bg-[#0f172a] p-3.5">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">Status Shield</div>
                  <div className="mt-1 font-mono text-sm font-bold text-slate-100">
                    {shield.installed ? (shield.needsUpgrade ? 'Perlu Upgrade' : 'Terpadu Aktif') : 'Belum Terpasang'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0f172a] p-3.5">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">Live Health Guard</div>
                  <div className="mt-1 font-mono text-sm font-bold text-emerald-300">
                    {shield.healthGuardActive}
                    {shield.healthGuardMemKb !== null ? ` (${shield.healthGuardMemKb} KB)` : ''}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0f172a] p-3.5">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">Auto-Cut / Gagal Boot</div>
                  <div className="mt-1 font-mono text-sm font-bold text-slate-100">
                    {shield.cutCount} cut / {shield.uncleanBoots} boot
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0f172a] p-3.5">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">Auto Safe Mode</div>
                  <div className="mt-1 font-mono text-sm font-bold text-slate-100">
                    {shield.safeModeActive ? 'AKTIF' : 'Normal'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0f172a] p-3.5">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">SSH OOM / panic</div>
                  <div className="mt-1 font-mono text-sm font-bold text-cyan-300">
                    {shield.sshOomProtected ? '-900' : 'Off'} / {shield.kernelPanic}s
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0f172a] p-3.5">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">RAM / Suhu / Disk</div>
                  <div className="mt-1 font-mono text-sm font-bold text-slate-100">
                    {shield.memAvailMb ?? '-'} MB / {shield.tempC ?? '-'}°C / {shield.diskUsedPct ?? '-'}%
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-2xl border border-slate-800 bg-[#0f172a] p-4">
                  <div className="mb-2 text-sm font-bold text-slate-100">
                    Service Staggered Boot ({shieldSelectedSvcs.length} dipilih)
                  </div>
                  <p className="mb-3 text-[11px] text-slate-400">
                    Dijalankan bertahap setelah SSH hidup dengan batas cgroup <code>MemoryHigh</code>,{' '}
                    <code>MemoryMax</code>, dan <code>CPUQuota=200%</code>.
                  </p>
                  <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                    {shield.detectedHeavyServices.map((svc) => (
                      <label
                        key={svc.unit}
                        className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs hover:border-slate-700"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={shieldSelectedSvcs.includes(svc.unit)}
                            onChange={() => toggleShieldSvc(svc.unit)}
                            className="h-3.5 w-3.5 accent-cyan-500"
                          />
                          <span className="font-mono text-slate-200">{svc.unit}</span>
                        </span>
                        <span className="text-[10px] text-slate-400">
                          {svc.active ? 'active' : 'inactive'} · {svc.enabled ? 'boot:on' : 'boot:off'}
                        </span>
                      </label>
                    ))}
                    {shield.detectedHeavyServices.length === 0 && (
                      <div className="text-xs text-slate-500">Tidak ada service berat terdeteksi.</div>
                    )}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-800 bg-[#0f172a] p-4">
                  <div className="mb-3 text-sm font-bold text-slate-100">Batas Ambang (Thresholds)</div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    {[
                      { key: 'bootDelaySec' as const, label: 'Boot Delay (detik)', min: 10, max: 180 },
                      { key: 'stepDelaySec' as const, label: 'Jeda / Service (detik)', min: 1, max: 30 },
                      { key: 'minFreeMb' as const, label: 'Min Free RAM (MB)', min: 64, max: 1024 },
                      { key: 'maxTempC' as const, label: 'Batas Suhu (°C)', min: 65, max: 100 },
                      { key: 'maxLoadInt' as const, label: 'Batas Load Thrash', min: 2, max: 32 },
                      { key: 'maxUncleanBoots' as const, label: 'Batas Gagal Boot', min: 2, max: 10 },
                    ].map((f) => (
                      <label key={f.key} className="block">
                        <span className="mb-1 block text-[11px] text-slate-400">{f.label}</span>
                        <input
                          type="number"
                          min={f.min}
                          max={f.max}
                          value={shieldForm[f.key]}
                          onChange={(e) =>
                            setShieldForm((prev) => ({
                              ...prev,
                              [f.key]: Number(e.target.value) || f.min,
                            }))
                          }
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0f172a] p-4">
                <div className="mb-2 text-sm font-bold text-slate-100">
                  Log Anti-Crash Shield (<code>/var/log/afs-anticrash.log</code>)
                </div>
                <pre className="max-h-56 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-300">
                  {shield.logTail || '(Belum ada log Anti-Crash Shield)'}
                </pre>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
