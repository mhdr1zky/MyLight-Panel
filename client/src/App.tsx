import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Lock, Plus, Server, ShieldCheck } from 'lucide-react';
import { api, buildWsUrl } from './api';
import { ConfirmModal } from './components/ConfirmModal';
import { MobileBottomNav } from './components/MobileBottomNav';
import { Sidebar } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import type {
  DeviceProfile,
  MetricHistoryPoint,
  NavTab,
  PowerAction,
  ServiceAction,
  SystemMetrics,
} from './types';

// Lazy-load pages and heavy modals so the initial bundle stays super lightweight
const DeviceModal = lazy(() =>
  import('./components/DeviceModal').then((m) => ({ default: m.DeviceModal }))
);
const LogModal = lazy(() =>
  import('./components/LogModal').then((m) => ({ default: m.LogModal }))
);
const BackupsAlertsPage = lazy(() =>
  import('./pages/BackupsAlertsPage').then((m) => ({ default: m.BackupsAlertsPage }))
);
const ComingSoonPage = lazy(() =>
  import('./pages/ComingSoonPage').then((m) => ({ default: m.ComingSoonPage }))
);
const CronPage = lazy(() => import('./pages/CronPage').then((m) => ({ default: m.CronPage })));
const DatabasesPage = lazy(() =>
  import('./pages/DatabasesPage').then((m) => ({ default: m.DatabasesPage }))
);
const DeployPage = lazy(() =>
  import('./pages/DeployPage').then((m) => ({ default: m.DeployPage }))
);
const DockerPage = lazy(() =>
  import('./pages/DockerPage').then((m) => ({ default: m.DockerPage }))
);
const FilesPage = lazy(() => import('./pages/FilesPage').then((m) => ({ default: m.FilesPage })));
const FleetPage = lazy(() => import('./pages/FleetPage').then((m) => ({ default: m.FleetPage })));
const HealthPage = lazy(() =>
  import('./pages/HealthPage').then((m) => ({ default: m.HealthPage }))
);
const HomePage = lazy(() => import('./pages/HomePage').then((m) => ({ default: m.HomePage })));
const NetworkPage = lazy(() =>
  import('./pages/NetworkPage').then((m) => ({ default: m.NetworkPage }))
);
const PluginsPage = lazy(() =>
  import('./pages/PluginsPage').then((m) => ({ default: m.PluginsPage }))
);
const ServicesPage = lazy(() =>
  import('./pages/ServicesPage').then((m) => ({ default: m.ServicesPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const StoragePage = lazy(() =>
  import('./pages/StoragePage').then((m) => ({ default: m.StoragePage }))
);
const TerminalPage = lazy(() =>
  import('./pages/TerminalPage').then((m) => ({ default: m.TerminalPage }))
);
const WebsitesPage = lazy(() =>
  import('./pages/WebsitesPage').then((m) => ({ default: m.WebsitesPage }))
);

function PageLoader() {
  return (
    <div className="flex h-48 items-center justify-center text-xs text-slate-400">
      <div className="flex items-center gap-2.5">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-700 border-t-cyan-400" />
        Memuat tampilan...
      </div>
    </div>
  );
}

interface Toast {
  id: number;
  type: 'success' | 'error';
  message: string;
}

const MAX_HISTORY = 30;
const ACTIVE_DEVICE_KEY = 'mylight_active_device_id';
const ACTIVE_TAB_KEY = 'mylight_active_tab';
const VALID_TABS = new Set<NavTab>([
  'fleet',
  'home',
  'websites',
  'deploy',
  'databases',
  'backups',
  'health',
  'files',
  'docker',
  'plugins',
  'services',
  'network',
  'storage',
  'cron',
  'terminal',
  'settings',
]);

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authenticated, setAuthenticated] = useState(true);
  const [authUser, setAuthUser] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [hasUpdate, setHasUpdate] = useState(false);
  const [loginUser, setLoginUser] = useState('admin');
  const [loginPass, setLoginPass] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [devices, setDevices] = useState<DeviceProfile[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    try {
      const saved = localStorage.getItem(ACTIVE_TAB_KEY) as NavTab | null;
      return saved && VALID_TABS.has(saved) ? saved : 'home';
    } catch {
      return 'home';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(ACTIVE_TAB_KEY, activeTab);
    } catch {
      // ignore storage errors
    }
  }, [activeTab]);
  const [filesInitialPath, setFilesInitialPath] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [history, setHistory] = useState<MetricHistoryPoint[]>([]);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [wsState, setWsState] = useState<'connected' | 'connecting' | 'disconnected' | 'error'>(
    'disconnected'
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<DeviceProfile | null>(null);
  const [deviceModalDefaults, setDeviceModalDefaults] = useState<{
    name?: string;
    host?: string;
    port?: number;
    username?: string;
    group?: string;
    notes?: string;
  } | null>(null);
  const [localInfo, setLocalInfo] = useState<{
    isLinux: boolean;
    hostname: string;
    ips: string[];
    sshPort: number;
    currentUser: string;
    canAutoRegister: boolean;
    hasLocalDevice: boolean;
  } | null>(null);
  const [registeringLocal, setRegisteringLocal] = useState(false);
  const [logTargetUnit, setLogTargetUnit] = useState<string | null>(null);
  const [pendingPluginOpenId, setPendingPluginOpenId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const notify = useCallback((type: 'success' | 'error', message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await api.listDevices();
      setDevices(list);
      setActiveDeviceId((current) => {
        if (current && list.some((d) => d.id === current)) return current;
        const stored = localStorage.getItem(ACTIVE_DEVICE_KEY);
        if (stored && list.some((d) => d.id === stored)) return stored;
        return list[0]?.id || null;
      });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal memuat daftar server');
    } finally {
      setLoadingDevices(false);
    }
  }, [notify]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const st = await api.getAuthStatus();
        if (!active) return;
        setAuthEnabled(st.enabled);
        setAuthenticated(st.authenticated);
        setAuthUser(st.user);
      } catch {
        if (!active) return;
        setAuthEnabled(false);
        setAuthenticated(true);
      } finally {
        if (active) setAuthReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!authReady || !authenticated) return;
    void refreshDevices();
    api
      .getLocalInfo()
      .then((info) => setLocalInfo(info))
      .catch(() => {
        setLocalInfo(null);
      });
    api
      .getUpdateStatus()
      .then((st) => {
        setAppVersion(st.currentVersion);
        setHasUpdate(Boolean(st.cachedCheck?.hasUpdate));
      })
      .catch(() => {
        // ignore
      });
  }, [authReady, authenticated, refreshDevices]);

  const handleRegisterLocal = useCallback(async () => {
    if (!localInfo) return;
    const defaults = {
      name: `${localInfo.hostname} (Local)`,
      host: '127.0.0.1',
      port: localInfo.sshPort || 22,
      username: localInfo.currentUser || 'root',
      group: 'Local',
      notes: 'Server lokal tempat MyLight Panel berjalan',
    };

    if (!localInfo.canAutoRegister) {
      setEditingDevice(null);
      setDeviceModalDefaults(defaults);
      setDeviceModalOpen(true);
      return;
    }

    setRegisteringLocal(true);
    try {
      const created = await api.registerLocalDevice();
      notify('success', `Server lokal ${created.name} berhasil dihubungkan`);
      setActiveDeviceId(created.id);
      await refreshDevices();
      setLocalInfo((prev) => (prev ? { ...prev, hasLocalDevice: true } : prev));
    } catch (err) {
      notify(
        'error',
        err instanceof Error
          ? err.message
          : 'Gagal menghubungkan server lokal secara otomatis'
      );
      setEditingDevice(null);
      setDeviceModalDefaults(defaults);
      setDeviceModalOpen(true);
    } finally {
      setRegisteringLocal(false);
    }
  }, [localInfo, notify, refreshDevices]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await api.login(loginUser.trim(), loginPass);
      setAuthEnabled(res.enabled);
      setAuthenticated(true);
      setAuthUser(res.user);
      setLoginPass('');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login gagal');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setAuthenticated(false);
    setAuthUser(null);
    setDevices([]);
    setActiveDeviceId(null);
    setMetrics(null);
  };

  useEffect(() => {
    if (activeDeviceId) {
      localStorage.setItem(ACTIVE_DEVICE_KEY, activeDeviceId);
    }
  }, [activeDeviceId]);

  const activeDevice = devices.find((d) => d.id === activeDeviceId) || null;

  // Live metrics WebSocket stream with lightweight auto-reconnect
  useEffect(() => {
    setMetrics(null);
    setHistory([]);
    setMetricsError(null);

    if (!authReady || !authenticated || !activeDeviceId) {
      setWsState('disconnected');
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    let hideTimer: number | null = null;
    let attempt = 0;
    const BACKOFF_MS = [2000, 4000, 8000, 15000];
    const HIDE_PAUSE_MS = 10_000;

    const clearRetry = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const clearHideTimer = () => {
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
    };

    const scheduleReconnect = (immediate = false) => {
      if (disposed) return;
      // Hemat sumber daya: jangan reconnect terus-menerus saat tab di background
      if (document.visibilityState === 'hidden') return;
      clearRetry();
      const delay = immediate ? 0 : BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
      if (!immediate) attempt = Math.min(attempt + 1, BACKOFF_MS.length - 1);
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      setWsState('connecting');
      const socket = new WebSocket(buildWsUrl({ type: 'metrics', deviceId: activeDeviceId }));
      ws = socket;

      socket.onmessage = (event) => {
        if (disposed || ws !== socket) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'metrics') {
            const data = msg.data as SystemMetrics;
            attempt = 0;
            setWsState('connected');
            setMetricsError(null);
            setMetrics(data);

            const label = new Date(data.timestamp).toLocaleTimeString('id-ID', {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            });
            const ramPct =
              data.memory.totalBytes > 0
                ? Math.round((data.memory.usedBytes / data.memory.totalBytes) * 1000) / 10
                : 0;
            const netByIface: Record<string, { rxKB: number; txKB: number }> = {};
            for (const iface of data.network.interfaces) {
              netByIface[iface.name] = {
                rxKB: Math.round((iface.rxBytesPerSec / 1024) * 10) / 10,
                txKB: Math.round((iface.txBytesPerSec / 1024) * 10) / 10,
              };
            }

            setHistory((prev) => [
              ...prev.slice(-(MAX_HISTORY - 1)),
              {
                time: label,
                cpu: data.cpu.totalPercent,
                temp: data.thermal[0]?.tempC ?? 0,
                ram: ramPct,
                netByIface,
              },
            ]);
          } else if (msg.type === 'error') {
            setWsState('error');
            setMetricsError(msg.message || 'Gagal membaca metrik STB');
          }
        } catch {
          // ignore malformed frames
        }
      };

      socket.onerror = () => {
        if (disposed || ws !== socket) return;
        setWsState('error');
      };

      socket.onclose = () => {
        if (disposed || ws !== socket) return;
        ws = null;
        setWsState((prev) => (prev === 'error' ? 'error' : 'disconnected'));
        scheduleReconnect(false);
      };
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        clearRetry();
        clearHideTimer();
        // Hemat CPU/RAM STB: tutup WS metrik otomatis jika tab disembunyikan > 10 detik
        hideTimer = window.setTimeout(() => {
          hideTimer = null;
          if (disposed || document.visibilityState !== 'hidden') return;
          if (ws) {
            const s = ws;
            ws = null;
            s.close();
          }
          setWsState('disconnected');
        }, HIDE_PAUSE_MS);
        return;
      }
      clearHideTimer();
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        attempt = 0;
        scheduleReconnect(true);
      }
    };

    const handleOnline = () => {
      attempt = 0;
      if (document.visibilityState !== 'visible') return;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        scheduleReconnect(true);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    if (document.visibilityState === 'visible') {
      connect();
    }

    return () => {
      disposed = true;
      clearRetry();
      clearHideTimer();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
      if (ws) {
        const s = ws;
        ws = null;
        s.close();
      }
    };
  }, [authReady, authenticated, activeDeviceId]);

  const handleSetGovernor = async (gov: string) => {
    if (!activeDeviceId) return;
    setBusyKey(`gov:${gov}`);
    try {
      await api.setGovernor(activeDeviceId, gov);
      notify('success', `CPU governor diubah ke ${gov}`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal mengubah CPU governor');
    } finally {
      setBusyKey(null);
    }
  };

  const executePower = async (action: PowerAction) => {
    if (!activeDeviceId) return;
    setBusyKey(`power:${action}`);
    try {
      await api.powerAction(activeDeviceId, action);
      notify('success', `Perintah ${action} berhasil dikirim`);
      if (action === 'reboot' || action === 'shutdown') {
        void refreshDevices();
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : `Gagal menjalankan ${action}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleQuickPower = (action: PowerAction) => {
    if (action === 'restart_network') {
      setConfirmState({
        title: 'Restart Networking STB?',
        message: 'Koneksi SSH/Tailscale dapat terputus sesaat ketika layanan jaringan di-restart.',
        confirmLabel: 'Restart Network',
        onConfirm: () => executePower(action),
      });
      return;
    }
    if (action === 'reboot') {
      setConfirmState({
        title: `Reboot ${activeDevice?.name || 'STB'}?`,
        message: 'Semua layanan akan berhenti sementara dan perangkat akan menyala ulang.',
        confirmLabel: 'Reboot Sekarang',
        danger: true,
        onConfirm: () => executePower(action),
      });
      return;
    }
    if (action === 'shutdown') {
      setConfirmState({
        title: `Shutdown ${activeDevice?.name || 'STB'}?`,
        message:
          'STB akan dimatikan sepenuhnya. Anda harus menyalakan ulang secara fisik untuk mengaksesnya kembali.',
        confirmLabel: 'Matikan STB',
        danger: true,
        onConfirm: () => executePower(action),
      });
      return;
    }
    void executePower(action);
  };

  const handleServiceAction = async (unit: string, action: ServiceAction) => {
    if (!activeDeviceId) return;
    const run = async () => {
      setBusyKey(`svc:${unit}:${action}`);
      try {
        const res = await api.serviceAction(activeDeviceId, unit, action);
        notify('success', `${unit}: ${action} → ${res.active}`);
        setMetrics((prev) =>
          prev
            ? {
                ...prev,
                pinnedServices: prev.pinnedServices.map((s) =>
                  s.unit === unit ? { ...s, active: res.active } : s
                ),
              }
            : prev
        );
      } catch (err) {
        notify('error', err instanceof Error ? err.message : `Gagal ${action} ${unit}`);
      } finally {
        setBusyKey(null);
      }
    };

    if (action === 'stop') {
      setConfirmState({
        title: `Hentikan ${unit}?`,
        message: 'Layanan akan dihentikan sampai Anda menjalankannya kembali.',
        confirmLabel: 'Stop Service',
        danger: true,
        onConfirm: run,
      });
      return;
    }
    await run();
  };

  const handleConfirmRun = async () => {
    if (!confirmState) return;
    setConfirmLoading(true);
    try {
      await confirmState.onConfirm();
    } finally {
      setConfirmLoading(false);
      setConfirmState(null);
    }
  };

  if (!authReady) {
    return (
      <div className="app-shell flex items-center justify-center bg-[#0b1120] text-sm text-slate-400">
        Memuat MyLight Panel...
      </div>
    );
  }

  if (authEnabled && !authenticated) {
    return (
      <div className="app-min-shell flex items-center justify-center bg-[#0b1120] p-4 pb-safe text-slate-100">
        <form
          onSubmit={handleLoginSubmit}
          className="w-full max-w-sm rounded-3xl border border-slate-800 bg-[#0f172a] p-6 shadow-xl sm:p-7"
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-500/20 to-emerald-500/20 text-cyan-400 ring-1 ring-cyan-500/30">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-center text-lg font-bold text-slate-100">Login MyLight Panel</h1>
          <p className="mt-1 text-center text-xs text-slate-400">
            Masukkan kredensial dashboard untuk mengakses server Anda.
          </p>

          {loginError && (
            <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {loginError}
            </div>
          )}

          <div className="mt-5 space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">Username</label>
              <input
                type="text"
                required
                autoFocus
                value={loginUser}
                onChange={(e) => setLoginUser(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">Password</label>
              <input
                type="password"
                required
                value={loginPass}
                onChange={(e) => setLoginPass(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loginBusy}
            className="mt-5 w-full rounded-xl bg-cyan-600 py-2.5 text-sm font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-60"
          >
            {loginBusy ? 'Memverifikasi...' : 'Masuk'}
          </button>

          <p className="mt-4 text-center text-[11px] text-slate-500">
            Lupa password? Jalankan <code className="rounded bg-slate-800/80 px-1.5 py-0.5 text-slate-300">sudo mylight reset</code> di SSH server.
          </p>
        </form>
      </div>
    );
  }

  return (
    <div className="app-shell flex overflow-hidden bg-[#0b1120] text-slate-100">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        devices={devices}
        activeDeviceId={activeDeviceId}
        onSelectDevice={(id) => {
          setActiveDeviceId(id);
          setActiveTab((prev) => (prev === 'settings' ? 'settings' : prev));
        }}
        onAddDevice={() => {
          setEditingDevice(null);
          setDeviceModalOpen(true);
        }}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        appVersion={appVersion}
        hasUpdate={hasUpdate}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Topbar
          device={activeDevice}
          metrics={metrics}
          wsState={wsState}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onReboot={() => handleQuickPower('reboot')}
          onShutdown={() => handleQuickPower('shutdown')}
          authEnabled={authEnabled}
          authUser={authUser}
          onLogout={() => void handleLogout()}
        />

        <main className="scroll-container flex-1 overflow-y-auto p-3 pb-[calc(4.75rem+env(safe-area-inset-bottom))] sm:p-4 sm:pb-[calc(5rem+env(safe-area-inset-bottom))] lg:p-6">
          <Suspense fallback={<PageLoader />}>
          {loadingDevices ? (
            <div className="flex h-64 items-center justify-center text-sm text-slate-400">
              Memuat konfigurasi MyLight Panel...
            </div>
          ) : !activeDevice && activeTab !== 'settings' && activeTab !== 'fleet' ? (
            <div className="mx-auto mt-10 max-w-xl rounded-3xl border border-slate-800/90 bg-[#0f172a]/90 p-8 text-center shadow-2xl">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-500/20 to-emerald-500/20 text-cyan-400 ring-1 ring-cyan-500/30">
                <Server className="h-7 w-7" />
              </div>
              <h2 className="mt-5 text-xl font-bold text-slate-100">
                Selamat Datang di MyLight Panel
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">
                Panel pengendali server &amp; STB bergaya <strong>aaPanel</strong> via SSH &amp;
                SFTP tanpa memasang agent tambahan.
              </p>
              {localInfo?.isLinux && !localInfo.hasLocalDevice ? (
                <>
                  <div className="mt-5 rounded-2xl border border-slate-800 bg-slate-950/60 px-4 py-3 text-left text-xs text-slate-300">
                    <div className="font-semibold text-cyan-300">
                      Server lokal terdeteksi
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-slate-400">
                      <span>
                        Host: <code className="text-slate-200">{localInfo.hostname}</code>
                      </span>
                      <span>
                        Loopback:{' '}
                        <code className="text-slate-200">
                          127.0.0.1:{localInfo.sshPort}
                        </code>
                      </span>
                      {localInfo.ips[0] && (
                        <span>
                          IP: <code className="text-slate-200">{localInfo.ips[0]}</code>
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                    <button
                      onClick={() => void handleRegisterLocal()}
                      disabled={registeringLocal}
                      className="inline-flex items-center gap-2 rounded-xl bg-cyan-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-cyan-600/20 transition hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <Server className="h-4 w-4" />
                      {registeringLocal
                        ? 'Menghubungkan Server Lokal...'
                        : localInfo.canAutoRegister
                          ? 'Hubungkan Server Lokal Ini'
                          : 'Tambahkan Server Lokal (127.0.0.1)'}
                    </button>
                    <button
                      onClick={() => {
                        setEditingDevice(null);
                        setDeviceModalDefaults(null);
                        setDeviceModalOpen(true);
                      }}
                      className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:bg-slate-700"
                    >
                      <Plus className="h-4 w-4" />
                      Tambah Server STB Lain
                    </button>
                  </div>
                </>
              ) : (
                <button
                  onClick={() => {
                    setEditingDevice(null);
                    setDeviceModalDefaults(null);
                    setDeviceModalOpen(true);
                  }}
                  className="mt-6 inline-flex items-center gap-2 rounded-xl bg-cyan-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-cyan-600/20 transition hover:bg-cyan-500"
                >
                  <Plus className="h-4 w-4" />
                  Tambah Server STB Pertama
                </button>
              )}
              <div className="mt-6 flex items-center justify-center gap-2 text-xs text-slate-500">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                Kredensial dienkripsi lokal dengan AES-256-GCM
              </div>
            </div>
          ) : activeTab === 'fleet' ? (
            <FleetPage
              onOpenDevice={(id) => {
                setActiveDeviceId(id);
                setActiveTab('home');
              }}
              onAddDevice={() => {
                setEditingDevice(null);
                setDeviceModalOpen(true);
              }}
              onNotify={notify}
            />
          ) : activeTab === 'home' ? (
            <HomePage
              deviceId={activeDevice?.id || null}
              metrics={metrics}
              history={history}
              error={metricsError}
              busyKey={busyKey}
              onSetGovernor={handleSetGovernor}
              onQuickPower={handleQuickPower}
              onServiceAction={handleServiceAction}
              onOpenLogs={(unit) => setLogTargetUnit(unit)}
              onNavigate={setActiveTab}
              onOpenPlugin={(pluginId) => {
                setPendingPluginOpenId(pluginId);
                setActiveTab('plugins');
              }}
              onNotify={notify}
            />
          ) : activeTab === 'websites' && activeDevice ? (
            <WebsitesPage
              deviceId={activeDevice.id}
              deviceHost={activeDevice.host}
              onNotify={notify}
              onOpenFolder={(folderPath) => {
                setFilesInitialPath(folderPath);
                setActiveTab('files');
              }}
            />
          ) : activeTab === 'deploy' && activeDevice ? (
            <DeployPage
              deviceId={activeDevice.id}
              onNotify={notify}
              onOpenFilesPath={(folderPath) => {
                setFilesInitialPath(folderPath);
                setActiveTab('files');
              }}
            />
          ) : activeTab === 'databases' && activeDevice ? (
            <DatabasesPage deviceId={activeDevice.id} onNotify={notify} />
          ) : activeTab === 'backups' && activeDevice ? (
            <BackupsAlertsPage deviceId={activeDevice.id} onNotify={notify} />
          ) : activeTab === 'health' && activeDevice ? (
            <HealthPage deviceId={activeDevice.id} onNotify={notify} />
          ) : activeTab === 'network' && activeDevice ? (
            <NetworkPage deviceId={activeDevice.id} onNotify={notify} />
          ) : activeTab === 'storage' && activeDevice ? (
            <StoragePage
              deviceId={activeDevice.id}
              onNotify={notify}
              onOpenFilesPath={(folderPath) => {
                setFilesInitialPath(folderPath);
                setActiveTab('files');
              }}
            />
          ) : activeTab === 'files' && activeDevice ? (
            <FilesPage
              deviceId={activeDevice.id}
              initialPath={filesInitialPath}
              onNotify={notify}
            />
          ) : activeTab === 'docker' && activeDevice ? (
            <DockerPage deviceId={activeDevice.id} onNotify={notify} />
          ) : activeTab === 'plugins' && activeDevice ? (
            <PluginsPage
              deviceId={activeDevice.id}
              deviceHost={activeDevice.host}
              onNotify={notify}
              initialOpenPluginId={pendingPluginOpenId}
              onConsumeInitialOpen={() => setPendingPluginOpenId(null)}
            />
          ) : activeTab === 'cron' && activeDevice ? (
            <CronPage
              device={activeDevice}
              onDeviceUpdated={(updated) => {
                setDevices((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
              }}
              onNotify={notify}
            />
          ) : activeTab === 'services' && activeDevice ? (
            <ServicesPage
              deviceId={activeDevice.id}
              pinnedServices={activeDevice.pinnedServices}
              onPinnedChange={(services) => {
                setDevices((prev) =>
                  prev.map((d) =>
                    d.id === activeDevice.id ? { ...d, pinnedServices: services } : d
                  )
                );
              }}
              onOpenLogs={(unit) => setLogTargetUnit(unit)}
              onNotify={notify}
            />
          ) : activeTab === 'terminal' && activeDevice ? (
            <TerminalPage
              deviceId={activeDevice.id}
              deviceLabel={`${activeDevice.name} (${activeDevice.username}@${activeDevice.host})`}
            />
          ) : activeTab === 'settings' ? (
            <SettingsPage
              devices={devices}
              activeDeviceId={activeDeviceId}
              onSelectDevice={setActiveDeviceId}
              onAddDevice={() => {
                setEditingDevice(null);
                setDeviceModalOpen(true);
              }}
              onEditDevice={(device) => {
                setEditingDevice(device);
                setDeviceModalOpen(true);
              }}
              onDeleteDevice={(device) => {
                setConfirmState({
                  title: `Hapus ${device.name}?`,
                  message:
                    'Profil server dan kredensial terenkripsi akan dihapus dari komputer ini.',
                  confirmLabel: 'Hapus',
                  danger: true,
                  onConfirm: async () => {
                    await api.deleteDevice(device.id);
                    notify('success', `${device.name} dihapus`);
                    await refreshDevices();
                  },
                });
              }}
              onConnect={async (device) => {
                try {
                  await api.connectDevice(device.id);
                  notify('success', `Terhubung ke ${device.name}`);
                  await refreshDevices();
                } catch (err) {
                  notify('error', err instanceof Error ? err.message : 'Gagal terhubung');
                }
              }}
              onDisconnect={async (device) => {
                await api.disconnectDevice(device.id);
                notify('success', `Koneksi ${device.name} diputus`);
                await refreshDevices();
              }}
              onAuthChanged={(enabled, user) => {
                setAuthEnabled(enabled);
                setAuthUser(user);
              }}
              onUpdateStatusChanged={(ver, avail) => {
                setAppVersion(ver);
                setHasUpdate(avail);
              }}
            />
          ) : (
            <ComingSoonPage tab={activeTab} />
          )}
          </Suspense>
        </main>
      </div>

      <MobileBottomNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onOpenMenu={() => setMobileMenuOpen(true)}
        hasDevice={Boolean(activeDevice)}
      />

      {/* Modals (lazy-loaded only when opened) */}
      {deviceModalOpen && (
        <Suspense fallback={null}>
          <DeviceModal
            open={deviceModalOpen}
            editingDevice={editingDevice}
            initialValues={deviceModalDefaults}
            onClose={() => {
              setDeviceModalOpen(false);
              setDeviceModalDefaults(null);
            }}
            onSaved={(saved) => {
              notify('success', `Server ${saved.name} disimpan`);
              setActiveDeviceId(saved.id);
              setDeviceModalDefaults(null);
              void refreshDevices();
            }}
            onBulkSaved={(count) => {
              notify('success', `${count} server STB berhasil diimpor`);
              setActiveTab('fleet');
              void refreshDevices();
            }}
          />
        </Suspense>
      )}

      {logTargetUnit && (
        <Suspense fallback={null}>
          <LogModal
            open={Boolean(logTargetUnit)}
            deviceId={activeDeviceId}
            unit={logTargetUnit}
            onClose={() => setLogTargetUnit(null)}
          />
        </Suspense>
      )}

      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        confirmLabel={confirmState?.confirmLabel}
        danger={confirmState?.danger}
        loading={confirmLoading}
        onConfirm={handleConfirmRun}
        onCancel={() => setConfirmState(null)}
      />

      {/* Toasts */}
      <div className="pointer-events-none fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[60] flex flex-col gap-2 sm:left-auto sm:right-4 sm:max-w-sm lg:bottom-4">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto rounded-xl border px-4 py-2.5 text-xs font-medium shadow-lg ${
              t.type === 'success'
                ? 'border-emerald-500/40 bg-emerald-950/95 text-emerald-200'
                : 'border-rose-500/40 bg-rose-950/95 text-rose-200'
            }`}
          >
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
