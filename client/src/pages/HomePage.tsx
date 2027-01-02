import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bluetooth,
  Brush,
  Clock,
  Container,
  Cpu,
  Database,
  FileText,
  Globe,
  HardDrive,
  Network,
  Play,
  Power,
  PowerOff,
  Puzzle,
  RotateCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Thermometer,
  Usb,
  Wifi,
  X,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import { RingGauge } from '../components/RingGauge';
import { TelegramBootCard } from '../components/TelegramBootCard';

const HomeCharts = lazy(() => import('../components/HomeCharts'));
import type {
  AntiCrashShieldStatus,
  MetricHistoryPoint,
  NavTab,
  PluginItem,
  PowerAction,
  ServiceAction,
  StorageDisksResponse,
  SystemMetrics,
} from '../types';

interface HomePageProps {
  deviceId: string | null;
  metrics: SystemMetrics | null;
  history: MetricHistoryPoint[];
  error: string | null;
  busyKey: string | null;
  onSetGovernor: (gov: string) => void;
  onQuickPower: (action: PowerAction) => void;
  onServiceAction: (unit: string, action: ServiceAction) => void;
  onOpenLogs: (unit: string) => void;
  onNavigate: (tab: NavTab) => void;
  onOpenPlugin: (pluginId: string) => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}

export function HomePage({
  deviceId,
  metrics,
  history,
  error,
  busyKey,
  onSetGovernor,
  onQuickPower,
  onServiceAction,
  onOpenLogs,
  onNavigate,
  onOpenPlugin,
  onNotify,
}: HomePageProps) {
  const [selectedIface, setSelectedIface] = useState<string>('eth0');
  const [showCharts, setShowCharts] = useState(false);
  const [plugins, setPlugins] = useState<PluginItem[]>([]);
  const [pluginsLoading, setPluginsLoading] = useState(false);
  const [pluginBusyId, setPluginBusyId] = useState<string | null>(null);
  const [telegramRefreshKey, setTelegramRefreshKey] = useState(0);
  const [shield, setShield] = useState<AntiCrashShieldStatus | null>(null);
  const [shieldBusy, setShieldBusy] = useState(false);
  const [storageInfo, setStorageInfo] = useState<StorageDisksResponse | null>(null);
  const [dismissedStorageSig, setDismissedStorageSig] = useState<string>('');

  const loadStorageInfo = useCallback(async () => {
    if (!deviceId) {
      setStorageInfo(null);
      return;
    }
    try {
      const res = await api.listStorageDisks(deviceId);
      setStorageInfo(res);
    } catch {
      // silent fallback on home overview
    }
  }, [deviceId]);

  useEffect(() => {
    void loadStorageInfo();
  }, [loadStorageInfo]);

  const externalStorageNotice = useMemo(() => {
    if (!storageInfo || !deviceId) return null;
    const extDisks = storageInfo.devices.filter((d) => !d.protected && d.isExternal);
    if (extDisks.length === 0) return null;

    const unmounted: Array<{ path: string; fstype: string; sizeBytes: number; isSd: boolean }> = [];
    for (const d of extDisks) {
      const isSd = d.name.startsWith('mmcblk');
      if (d.partitions.length === 0) {
        if (!d.mountpoints[0]) {
          unmounted.push({ path: d.path, fstype: d.fstype || 'raw', sizeBytes: d.sizeBytes, isSd });
        }
      } else {
        for (const p of d.partitions) {
          if (!p.protected && !p.mountpoints[0]) {
            unmounted.push({ path: p.path, fstype: p.fstype || 'raw', sizeBytes: p.sizeBytes, isSd });
          }
        }
      }
    }

    const mounted = storageInfo.mountedExternal;
    const sig = [
      deviceId,
      ...unmounted.map((u) => `U:${u.path}:${u.fstype}`),
      ...mounted.map((m) => `M:${m.path}:${m.mountPoint}`),
    ].join('|');

    if (dismissedStorageSig === sig) return null;
    try {
      if (sessionStorage.getItem('mylight_dismissed_storage_sig') === sig) return null;
    } catch {
      // ignore storage errors
    }

    return { sig, unmounted, mounted };
  }, [storageInfo, deviceId, dismissedStorageSig]);

  const dismissStorageNotice = (sig: string) => {
    setDismissedStorageSig(sig);
    try {
      sessionStorage.setItem('mylight_dismissed_storage_sig', sig);
    } catch {
      // ignore storage errors
    }
  };

  const loadShield = useCallback(async () => {
    if (!deviceId) {
      setShield(null);
      return;
    }
    try {
      const res = await api.getAntiCrashStatus(deviceId);
      setShield(res);
    } catch {
      // silent fallback on home overview
    }
  }, [deviceId]);

  useEffect(() => {
    void loadShield();
  }, [loadShield]);

  const handleInstallShieldQuick = async () => {
    if (!deviceId) return;
    setShieldBusy(true);
    try {
      const res = await api.installAntiCrashShield(deviceId, {});
      setShield(res.status);
      onNotify('success', res.message || 'Anti-Crash Shield berhasil dipasang');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memasang Anti-Crash Shield');
    } finally {
      setShieldBusy(false);
    }
  };

  const handleResetShieldSafeMode = async () => {
    if (!deviceId) return;
    setShieldBusy(true);
    try {
      const res = await api.resetAntiCrashSafeMode(deviceId);
      setShield(res.status);
      onNotify('success', res.message || 'Auto Safe Mode direset');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mereset Safe Mode');
    } finally {
      setShieldBusy(false);
    }
  };

  const loadPlugins = useCallback(async (forceRefresh = false) => {
    if (!deviceId) {
      setPlugins([]);
      return;
    }
    setPluginsLoading(true);
    try {
      const res = await api.listPlugins(deviceId, forceRefresh);
      setPlugins(res.plugins);
    } catch {
      // silent fallback on home overview
    } finally {
      setPluginsLoading(false);
    }
  }, [deviceId]);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  const handleTogglePlugin = async (plugin: PluginItem) => {
    if (!deviceId || !plugin.installed) {
      onNavigate('plugins');
      return;
    }
    setPluginBusyId(plugin.id);
    try {
      if (plugin.enabled) {
        await api.disablePlugin(deviceId, plugin.id, false);
        onNotify('success', `${plugin.shortName} dinonaktifkan`);
      } else {
        await api.enablePlugin(deviceId, plugin.id);
        onNotify('success', `${plugin.shortName} diaktifkan`);
      }
      await loadPlugins();
      if (plugin.id === 'telegram-notify') {
        setTelegramRefreshKey((k) => k + 1);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : `Gagal mengubah ${plugin.shortName}`);
    } finally {
      setPluginBusyId(null);
    }
  };

  const interfaces = metrics?.network.interfaces || [];
  const activeIfaceName = useMemo(() => {
    if (interfaces.some((i) => i.name === selectedIface)) return selectedIface;
    return interfaces[0]?.name || 'eth0';
  }, [interfaces, selectedIface]);

  const activeIface = interfaces.find((i) => i.name === activeIfaceName);

  const netChartData = useMemo(
    () =>
      history.map((pt) => ({
        time: pt.time,
        rx: pt.netByIface[activeIfaceName]?.rxKB ?? 0,
        tx: pt.netByIface[activeIfaceName]?.txKB ?? 0,
      })),
    [history, activeIfaceName]
  );

  const telegramPlugin = useMemo(
    () => plugins.find((p) => p.id === 'telegram-notify') || null,
    [plugins]
  );

  if (error && !metrics) {
    return (
      <div className="space-y-5">
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-6 text-rose-200">
          <h2 className="text-base font-semibold">Gagal Terhubung ke STB</h2>
          <p className="mt-1 text-sm text-rose-300/90">{error}</p>
          <p className="mt-3 text-xs text-slate-300">
            Pastikan perangkat online (Tailscale/LAN aktif) dan kredensial SSH di menu{' '}
            <button
              onClick={() => onNavigate('settings')}
              className="font-semibold text-cyan-300 underline"
            >
              Servers &amp; Settings
            </button>{' '}
            sudah benar.
          </p>
        </div>
        {telegramPlugin?.installed && (
          <TelegramBootCard
            onNotify={onNotify}
            refreshKey={telegramRefreshKey}
            onStatusChange={() => void loadPlugins()}
          />
        )}
      </div>
    );
  }

  if (!metrics) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {[1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className="h-40 animate-pulse rounded-2xl border border-slate-800 bg-[#0f172a]/70 sm:h-48"
          />
        ))}
      </div>
    );
  }

  const loadPercent = Math.min(100, (metrics.loadAvg[0] / Math.max(1, metrics.coreCount)) * 100);
  const ramPercent =
    metrics.memory.totalBytes > 0
      ? (metrics.memory.usedBytes / metrics.memory.totalBytes) * 100
      : 0;
  const swapPercent =
    metrics.memory.swapTotalBytes > 0
      ? (metrics.memory.swapUsedBytes / metrics.memory.swapTotalBytes) * 100
      : 0;
  const rootDisk = metrics.disks.find((d) => d.mount === '/') || metrics.disks[0];
  const primaryTemp = metrics.thermal[0]?.tempC;

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          Peringatan koneksi: {error} (menampilkan data terakhir)
        </div>
      )}

      {/* Row 1: aaPanel Ring Gauges */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <RingGauge
          title="Load Status"
          percent={loadPercent}
          centerLabel={metrics.loadAvg[0].toFixed(2)}
          subtitle={`${metrics.loadAvg[0].toFixed(2)} / ${metrics.loadAvg[1].toFixed(2)} / ${metrics.loadAvg[2].toFixed(2)}`}
          detail={`${metrics.coreCount} Core (${metrics.arch})`}
        />
        <RingGauge
          title="CPU Usage"
          percent={metrics.cpu.totalPercent}
          subtitle={
            metrics.cpu.freqMhz ? `${metrics.cpu.freqMhz} MHz` : `${metrics.coreCount} Cores`
          }
          detail={metrics.cpu.governor ? `Governor: ${metrics.cpu.governor}` : undefined}
        />
        <RingGauge
          title="RAM Usage"
          percent={ramPercent}
          subtitle={`${formatBytes(metrics.memory.usedBytes)} / ${formatBytes(metrics.memory.totalBytes)}`}
          detail={
            metrics.memory.swapTotalBytes > 0
              ? `Swap/ZRAM: ${formatBytes(metrics.memory.swapUsedBytes)} / ${formatBytes(metrics.memory.swapTotalBytes)} (${Math.round(swapPercent)}%)`
              : `Cached: ${formatBytes(metrics.memory.cachedBytes)}`
          }
        />
        <RingGauge
          title="Storage (/)"
          percent={rootDisk?.usePercent ?? 0}
          subtitle={
            rootDisk
              ? `${formatBytes(rootDisk.usedBytes)} / ${formatBytes(rootDisk.sizeBytes)}`
              : '-'
          }
          detail={
            rootDisk ? `Tersisa ${formatBytes(rootDisk.availBytes)} (${rootDisk.filesystem})` : ''
          }
          warnAt={70}
          critAt={85}
        />
      </div>

      {/* Anti-Crash Shield Detection & 1-Click Recommendation Banner */}
      {shield?.supported && (shield.safeModeActive || !shield.installed || shield.needsUpgrade) && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${
            shield.safeModeActive
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-100'
              : 'border-amber-500/35 bg-amber-500/10 text-amber-100'
          }`}
        >
          <div className="flex min-w-0 items-start gap-3">
            <ShieldAlert
              className={`mt-0.5 h-5 w-5 shrink-0 ${
                shield.safeModeActive ? 'text-rose-400' : 'text-amber-400'
              }`}
            />
            <div className="min-w-0">
              <div className="text-sm font-bold">{shield.recommendation.title}</div>
              <p className="mt-0.5 text-xs opacity-90">{shield.recommendation.message}</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {shield.safeModeActive ? (
              <button
                type="button"
                disabled={shieldBusy}
                onClick={() => void handleResetShieldSafeMode()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {shieldBusy ? 'Mereset...' : 'Reset Safe Mode'}
              </button>
            ) : (
              <button
                type="button"
                disabled={shieldBusy}
                onClick={() => void handleInstallShieldQuick()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {shieldBusy
                  ? 'Memasang...'
                  : shield.needsUpgrade
                    ? '1-Klik Upgrade Shield'
                    : '1-Klik Pasang Shield'}
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('health')}
              className="rounded-xl border border-slate-700 bg-slate-900/80 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              Kelola
            </button>
          </div>
        </div>
      )}

      {shield?.supported && shield.installed && !shield.needsUpgrade && !shield.safeModeActive && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-4 py-2 text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span className="font-semibold">Anti-Crash Shield Aktif</span>
            <span className="text-emerald-300/80">
              · Guard: {shield.healthGuardActive}
              {shield.healthGuardMemKb !== null ? ` (${shield.healthGuardMemKb} KB)` : ''}
              {' · '}Auto-cut: {shield.cutCount}
              {' · '}Gagal boot: {shield.uncleanBoots}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('health')}
            className="font-semibold text-cyan-300 hover:underline"
          >
            Detail &amp; Pengaturan
          </button>
        </div>
      )}

      {/* Notifikasi Deteksi SD Card / Flashdisk Eksternal */}
      {externalStorageNotice && externalStorageNotice.unmounted.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-cyan-500/35 bg-cyan-500/10 px-4 py-3 text-cyan-100">
          <div className="flex min-w-0 items-start gap-3">
            <Usb className="mt-0.5 h-5 w-5 shrink-0 text-cyan-400" />
            <div className="min-w-0">
              <div className="text-sm font-bold">
                {externalStorageNotice.unmounted.some((u) => u.isSd)
                  ? 'SD Card / Penyimpanan Eksternal Terdeteksi'
                  : 'Flashdisk / Disk USB Terdeteksi'}
              </div>
              <p className="mt-0.5 text-xs text-cyan-100/85">
                {externalStorageNotice.unmounted
                  .slice(0, 2)
                  .map((u) => `${u.path} (${u.fstype}, ${formatBytes(u.sizeBytes)})`)
                  .join(' · ')}
                {' — belum di-mount. Mount ke '}
                <code className="rounded bg-cyan-950/60 px-1 py-0.5">/mnt/*</code>
                {' untuk menyimpan/memindah web root atau backup.'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('storage')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500"
            >
              <HardDrive className="h-3.5 w-3.5" />
              Mount &amp; Kelola
            </button>
            <button
              type="button"
              onClick={() => dismissStorageNotice(externalStorageNotice.sig)}
              title="Tutup notifikasi"
              className="rounded-lg p-1.5 text-cyan-200/70 transition hover:bg-cyan-500/20 hover:text-cyan-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {externalStorageNotice &&
        externalStorageNotice.unmounted.length === 0 &&
        externalStorageNotice.mounted.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/25 bg-cyan-500/5 px-4 py-2 text-xs text-cyan-200">
            <div className="flex min-w-0 items-center gap-2">
              <HardDrive className="h-4 w-4 shrink-0 text-cyan-400" />
              <span className="font-semibold">Penyimpanan Eksternal Aktif:</span>
              <span className="truncate text-cyan-100/85">
                {externalStorageNotice.mounted
                  .slice(0, 2)
                  .map((m) => `${m.mountPoint} (${m.fstype || 'disk'}, sisa ${formatBytes(m.availBytes)})`)
                  .join(' · ')}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigate('storage')}
                className="font-semibold text-cyan-300 hover:underline"
              >
                Pindah Web Root / Kelola
              </button>
              <button
                type="button"
                onClick={() => dismissStorageNotice(externalStorageNotice.sig)}
                title="Tutup notifikasi"
                className="rounded p-0.5 text-cyan-300/70 hover:bg-cyan-500/20 hover:text-cyan-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

      {/* Notifikasi IP Server ke Telegram — hanya tampil di Home jika plugin terpasang */}
      {telegramPlugin?.installed && (
        <TelegramBootCard
          onNotify={onNotify}
          refreshKey={telegramRefreshKey}
          onStatusChange={() => void loadPlugins()}
        />
      )}

      {/* Row 2: aaPanel Counters + Thermal & Quick Controls */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:col-span-6">
          <button
            onClick={() => onNavigate('websites')}
            className="flex flex-col justify-between rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-4 text-left transition hover:border-cyan-500/40"
          >
            <div className="flex items-center justify-between text-cyan-400">
              <Globe className="h-4 w-4" />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Nginx
              </span>
            </div>
            <div className="mt-3 text-2xl font-bold text-slate-100">
              {metrics.counts.websitesEnabled}
            </div>
            <div className="text-xs text-slate-400">Websites</div>
          </button>

          <button
            onClick={() => onNavigate('databases')}
            className="flex flex-col justify-between rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-4 text-left transition hover:border-emerald-500/40"
          >
            <div className="flex items-center justify-between text-emerald-400">
              <Database className="h-4 w-4" />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                MariaDB
              </span>
            </div>
            <div className="mt-3 text-2xl font-bold text-slate-100">{metrics.counts.databases}</div>
            <div className="text-xs text-slate-400">Databases</div>
          </button>

          <button
            onClick={() => onNavigate('docker')}
            className="flex flex-col justify-between rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-4 text-left transition hover:border-sky-500/40"
          >
            <div className="flex items-center justify-between text-sky-400">
              <Container className="h-4 w-4" />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Docker
              </span>
            </div>
            <div className="mt-3 text-2xl font-bold text-slate-100">
              {metrics.counts.dockerRunning}
              <span className="text-sm font-medium text-slate-500">
                /{metrics.counts.dockerTotal}
              </span>
            </div>
            <div className="text-xs text-slate-400">Containers</div>
          </button>

          <button
            onClick={() => onNavigate('services')}
            className="flex flex-col justify-between rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-4 text-left transition hover:border-amber-500/40"
          >
            <div className="flex items-center justify-between text-amber-400">
              <Activity className="h-4 w-4" />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Systemd
              </span>
            </div>
            <div className="mt-3 text-2xl font-bold text-slate-100">
              {metrics.counts.servicesRunning}
            </div>
            <div className="text-xs text-slate-400">Active Services</div>
          </button>
        </div>

        {/* Thermal + CPU Governor + Quick Actions */}
        <div className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-4 xl:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div
                className={`rounded-xl p-2.5 ${
                  primaryTemp !== undefined && primaryTemp >= 75
                    ? 'bg-rose-500/15 text-rose-400'
                    : primaryTemp !== undefined && primaryTemp >= 65
                      ? 'bg-amber-500/15 text-amber-400'
                      : 'bg-emerald-500/15 text-emerald-400'
                }`}
              >
                <Thermometer className="h-5 w-5" />
              </div>
              <div>
                <div className="text-xs text-slate-400">Suhu SoC (thermal_zone0)</div>
                <div className="text-xl font-bold text-slate-100">
                  {primaryTemp !== undefined ? `${primaryTemp.toFixed(1)} °C` : 'N/A'}
                </div>
              </div>
            </div>

            {metrics.cpu.availableGovernors.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 flex items-center gap-1 text-[11px] font-medium text-slate-400">
                  <Cpu className="h-3.5 w-3.5" />
                  Governor:
                </span>
                {metrics.cpu.availableGovernors.map((gov) => {
                  const active = metrics.cpu.governor === gov;
                  const busy = busyKey === `gov:${gov}`;
                  return (
                    <button
                      key={gov}
                      onClick={() => onSetGovernor(gov)}
                      disabled={active || busy}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                        active
                          ? 'bg-cyan-600 text-white shadow-sm'
                          : 'border border-slate-700 bg-slate-800/80 text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200'
                      } disabled:cursor-default`}
                    >
                      {gov}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3">
            <span className="mr-auto text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Quick Actions
            </span>
            <button
              onClick={() => onQuickPower('drop_caches')}
              disabled={busyKey === 'power:drop_caches'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500/40 hover:bg-slate-700 disabled:opacity-50"
            >
              <Brush className="h-3.5 w-3.5 text-cyan-400" />
              Drop RAM Cache
            </button>
            <button
              onClick={() => onQuickPower('sync_ntp')}
              disabled={busyKey === 'power:sync_ntp'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:bg-slate-700 disabled:opacity-50"
            >
              <Clock className="h-3.5 w-3.5 text-emerald-400" />
              Sync NTP
            </button>
            <button
              onClick={() => onQuickPower('restart_network')}
              disabled={busyKey === 'power:restart_network'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-amber-500/40 hover:bg-slate-700 disabled:opacity-50"
            >
              <Wifi className="h-3.5 w-3.5 text-amber-400" />
              Restart Network
            </button>
          </div>
        </div>
      </div>

      {/* Row 2b: aaPanel-style Plugin & Software Quick Grid */}
      <div className="rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Puzzle className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-slate-100">Software &amp; Plugins</h2>
            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-400">
              {plugins.filter((p) => p.enabled).length} aktif / {plugins.length}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void loadPlugins(true)}
              disabled={pluginsLoading}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:bg-slate-800 disabled:opacity-50"
            >
              <RotateCw className={`h-3 w-3 ${pluginsLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              onClick={() => onNavigate('plugins')}
              className="text-xs font-medium text-cyan-400 hover:text-cyan-300"
            >
              Kelola Semua →
            </button>
          </div>
        </div>

        {plugins.length === 0 ? (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-8">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <div
                key={i}
                className="h-20 animate-pulse rounded-xl border border-slate-800 bg-slate-900/60"
              />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-4">
            {plugins.map((plugin) => {
              const Icon =
                plugin.id === 'web-stack'
                  ? Globe
                  : plugin.id === 'docker'
                    ? Container
                    : plugin.id === 'samba-nas'
                      ? HardDrive
                      : plugin.id === 'wifi-nmcli'
                        ? Wifi
                        : plugin.id === 'bluetooth'
                          ? Bluetooth
                          : plugin.id === 'tunnel-helper'
                            ? Network
                            : plugin.id === 'telegram-notify'
                              ? Send
                              : Puzzle;
              const isBusy = pluginBusyId === plugin.id;
              return (
                <div
                  key={plugin.id}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 transition ${
                    plugin.enabled
                      ? 'border-emerald-500/30 bg-emerald-500/5'
                      : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
                  }`}
                >
                  <button
                    onClick={() => onOpenPlugin(plugin.id)}
                    className="flex min-w-0 items-center gap-2.5 text-left"
                    title={`Kelola ${plugin.name}`}
                  >
                    <div
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                        plugin.enabled
                          ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                          : 'border-slate-700 bg-slate-800 text-slate-400'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-slate-100">
                        {plugin.shortName}
                      </div>
                      <div className="flex items-center gap-1 text-[10px]">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            !plugin.installed
                              ? 'bg-slate-600'
                              : plugin.enabled
                                ? 'bg-emerald-400'
                                : 'bg-amber-400'
                          }`}
                        />
                        <span
                          className={
                            !plugin.installed
                              ? 'text-slate-500'
                              : plugin.enabled
                                ? 'text-emerald-300'
                                : 'text-amber-300'
                          }
                        >
                          {!plugin.installed ? 'Belum' : plugin.enabled ? 'ON' : 'OFF'}
                        </span>
                      </div>
                    </div>
                  </button>

                  {plugin.installed ? (
                    <button
                      onClick={() => void handleTogglePlugin(plugin)}
                      disabled={isBusy}
                      title={plugin.enabled ? `Matikan ${plugin.shortName}` : `Aktifkan ${plugin.shortName}`}
                      className={`shrink-0 rounded-lg border p-1.5 transition disabled:opacity-50 ${
                        plugin.enabled
                          ? 'border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                          : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                      }`}
                    >
                      {isBusy ? (
                        <RotateCw className="h-3.5 w-3.5 animate-spin" />
                      ) : plugin.enabled ? (
                        <PowerOff className="h-3.5 w-3.5" />
                      ) : (
                        <Power className="h-3.5 w-3.5" />
                      )}
                    </button>
                  ) : (
                    <button
                      onClick={() => onNavigate('plugins')}
                      className="shrink-0 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] font-medium text-slate-300 hover:bg-slate-700"
                    >
                      Pasang
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Row 3: Live Charts (default OFF to keep Home lightweight) */}
      <div className="rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Grafik Real-time (CPU, Suhu &amp; Trafik Jaringan)
            </h2>
            <p className="text-[11px] text-slate-400">
              {showCharts
                ? 'Grafik aktif menampilkan data real-time dari STB.'
                : 'Nonaktif secara default agar tampilan ringan & hemat daya.'}
            </p>
          </div>
          <button
            onClick={() => setShowCharts((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              showCharts
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20'
            }`}
          >
            {showCharts ? <PowerOff className="h-3.5 w-3.5" /> : <Power className="h-3.5 w-3.5" />}
            {showCharts ? 'Nonaktifkan Grafik' : 'Tampilkan Grafik'}
          </button>
        </div>

        {showCharts && (
          <Suspense
            fallback={
              <div className="mt-4 flex h-48 items-center justify-center rounded-2xl border border-slate-800/80 bg-slate-950/50 text-xs text-slate-400">
                Memuat modul grafik...
              </div>
            }
          >
            <HomeCharts
              history={history}
              cpuCores={metrics.cpu.cores}
              netChartData={netChartData}
              interfaces={interfaces}
              activeIfaceName={activeIfaceName}
              activeIface={activeIface}
              onSelectIface={setSelectedIface}
            />
          </Suspense>
        )}
      </div>

      {/* Row 4: Pinned Services + Storage Table */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-3.5 sm:p-5 xl:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">Pinned Services</h2>
              <p className="text-xs text-slate-400">
                Kontrol cepat layanan penting STB Anda
              </p>
            </div>
            <button
              onClick={() => onNavigate('services')}
              className="text-xs font-medium text-cyan-400 hover:text-cyan-300"
            >
              Kelola Semua →
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {metrics.pinnedServices.map((svc) => {
              const isActive = svc.active === 'active';
              const shortName = svc.unit.replace(/\.service$/, '');
              const rowBusy = busyKey?.startsWith(`svc:${svc.unit}:`);
              return (
                <div
                  key={svc.unit}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5 transition hover:border-slate-700"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          isActive
                            ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                            : svc.active === 'failed'
                              ? 'bg-rose-400'
                              : 'bg-slate-500'
                        }`}
                      />
                      <span className="truncate font-mono text-xs font-semibold text-slate-200">
                        {shortName}
                      </span>
                    </div>
                    <span className="pl-4 text-[10px] uppercase tracking-wider text-slate-500">
                      {svc.active}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {isActive ? (
                      <button
                        title="Stop"
                        disabled={rowBusy}
                        onClick={() => onServiceAction(svc.unit, 'stop')}
                        className="rounded-md p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40"
                      >
                        <Square className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <button
                        title="Start"
                        disabled={rowBusy}
                        onClick={() => onServiceAction(svc.unit, 'start')}
                        className="rounded-md p-1.5 text-slate-400 transition hover:bg-emerald-500/15 hover:text-emerald-300 disabled:opacity-40"
                      >
                        <Play className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      title="Restart"
                      disabled={rowBusy}
                      onClick={() => onServiceAction(svc.unit, 'restart')}
                      className="rounded-md p-1.5 text-slate-400 transition hover:bg-amber-500/15 hover:text-amber-300 disabled:opacity-40"
                    >
                      <RotateCw className={`h-3.5 w-3.5 ${rowBusy ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      title="Lihat Log"
                      onClick={() => onOpenLogs(svc.unit)}
                      className="rounded-md p-1.5 text-slate-400 transition hover:bg-cyan-500/15 hover:text-cyan-300"
                    >
                      <FileText className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-3.5 sm:p-5 xl:col-span-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <HardDrive className="h-4 w-4 text-cyan-400" />
                Storage &amp; ZRAM
              </h2>
              <p className="text-xs text-slate-400">
                Pantau partisi eMMC, boot, ZRAM /var/log &amp; USB
              </p>
            </div>
          </div>

          <div className="space-y-3">
            {metrics.disks.map((d) => {
              const barColor =
                d.usePercent >= 85
                  ? 'bg-rose-500'
                  : d.usePercent >= 70
                    ? 'bg-amber-500'
                    : 'bg-emerald-500';
              return (
                <div
                  key={d.mount}
                  className="rounded-xl border border-slate-800 bg-slate-900/70 p-3"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono font-semibold text-slate-200">{d.mount}</span>
                    <span className="font-medium text-slate-300">
                      {formatBytes(d.usedBytes)} / {formatBytes(d.sizeBytes)} ({d.usePercent}%)
                    </span>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${barColor}`}
                      style={{ width: `${Math.min(100, d.usePercent)}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                    <span className="font-mono">{d.filesystem}</span>
                    <span>Sisa {formatBytes(d.availBytes)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
