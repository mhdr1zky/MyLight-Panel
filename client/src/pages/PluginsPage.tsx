import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bluetooth,
  CheckCircle2,
  Cloud,
  Container,
  Download,
  ExternalLink,
  Globe,
  HardDrive,
  Lock,
  MessageCircle,
  Network,
  Power,
  PowerOff,
  Puzzle,
  RefreshCw,
  Send,
  Settings,
  Trash2,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import { TelegramBootCard } from '../components/TelegramBootCard';

const AaPanelPluginModal = lazy(() =>
  import('../components/AaPanelPluginModal').then((m) => ({ default: m.AaPanelPluginModal }))
);
const CloudflareTunnelModal = lazy(() =>
  import('../components/CloudflareTunnelModal').then((m) => ({ default: m.CloudflareTunnelModal }))
);
const FluffyChatModal = lazy(() =>
  import('../components/FluffyChatModal').then((m) => ({ default: m.FluffyChatModal }))
);
const GdrivePluginModal = lazy(() =>
  import('../components/GdrivePluginModal').then((m) => ({ default: m.GdrivePluginModal }))
);
import type {
  AaPanelLiveProbe,
  BluetoothLiveProbe,
  CasaOsConfig,
  CasaOsLiveProbe,
  CasaOsUserItem,
  CloudflareTunnelLiveProbe,
  DockerConfig,
  DockerLiveProbe,
  FluffyChatLiveProbe,
  GdriveLiveProbe,
  PluginHostPreflight,
  PluginItem,
  SambaLiveProbe,
  SambaShareItem,
  TelegramNotifyLiveProbe,
  TunnelHelperStatus,
  TunnelLiveProbe,
  WebStackLiveProbe,
  WifiLiveProbe,
  WifiNetworkItem,
  WifiProfileItem,
  WifiStatusResponse,
} from '../types';

interface PluginsPageProps {
  deviceId: string;
  deviceHost?: string;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  initialOpenPluginId?: string | null;
  onConsumeInitialOpen?: () => void;
}

type FilterTab = 'all' | 'installed' | 'active';

function statusBadge(status: PluginItem['status']) {
  if (status === 'active') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
        Active
      </span>
    );
  }
  if (status === 'disabled') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
        Disabled
      </span>
    );
  }
  if (status === 'coming_soon') {
    return (
      <span className="inline-flex items-center rounded-full border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] font-semibold text-slate-400">
        Segera Hadir
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-slate-400">
      Belum Terpasang
    </span>
  );
}

function servicePill(label: string, state: string) {
  const active = state === 'active';
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[10px] font-medium ${
        active
          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
          : 'border-slate-700/80 bg-slate-900/80 text-slate-400'
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-emerald-400' : 'bg-slate-600'}`} />
      {label}: {active ? 'ON' : 'OFF'}
    </span>
  );
}

function isWebStackLive(live: PluginItem['live']): live is WebStackLiveProbe {
  return Boolean(live && 'nginxInstalled' in live);
}

function isCasaOsLive(live: PluginItem['live']): live is CasaOsLiveProbe {
  return Boolean(live && 'casaosInstalled' in live);
}

function isDockerLive(live: PluginItem['live']): live is DockerLiveProbe {
  return Boolean(live && 'dockerInstalled' in live);
}

function isTunnelLive(live: PluginItem['live']): live is TunnelLiveProbe {
  return Boolean(live && 'tailscaleInstalled' in live);
}

function isSambaLive(live: PluginItem['live']): live is SambaLiveProbe {
  return Boolean(live && 'sambaInstalled' in live);
}

function isWifiLive(live: PluginItem['live']): live is WifiLiveProbe {
  return Boolean(live && 'nmcliInstalled' in live);
}

function isBluetoothLive(live: PluginItem['live']): live is BluetoothLiveProbe {
  return Boolean(live && 'btHardware' in live);
}

function isAaPanelLive(live: PluginItem['live']): live is AaPanelLiveProbe {
  return Boolean(live && 'aapanelDetected' in live);
}

function isCloudflareTunnelLive(live: PluginItem['live']): live is CloudflareTunnelLiveProbe {
  return Boolean(live && 'apiConnected' in live);
}

function isFluffyChatLive(live: PluginItem['live']): live is FluffyChatLiveProbe {
  return Boolean(live && 'fluffychatInstalled' in live);
}

function isGdriveLive(live: PluginItem['live']): live is GdriveLiveProbe {
  return Boolean(live && 'rcloneInstalled' in live);
}

function isTelegramNotifyLive(live: PluginItem['live']): live is TelegramNotifyLiveProbe {
  return Boolean(live && 'monitorRunning' in live);
}

export function PluginsPage({
  deviceId,
  deviceHost,
  onNotify,
  initialOpenPluginId,
  onConsumeInitialOpen,
}: PluginsPageProps) {
  const effectiveHost =
    deviceHost && deviceHost !== '127.0.0.1' && deviceHost !== 'localhost'
      ? deviceHost
      : typeof window !== 'undefined'
        ? window.location.hostname
        : 'localhost';
  const [plugins, setPlugins] = useState<PluginItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [lastLog, setLastLog] = useState<{ title: string; output: string } | null>(null);

  // Install modal state
  const [installTarget, setInstallTarget] = useState<PluginItem | null>(null);
  const [preflight, setPreflight] = useState<PluginHostPreflight | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [startNow, setStartNow] = useState(true);
  const [usbMount, setUsbMount] = useState('');
  const [casaosPort, setCasaosPort] = useState(81);
  const [installDocker, setInstallDocker] = useState(false);
  const [installCasaos, setInstallCasaos] = useState(false);
  const [configureDockerUsb, setConfigureDockerUsb] = useState(false);

  // Disable modal state
  const [disableTarget, setDisableTarget] = useState<PluginItem | null>(null);
  const [dropCacheOnDisable, setDropCacheOnDisable] = useState(false);

  // Delete modal state
  const [deleteTarget, setDeleteTarget] = useState<PluginItem | null>(null);
  const [purgeApps, setPurgeApps] = useState(false);
  const [confirmText, setConfirmText] = useState('');

  // Config modal state (CasaOS port / automount USB / Docker rememberContainers)
  const [configTarget, setConfigTarget] = useState<PluginItem | null>(null);
  const [cfgPort, setCfgPort] = useState(81);
  const [cfgAutomountUsb, setCfgAutomountUsb] = useState(false);
  const [cfgRemember, setCfgRemember] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);

  // WiFi Manager modal state
  const [wifiOpen, setWifiOpen] = useState(false);
  const [wifiScanning, setWifiScanning] = useState(false);
  const [wifiStatusLoading, setWifiStatusLoading] = useState(false);
  const [wifiStatus, setWifiStatus] = useState<WifiStatusResponse | null>(null);
  const [wifiNetworks, setWifiNetworks] = useState<WifiNetworkItem[]>([]);
  const [wifiError, setWifiError] = useState<string | null>(null);
  const [wifiSelected, setWifiSelected] = useState<WifiNetworkItem | null>(null);
  const [wifiPassword, setWifiPassword] = useState('');
  const [wifiAutoConnectNew, setWifiAutoConnectNew] = useState(true);
  const [wifiBusy, setWifiBusy] = useState(false);

  // Samba / NAS Share modal state
  const [sambaOpen, setSambaOpen] = useState(false);
  const [sambaLoading, setSambaLoading] = useState(false);
  const [sambaShares, setSambaShares] = useState<SambaShareItem[]>([]);
  const [sambaBusy, setSambaBusy] = useState(false);
  // aaPanel Legacy modal state
  const [aapanelOpen, setAapanelOpen] = useState(false);
  // Cloudflare Tunnel modal state
  const [cloudflareOpen, setCloudflareOpen] = useState(false);
  // FluffyChat modal state
  const [fluffychatOpen, setFluffychatOpen] = useState(false);
  // Google Drive Backup modal state
  const [gdriveOpen, setGdriveOpen] = useState(false);
  // Telegram Notify modal state
  const [telegramOpen, setTelegramOpen] = useState(false);
  const [shareName, setShareName] = useState('');
  const [sharePath, setSharePath] = useState('/mnt/');
  const [shareComment, setShareComment] = useState('');
  const [shareReadOnly, setShareReadOnly] = useState(false);
  const [shareGuestOk, setShareGuestOk] = useState(true);
  const [shareOwnerUser, setShareOwnerUser] = useState('');
  const [smbUser, setSmbUser] = useState('');
  const [smbPass, setSmbPass] = useState('');

  // Tunnel & HTTPS Helper modal state
  const [tunnelOpen, setTunnelOpen] = useState(false);
  const [tunnelLoading, setTunnelLoading] = useState(false);
  const [tunnelStatus, setTunnelStatus] = useState<TunnelHelperStatus | null>(null);
  const [tunnelPort, setTunnelPort] = useState(80);
  const [tunnelPath, setTunnelPath] = useState('');
  const [tunnelHttpsPort, setTunnelHttpsPort] = useState(443);
  const [tunnelMode, setTunnelMode] = useState<'funnel' | 'serve'>('funnel');
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [tsLoginUrl, setTsLoginUrl] = useState<string | null>(null);
  const [tsWaitingLogin, setTsWaitingLogin] = useState(false);

  // CasaOS User Manager modal state
  const [casaUsersOpen, setCasaUsersOpen] = useState(false);
  const [casaUsersLoading, setCasaUsersLoading] = useState(false);
  const [casaUsersBusy, setCasaUsersBusy] = useState(false);
  const [casaUsers, setCasaUsers] = useState<CasaOsUserItem[]>([]);
  const [casaEditId, setCasaEditId] = useState<number | null>(null);
  const [casaFormUsername, setCasaFormUsername] = useState('');
  const [casaFormPassword, setCasaFormPassword] = useState('');
  const [casaFormRole, setCasaFormRole] = useState<'admin' | 'user'>('admin');
  const [casaFormNickname, setCasaFormNickname] = useState('');
  const [casaFormEmail, setCasaFormEmail] = useState('');
  const [casaFormDesc, setCasaFormDesc] = useState('');
  const [casaResetConfirm, setCasaResetConfirm] = useState('');

  const loadPlugins = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const res = await api.listPlugins(deviceId, forceRefresh);
      setPlugins(res.plugins);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat daftar plugin');
    } finally {
      setLoading(false);
    }
  }, [deviceId, onNotify]);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  useEffect(() => {
    if (loading || !initialOpenPluginId || plugins.length === 0) return;
    const target = plugins.find((p) => p.id === initialOpenPluginId);
    onConsumeInitialOpen?.();
    if (!target) return;
    if (!target.installed) {
      void openInstallModal(target);
      return;
    }
    if (target.id === 'wifi-nmcli' && isWifiLive(target.live) && target.live.nmcliInstalled) {
      setWifiOpen(true);
      setWifiSelected(null);
      setWifiPassword('');
      setWifiAutoConnectNew(true);
      void api.getWifiStatus(deviceId).then(setWifiStatus).catch((err) => {
        setWifiError(err instanceof Error ? err.message : 'Gagal membaca status WiFi');
      });
      void api.scanWifiNetworks(deviceId).then((r) => setWifiNetworks(r.networks)).catch((err) => {
        setWifiError(err instanceof Error ? err.message : 'Gagal memindai WiFi');
      });
    } else if (target.id === 'samba-nas' && isSambaLive(target.live) && target.live.sambaInstalled) {
      setSambaOpen(true);
      void api.listSambaShares(deviceId).then((r) => setSambaShares(r.shares)).catch((err) => {
        onNotify('error', err instanceof Error ? err.message : 'Gagal membaca daftar share Samba');
      });
    } else if (
      target.id === 'tunnel-helper' &&
      isTunnelLive(target.live) &&
      (target.live.tailscaleInstalled || target.live.cloudflaredInstalled)
    ) {
      setTunnelOpen(true);
      void api.getTunnelStatus(deviceId).then(setTunnelStatus).catch((err) => {
        onNotify('error', err instanceof Error ? err.message : 'Gagal membaca status Tunnel');
      });
    } else if (target.id === 'aapanel-legacy') {
      setAapanelOpen(true);
    } else if (target.id === 'cloudflare-tunnel') {
      setCloudflareOpen(true);
    } else if (target.id === 'fluffychat') {
      setFluffychatOpen(true);
    } else if (target.id === 'gdrive-backup') {
      setGdriveOpen(true);
    } else if (target.id === 'telegram-notify') {
      setTelegramOpen(true);
    } else if (target.id === 'casaos' || target.id === 'docker') {
      setConfigTarget(target);
      if (target.id === 'casaos') {
        const cfg = target.config as CasaOsConfig;
        const live = isCasaOsLive(target.live) ? target.live : null;
        setCfgPort(cfg?.casaosPort || live?.casaosPort || 81);
        setCfgAutomountUsb(Boolean(cfg?.automountUsb));
      } else {
        const cfg = target.config as DockerConfig;
        setCfgRemember(cfg?.rememberContainers !== false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, initialOpenPluginId, plugins]);

  const openInstallModal = async (plugin: PluginItem) => {
    setInstallTarget(plugin);
    setPreflightLoading(true);
    setPreflight(null);
    setStartNow(plugin.id !== 'bluetooth' && plugin.id !== 'telegram-notify');
    try {
      const pf = await api.getPluginPreflight(deviceId, plugin.id);
      setPreflight(pf);
      if (plugin.id === 'casaos') {
        setCasaosPort(pf.casaosPort && pf.casaosPort !== 80 ? pf.casaosPort : 81);
        setInstallCasaos(!pf.casaosInstalled);
      } else if (plugin.id === 'docker') {
        setUsbMount(pf.usbMounts[0]?.mount || '');
        setInstallDocker(!pf.dockerInstalled);
        setConfigureDockerUsb(Boolean(pf.usbMounts[0]?.mount && !pf.dockerDataRoot));
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Pre-flight check gagal');
    } finally {
      setPreflightLoading(false);
    }
  };

  const handleInstall = async () => {
    if (!installTarget) return;
    setBusyId(`${installTarget.id}:install`);
    try {
      const payload =
        installTarget.id === 'casaos'
          ? { startNow, casaosPort, installCasaos }
          : installTarget.id === 'docker'
          ? {
              startNow,
              usbMount: usbMount || undefined,
              installDocker,
              configureDockerUsb: Boolean(configureDockerUsb && usbMount),
            }
          : { startNow };

      const res = await api.installPlugin(deviceId, installTarget.id, payload);
      setLastLog({ title: `Log Install ${installTarget.shortName}`, output: res.output });
      onNotify('success', `Plugin ${installTarget.shortName} berhasil dipasang`);
      setInstallTarget(null);
      await loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memasang plugin');
    } finally {
      setBusyId(null);
    }
  };

  const handleEnable = async (plugin: PluginItem) => {
    setBusyId(`${plugin.id}:enable`);
    try {
      const res = await api.enablePlugin(deviceId, plugin.id);
      if (res.output) {
        setLastLog({ title: `Log Aktifkan ${plugin.shortName}`, output: res.output });
      }
      onNotify('success', `Plugin ${plugin.shortName} diaktifkan`);
      await loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengaktifkan plugin');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDisable = async () => {
    if (!disableTarget) return;
    setBusyId(`${disableTarget.id}:disable`);
    try {
      const res = await api.disablePlugin(deviceId, disableTarget.id, dropCacheOnDisable);
      setDisableTarget(null);
      setDropCacheOnDisable(false);
      if (res.output) {
        setLastLog({ title: `Log Nonaktifkan ${disableTarget.shortName}`, output: res.output });
      }
      onNotify('success', `Plugin ${disableTarget.shortName} dinonaktifkan`);
      await loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menonaktifkan plugin');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    if (deleteTarget.id === 'casaos' && purgeApps && confirmText !== 'HAPUS') {
      onNotify('error', 'Ketik HAPUS untuk konfirmasi penghapusan CasaOS');
      return;
    }
    setBusyId(`${deleteTarget.id}:delete`);
    try {
      const res = await api.deletePlugin(deviceId, deleteTarget.id, {
        purgeApps:
          deleteTarget.id === 'casaos' || deleteTarget.id === 'telegram-notify'
            ? purgeApps
            : false,
        confirmText,
      });
      setDeleteTarget(null);
      setPurgeApps(false);
      setConfirmText('');
      setLastLog({ title: `Log Hapus ${deleteTarget.shortName}`, output: res.output });
      onNotify('success', `Plugin ${deleteTarget.shortName} dihapus`);
      await loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus plugin');
    } finally {
      setBusyId(null);
    }
  };

  const openConfigModal = (plugin: PluginItem) => {
    setConfigTarget(plugin);
    if (plugin.id === 'casaos') {
      const cfg = plugin.config as CasaOsConfig;
      const live = isCasaOsLive(plugin.live) ? plugin.live : null;
      setCfgPort(cfg?.casaosPort || live?.casaosPort || 81);
      setCfgAutomountUsb(Boolean(cfg?.automountUsb));
    } else if (plugin.id === 'docker') {
      const cfg = plugin.config as DockerConfig;
      setCfgRemember(cfg?.rememberContainers !== false);
    }
  };

  const handleSaveConfig = async () => {
    if (!configTarget) return;
    setSavingConfig(true);
    try {
      const payload =
        configTarget.id === 'casaos'
          ? { casaosPort: cfgPort, automountUsb: cfgAutomountUsb }
          : { rememberContainers: cfgRemember };
      const res = await api.updatePluginConfig(deviceId, configTarget.id, payload);
      onNotify('success', `Pengaturan ${configTarget.shortName} disimpan`);
      if (res.output) {
        setLastLog({ title: `Log Simpan ${configTarget.shortName}`, output: res.output });
      }
      setConfigTarget(null);
      await loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan pengaturan');
    } finally {
      setSavingConfig(false);
    }
  };

  const loadWifiStatus = useCallback(async () => {
    setWifiStatusLoading(true);
    try {
      const st = await api.getWifiStatus(deviceId);
      setWifiStatus(st);
    } catch (err) {
      setWifiError(err instanceof Error ? err.message : 'Gagal membaca status perangkat keras WiFi');
    } finally {
      setWifiStatusLoading(false);
    }
  }, [deviceId]);

  const scanWifi = useCallback(async () => {
    setWifiScanning(true);
    setWifiError(null);
    try {
      const res = await api.scanWifiNetworks(deviceId);
      setWifiNetworks(res.networks);
    } catch (err) {
      setWifiError(err instanceof Error ? err.message : 'Gagal memindai jaringan WiFi');
    } finally {
      setWifiScanning(false);
    }
  }, [deviceId]);

  const openWifiModal = () => {
    setWifiOpen(true);
    setWifiSelected(null);
    setWifiPassword('');
    setWifiAutoConnectNew(true);
    void loadWifiStatus();
    void scanWifi();
  };

  const handleOptimizeWifi = async () => {
    setWifiBusy(true);
    try {
      const res = await api.optimizeWifiStb(deviceId);
      onNotify('success', 'Optimasi otomatis WiFi STB selesai');
      setLastLog({ title: 'Log Optimasi WiFi STB', output: res.output });
      await loadWifiStatus();
      await loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengoptimasi WiFi STB');
    } finally {
      setWifiBusy(false);
    }
  };

  const handleToggleWifiRadio = async (enabled: boolean) => {
    setWifiBusy(true);
    try {
      const res = await api.setWifiRadio(deviceId, enabled);
      onNotify('success', `Radio WiFi ${enabled ? 'diaktifkan' : 'dimatikan'}`);
      setLastLog({ title: 'Log WiFi Radio', output: res.output });
      await loadWifiStatus();
      if (enabled) await scanWifi();
      await loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengubah status radio WiFi');
    } finally {
      setWifiBusy(false);
    }
  };

  const handleToggleProfileAutoConnect = async (
    profile: WifiProfileItem,
    autoconnect: boolean,
    routeMetric?: number
  ) => {
    setWifiBusy(true);
    try {
      const res = await api.setWifiAutoConnect(deviceId, {
        uuid: profile.uuid,
        name: profile.name,
        autoconnect,
        routeMetric,
      });
      onNotify(
        'success',
        routeMetric !== undefined
          ? `Metric ${profile.name} diatur ke ${routeMetric} (LAN tetap prioritas)`
          : `Auto-Connect "${profile.name}" diatur ke ${autoconnect ? 'ON' : 'OFF'}`
      );
      setLastLog({ title: `Log Auto-Connect (${profile.name})`, output: res.output });
      await loadWifiStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memperbarui auto-connect WiFi');
    } finally {
      setWifiBusy(false);
    }
  };

  const handleDeleteWifiProfile = async (profile: WifiProfileItem) => {
    setWifiBusy(true);
    try {
      const res = await api.deleteWifiProfile(deviceId, profile.uuid);
      onNotify('success', `Profil WiFi "${profile.name}" dihapus`);
      setLastLog({ title: `Log Hapus Profil WiFi (${profile.name})`, output: res.output });
      await loadWifiStatus();
      await loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus profil WiFi');
    } finally {
      setWifiBusy(false);
    }
  };

  const handleWifiConnect = async () => {
    if (!wifiSelected) return;
    setWifiBusy(true);
    try {
      const res = await api.connectWifiNetwork(deviceId, {
        ssid: wifiSelected.ssid,
        password: wifiPassword || undefined,
        iface: wifiSelected.device || undefined,
        autoconnect: wifiAutoConnectNew,
        routeMetric: wifiStatus?.config?.wifiRouteMetric ?? 600,
      });
      onNotify(
        'success',
        `Terhubung ke WiFi ${wifiSelected.ssid} (Auto-Connect: ${wifiAutoConnectNew ? 'ON' : 'OFF'})`
      );
      setLastLog({ title: `Log WiFi Connect (${wifiSelected.ssid})`, output: res.output });
      setWifiSelected(null);
      setWifiPassword('');
      await loadWifiStatus();
      await scanWifi();
      await loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal terhubung ke WiFi');
    } finally {
      setWifiBusy(false);
    }
  };

  const handleWifiDisconnect = async (iface?: string) => {
    setWifiBusy(true);
    try {
      const res = await api.disconnectWifiNetwork(deviceId, iface);
      onNotify('success', 'Koneksi WiFi diputus');
      setLastLog({ title: 'Log WiFi Disconnect', output: res.output });
      await loadWifiStatus();
      await scanWifi();
      await loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memutuskan WiFi');
    } finally {
      setWifiBusy(false);
    }
  };

  const loadSambaShares = useCallback(async () => {
    setSambaLoading(true);
    try {
      const res = await api.listSambaShares(deviceId);
      setSambaShares(res.shares);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membaca daftar share Samba');
    } finally {
      setSambaLoading(false);
    }
  }, [deviceId, onNotify]);

  const openSambaModal = () => {
    setSambaOpen(true);
    void loadSambaShares();
  };

  const handleSaveShare = async () => {
    if (!shareName.trim() || !sharePath.trim()) {
      onNotify('error', 'Nama share dan path folder wajib diisi');
      return;
    }
    setSambaBusy(true);
    try {
      const res = await api.saveSambaShare(deviceId, {
        name: shareName.trim(),
        path: sharePath.trim(),
        comment: shareComment.trim() || undefined,
        readOnly: shareReadOnly,
        guestOk: shareGuestOk,
        ownerUser: !shareGuestOk && shareOwnerUser.trim() ? shareOwnerUser.trim() : undefined,
      });
      onNotify('success', `Share [${shareName.trim()}] disimpan`);
      setLastLog({ title: `Log Samba Share (${shareName.trim()})`, output: res.output });
      setShareName('');
      setShareComment('');
      await loadSambaShares();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan share Samba');
    } finally {
      setSambaBusy(false);
    }
  };

  const handleDeleteShare = async (name: string) => {
    setSambaBusy(true);
    try {
      const res = await api.deleteSambaShare(deviceId, name);
      onNotify('success', `Share [${name}] dihapus`);
      setLastLog({ title: `Log Hapus Samba Share (${name})`, output: res.output });
      await loadSambaShares();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus share Samba');
    } finally {
      setSambaBusy(false);
    }
  };

  const handleSaveSambaUser = async () => {
    if (!smbUser.trim() || !smbPass) {
      onNotify('error', 'Username dan password Samba wajib diisi');
      return;
    }
    setSambaBusy(true);
    try {
      const res = await api.saveSambaUser(deviceId, {
        username: smbUser.trim(),
        password: smbPass,
      });
      onNotify('success', `User Samba "${smbUser.trim()}" disimpan`);
      setLastLog({ title: `Log Samba User (${smbUser.trim()})`, output: res.output });
      setSmbUser('');
      setSmbPass('');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan user Samba');
    } finally {
      setSambaBusy(false);
    }
  };

  const loadCasaOsUsers = useCallback(async () => {
    setCasaUsersLoading(true);
    try {
      const res = await api.listCasaOsUsers(deviceId);
      setCasaUsers(res.users);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membaca daftar user CasaOS');
    } finally {
      setCasaUsersLoading(false);
    }
  }, [deviceId, onNotify]);

  const resetCasaUserForm = () => {
    setCasaEditId(null);
    setCasaFormUsername('');
    setCasaFormPassword('');
    setCasaFormRole('admin');
    setCasaFormNickname('');
    setCasaFormEmail('');
    setCasaFormDesc('');
  };

  const openCasaUsersModal = () => {
    resetCasaUserForm();
    setCasaResetConfirm('');
    setCasaUsersOpen(true);
    void loadCasaOsUsers();
  };

  const startEditCasaUser = (u: CasaOsUserItem) => {
    setCasaEditId(u.id);
    setCasaFormUsername(u.username);
    setCasaFormPassword('');
    setCasaFormRole(u.role === 'user' ? 'user' : 'admin');
    setCasaFormNickname(u.nickname || '');
    setCasaFormEmail(u.email || '');
    setCasaFormDesc(u.description || '');
  };

  const handleSaveCasaUser = async () => {
    if (!casaFormUsername.trim()) {
      onNotify('error', 'Username CasaOS wajib diisi');
      return;
    }
    if (casaEditId === null && casaFormPassword.length < 5) {
      onNotify('error', 'Password user baru minimal 5 karakter');
      return;
    }
    if (casaEditId !== null && casaFormPassword && casaFormPassword.length < 5) {
      onNotify('error', 'Password baru minimal 5 karakter');
      return;
    }
    setCasaUsersBusy(true);
    try {
      if (casaEditId === null) {
        const res = await api.createCasaOsUser(deviceId, {
          username: casaFormUsername.trim(),
          password: casaFormPassword,
          role: casaFormRole,
          nickname: casaFormNickname.trim() || undefined,
          email: casaFormEmail.trim() || undefined,
          description: casaFormDesc.trim() || undefined,
        });
        onNotify('success', `User CasaOS "${casaFormUsername.trim()}" ditambahkan`);
        setLastLog({ title: 'Log Tambah User CasaOS', output: res.output });
      } else {
        const res = await api.updateCasaOsUser(deviceId, casaEditId, {
          username: casaFormUsername.trim(),
          password: casaFormPassword || undefined,
          role: casaFormRole,
          nickname: casaFormNickname.trim(),
          email: casaFormEmail.trim(),
          description: casaFormDesc.trim(),
        });
        onNotify('success', `User CasaOS "${casaFormUsername.trim()}" diperbarui`);
        setLastLog({ title: 'Log Edit User CasaOS', output: res.output });
      }
      resetCasaUserForm();
      await loadCasaOsUsers();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan user CasaOS');
    } finally {
      setCasaUsersBusy(false);
    }
  };

  const handleDeleteCasaUser = async (u: CasaOsUserItem) => {
    setCasaUsersBusy(true);
    try {
      const res = await api.deleteCasaOsUser(deviceId, u.id);
      onNotify('success', `User CasaOS "${u.username}" dihapus`);
      setLastLog({ title: `Log Hapus User CasaOS (${u.username})`, output: res.output });
      if (casaEditId === u.id) resetCasaUserForm();
      await loadCasaOsUsers();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus user CasaOS');
    } finally {
      setCasaUsersBusy(false);
    }
  };

  const handleResetCasaUsers = async () => {
    if (casaResetConfirm !== 'RESET') {
      onNotify('error', 'Ketik RESET untuk konfirmasi reset akun CasaOS');
      return;
    }
    setCasaUsersBusy(true);
    try {
      const res = await api.resetCasaOsUsers(deviceId, 'RESET');
      onNotify('success', 'Semua user CasaOS direset — buka URL CasaOS untuk buat akun baru');
      setLastLog({ title: 'Log Reset Akun CasaOS', output: res.output });
      setCasaResetConfirm('');
      resetCasaUserForm();
      await loadCasaOsUsers();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mereset akun CasaOS');
    } finally {
      setCasaUsersBusy(false);
    }
  };

  const loadTunnelStatus = useCallback(async () => {
    setTunnelLoading(true);
    try {
      const st = await api.getTunnelStatus(deviceId);
      setTunnelStatus(st);
      if (st.tailscaleAuthUrl) setTsLoginUrl(st.tailscaleAuthUrl);
      if (st.tailscaleBackendState === 'Running') {
        setTsWaitingLogin(false);
        setTsLoginUrl(null);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membaca status Tunnel');
    } finally {
      setTunnelLoading(false);
    }
  }, [deviceId, onNotify]);

  // Auto-poll Tailscale status while waiting for browser login
  useEffect(() => {
    if (!tunnelOpen || !tsWaitingLogin) return;
    const timer = window.setInterval(async () => {
      try {
        const st = await api.getTunnelStatus(deviceId);
        setTunnelStatus(st);
        if (st.tailscaleAuthUrl) setTsLoginUrl(st.tailscaleAuthUrl);
        if (st.tailscaleBackendState === 'Running') {
          window.clearInterval(timer);
          setTsWaitingLogin(false);
          setTsLoginUrl(null);
          onNotify('success', 'Login Tailscale berhasil!');
          void loadPlugins();
        }
      } catch {
        // ignore transient poll errors
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [tunnelOpen, tsWaitingLogin, deviceId, onNotify, loadPlugins]);

  const handleStartTailscaleLogin = async () => {
    setTunnelBusy(true);
    try {
      const res = await api.startTailscaleLogin(deviceId);
      if (res.backendState === 'Running') {
        setTsWaitingLogin(false);
        setTsLoginUrl(null);
        onNotify('success', 'Tailscale sudah terhubung!');
        await loadTunnelStatus();
        return;
      }
      if (res.authUrl) {
        setTsLoginUrl(res.authUrl);
        setTsWaitingLogin(true);
        onNotify('success', 'Link login Tailscale siap! Buka link di browser untuk masuk.');
      } else {
        setTsWaitingLogin(true);
        onNotify('error', 'Link login belum muncul — coba tekan Refresh beberapa detik lagi.');
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memulai login web Tailscale');
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleLogoutTailscale = async () => {
    if (!window.confirm('Logout Tailscale dari server ini?')) return;
    setTunnelBusy(true);
    try {
      await api.logoutTailscale(deviceId);
      setTsLoginUrl(null);
      setTsWaitingLogin(false);
      setTunnelStatus((prev) =>
        prev ? { ...prev, tailscaleBackendState: 'NeedsLogin', tailscaleAuthUrl: null, tailscaleIp: null, tailscaleDnsName: null, routes: [] } : prev
      );
      onNotify('success', 'Tailscale berhasil logout.');
      await loadTunnelStatus();
      void loadPlugins();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal logout Tailscale');
    } finally {
      setTunnelBusy(false);
    }
  };

  const openTunnelModal = () => {
    setTunnelOpen(true);
    void loadTunnelStatus();
  };

  const handleTailscaleAction = async (
    action: 'serve' | 'funnel' | 'off' | 'reset',
    opts?: { port?: number; path?: string; httpsPort?: number; mode?: 'serve' | 'funnel' }
  ) => {
    setTunnelBusy(true);
    try {
      const res = await api.runTailscaleTunnel(deviceId, {
        action,
        port: opts?.port,
        path: opts?.path,
        httpsPort: opts?.httpsPort,
        mode: opts?.mode,
      });
      onNotify(
        'success',
        action === 'off'
          ? `Route ${opts?.path || '/'} dihapus`
          : action === 'reset'
          ? 'Semua route Tailscale direset'
          : `Tailscale ${action} aktif (${opts?.path || '/'} → :${opts?.port})`
      );
      setLastLog({ title: `Log Tailscale ${action}`, output: res.output });
      await loadTunnelStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : `Gagal menjalankan tailscale ${action}`);
    } finally {
      setTunnelBusy(false);
    }
  };

  const filtered = plugins.filter((p) => {
    if (filter === 'installed') return p.installed;
    if (filter === 'active') return p.enabled;
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#0f172a]/90 p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500/20 to-emerald-500/20 text-cyan-300 ring-1 ring-cyan-500/30">
            <Puzzle className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-100">Plugin Manager</h2>
            <p className="text-xs text-slate-400">
              Pasang, aktifkan, nonaktifkan, atau hapus setiap plugin secara terpisah per STB.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-xl border border-slate-800 bg-slate-950/70 p-1 text-xs">
            {(
              [
                ['all', 'Semua'],
                ['installed', 'Terpasang'],
                ['active', 'Aktif'],
              ] as Array<[FilterTab, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setFilter(key)}
                className={`rounded-lg px-3 py-1.5 font-medium transition ${
                  filter === key
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            onClick={() => void loadPlugins(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Plugin Cards Grid */}
      <div className="grid gap-4 md:grid-cols-2">
        {loading &&
          plugins.length === 0 &&
          Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-44 animate-pulse rounded-2xl border border-slate-800 bg-[#0f172a]/70 p-5"
            >
              <div className="flex items-start gap-3">
                <div className="h-9 w-9 rounded-xl bg-slate-800" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-40 rounded bg-slate-800" />
                  <div className="h-3 w-24 rounded bg-slate-800/80" />
                </div>
              </div>
              <div className="mt-4 space-y-2">
                <div className="h-3 w-full rounded bg-slate-800/70" />
                <div className="h-3 w-3/4 rounded bg-slate-800/60" />
              </div>
            </div>
          ))}
        {filtered.map((plugin) => {
          const isComingSoon = Boolean(plugin.comingSoon);
          const webLive = plugin.id === 'web-stack' && isWebStackLive(plugin.live) ? plugin.live : null;
          const casaLive = plugin.id === 'casaos' && isCasaOsLive(plugin.live) ? plugin.live : null;
          const dockerLive = plugin.id === 'docker' && isDockerLive(plugin.live) ? plugin.live : null;
          const tunnelLive = plugin.id === 'tunnel-helper' && isTunnelLive(plugin.live) ? plugin.live : null;
          const sambaLive = plugin.id === 'samba-nas' && isSambaLive(plugin.live) ? plugin.live : null;
          const wifiLive = plugin.id === 'wifi-nmcli' && isWifiLive(plugin.live) ? plugin.live : null;
          const btLive = plugin.id === 'bluetooth' && isBluetoothLive(plugin.live) ? plugin.live : null;
          const aapanelLive =
            plugin.id === 'aapanel-legacy' && isAaPanelLive(plugin.live) ? plugin.live : null;
          const cfLive =
            plugin.id === 'cloudflare-tunnel' && isCloudflareTunnelLive(plugin.live)
              ? plugin.live
              : null;
          const fcLive =
            plugin.id === 'fluffychat' && isFluffyChatLive(plugin.live) ? plugin.live : null;
          const gdriveLive =
            plugin.id === 'gdrive-backup' && isGdriveLive(plugin.live) ? plugin.live : null;
          const tgLive =
            plugin.id === 'telegram-notify' && isTelegramNotifyLive(plugin.live)
              ? plugin.live
              : null;
          const casaCfg = plugin.id === 'casaos' ? (plugin.config as CasaOsConfig) : null;
          const PluginIcon =
            plugin.id === 'web-stack'
              ? Globe
              : plugin.id === 'casaos'
              ? Puzzle
              : plugin.id === 'docker'
              ? Container
              : plugin.id === 'tunnel-helper'
              ? Network
              : plugin.id === 'cloudflare-tunnel'
              ? Cloud
              : plugin.id === 'fluffychat'
              ? MessageCircle
              : plugin.id === 'gdrive-backup'
              ? Cloud
              : plugin.id === 'samba-nas'
              ? HardDrive
              : plugin.id === 'wifi-nmcli'
              ? Wifi
              : plugin.id === 'bluetooth'
              ? Bluetooth
              : plugin.id === 'telegram-notify'
              ? Send
              : Puzzle;

          return (
            <div
              key={plugin.id}
              className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-[#0f172a]/90 p-5 transition hover:border-slate-700"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-700/80 bg-slate-900 text-cyan-300">
                      <PluginIcon className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-bold text-slate-100">{plugin.name}</h3>
                        <span className="text-[10px] text-slate-500">v{plugin.version}</span>
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        {statusBadge(plugin.status)}
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-slate-400">
                          {plugin.category}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <p className="mt-3 text-xs leading-relaxed text-slate-400">{plugin.description}</p>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {plugin.requirements.map((req) => (
                    <span
                      key={req}
                      className="rounded-md border border-slate-800 bg-slate-950/60 px-2 py-0.5 text-[10px] text-slate-400"
                    >
                      {req}
                    </span>
                  ))}
                </div>

                {/* Live status pills for Web Stack */}
                {webLive && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {servicePill('Nginx', webLive.services.nginx)}
                    {servicePill('MariaDB', webLive.services.mariadb)}
                    {servicePill(webLive.phpFpmUnit || 'PHP-FPM', webLive.services.phpFpm)}
                  </div>
                )}

                {/* Live status pills for CasaOS */}
                {casaLive && (
                  <div className="mt-3 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {servicePill('CasaOS', casaLive.services.casaos)}
                      {(casaLive.casaosPort || casaCfg?.casaosPort) && (
                        <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                          Port: :{casaLive.casaosPort || casaCfg?.casaosPort}
                        </span>
                      )}
                      {casaLive.devmonInstalled && (
                        <span
                          className={`rounded-lg border px-2 py-0.5 text-[10px] font-medium ${
                            casaLive.devmonActive
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                              : 'border-slate-700/80 bg-slate-900/80 text-slate-400'
                          }`}
                        >
                          USB Automount: {casaLive.devmonActive ? 'Aktif' : casaCfg?.automountUsb ? 'Siaga' : 'Off'}
                        </span>
                      )}
                    </div>
                    {casaLive.running && (() => {
                      const port = casaLive.casaosPort || casaCfg?.casaosPort || 81;
                      const url = `http://${effectiveHost}:${port}`;
                      return (
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/20"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          <span>Buka CasaOS: {url}</span>
                        </a>
                      );
                    })()}
                    {casaLive.running && !plugins.find((x) => x.id === 'docker')?.enabled && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 p-2.5 text-[11px] text-slate-300">
                        <span>
                          <strong>Mode Ringan (Docker OFF):</strong> Files &amp; Storage CasaOS tetap normal. Pesan <em>Failed to load apps</em> di dashboard CasaOS adalah bawaan CasaOS saat Docker mati.
                        </span>
                        <button
                          onClick={() => {
                            const d = plugins.find((x) => x.id === 'docker');
                            if (d) void handleEnable(d);
                          }}
                          disabled={busyId !== null}
                          className="shrink-0 rounded-lg bg-emerald-600 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
                        >
                          Nyalakan Docker
                        </button>
                      </div>
                    )}
                    {casaLive.warnings.length > 0 && (
                      <div className="space-y-1 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                        {casaLive.warnings.map((w, i) => (
                          <div key={i} className="flex items-start gap-1.5">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                            <span>{w}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Live status pills for Docker */}
                {dockerLive && (
                  <div className="mt-3 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {servicePill('Docker', dockerLive.services.docker)}
                      {dockerLive.dockerDataRoot && (
                        <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                          {dockerLive.dockerDataRoot}
                        </span>
                      )}
                      {dockerLive.runningContainers.length > 0 && (
                        <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                          {dockerLive.runningContainers.length} container aktif
                        </span>
                      )}
                    </div>
                    {dockerLive.warnings.length > 0 && (
                      <div className="space-y-1 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                        {dockerLive.warnings.map((w, i) => (
                          <div key={i} className="flex items-start gap-1.5">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                            <span>{w}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Live status pills for Samba / NAS Share */}
                {sambaLive && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {sambaLive.sambaInstalled ? (
                      <>
                        {servicePill('smbd', sambaLive.services.smbd)}
                        {servicePill('nmbd', sambaLive.services.nmbd)}
                      </>
                    ) : (
                      <span className="text-[10px] text-slate-500">Samba (smbd) belum terpasang</span>
                    )}
                  </div>
                )}

                {/* Live status pills for WiFi Manager (nmcli) */}
                {wifiLive && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {wifiLive.nmcliInstalled ? (
                      <>
                        {servicePill('NetworkManager', wifiLive.services.networkManager)}
                        {wifiLive.wifiRadio && wifiLive.wifiRadio !== 'unknown' && (
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[10px] font-medium ${
                              wifiLive.wifiRadio === 'enabled'
                                ? 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300'
                                : 'border-slate-700/80 bg-slate-900/80 text-slate-400'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                wifiLive.wifiRadio === 'enabled' ? 'bg-cyan-400' : 'bg-slate-600'
                              }`}
                            />
                            Radio: {wifiLive.wifiRadio === 'enabled' ? 'ON' : 'OFF'}
                          </span>
                        )}
                        {wifiLive.wifiSsid && (
                          <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                            SSID: {wifiLive.wifiSsid}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-[10px] text-slate-500">NetworkManager (nmcli) belum terpasang</span>
                    )}
                  </div>
                )}

                {/* Live status pills for Bluetooth Control */}
                {btLive && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {btLive.btHardware ? (
                      <>
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[10px] font-medium ${
                            btLive.running
                              ? 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300'
                              : 'border-slate-700/80 bg-slate-900/80 text-slate-400'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              btLive.running ? 'bg-cyan-400' : 'bg-slate-600'
                            }`}
                          />
                          Radio: {btLive.running ? 'ON' : 'OFF'}
                        </span>
                        {btLive.btDevice && (
                          <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] font-mono text-slate-300">
                            {btLive.btDevice}
                          </span>
                        )}
                        <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] text-slate-400">
                          BlueZ: {btLive.bluezInstalled ? btLive.services.bluetooth : 'belum terpasang'}
                        </span>
                      </>
                    ) : (
                      <span className="text-[10px] text-slate-500">Hardware Bluetooth (hci*) tidak terdeteksi</span>
                    )}
                  </div>
                )}

                {/* Live status pills for Tunnel & HTTPS Helper */}
                {tunnelLive && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {tunnelLive.tailscaleInstalled && servicePill('Tailscale', tunnelLive.services.tailscaled)}
                    {tunnelLive.cloudflaredInstalled && servicePill('Cloudflared', tunnelLive.services.cloudflared)}
                    {tunnelLive.tailscaleIp && (
                      <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                        IP: {tunnelLive.tailscaleIp}
                      </span>
                    )}
                    {!tunnelLive.tailscaleInstalled && !tunnelLive.cloudflaredInstalled && (
                      <span className="text-[10px] text-slate-500">Tailscale / Cloudflared belum terpasang</span>
                    )}
                  </div>
                )}

                {gdriveLive && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-lg border px-2 py-0.5 text-[10px] font-medium ${
                        gdriveLive.rcloneInstalled
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                          : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                      }`}
                    >
                      rclone: {gdriveLive.rcloneInstalled ? 'OK' : 'Belum ada'}
                    </span>
                    <span
                      className={`rounded-lg border px-2 py-0.5 text-[10px] font-medium ${
                        gdriveLive.remoteCount > 0
                          ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                          : 'border-slate-700/80 bg-slate-900/80 text-slate-400'
                      }`}
                    >
                      {gdriveLive.remoteCount} Akun Drive
                    </span>
                    {gdriveLive.backupJobCount > 0 && (
                      <span className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                        {gdriveLive.backupJobCount} Jadwal Backup
                      </span>
                    )}
                  </div>
                )}

                {/* Live status pills for Cloudflare Tunnel Controller */}
                {cfLive && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {cfLive.cloudflaredInstalled ? (
                      servicePill('cloudflared', cfLive.services.cloudflared)
                    ) : (
                      <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-300">
                        cloudflared belum terpasang
                      </span>
                    )}
                    {cfLive.cloudflaredDocker && (
                      <span className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                        Docker: {cfLive.cloudflaredDocker}
                      </span>
                    )}
                    {cfLive.cloudflaredUnit && (
                      <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                        {cfLive.cloudflaredUnit}
                      </span>
                    )}
                    {cfLive.cloudflaredMode === 'process' && !cfLive.cloudflaredUnit && !cfLive.cloudflaredDocker && (
                      <span className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
                        Proses aktif (non-systemd)
                      </span>
                    )}
                    {cfLive.cloudflaredCertExists && (
                      <span className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                        OAuth cert.pem
                      </span>
                    )}
                    {cfLive.apiConnected && (
                      <span className="rounded-lg border border-orange-500/30 bg-orange-500/10 px-2 py-0.5 text-[10px] font-medium text-orange-300">
                        API: {cfLive.accountName || 'Terhubung'}
                      </span>
                    )}
                    {cfLive.selectedTunnelName && (
                      <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] text-slate-300">
                        Tunnel: {cfLive.selectedTunnelName}
                      </span>
                    )}
                  </div>
                )}

                {/* Live status pills for FluffyChat Web */}
                {fcLive && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {fcLive.fluffychatInstalled ? (
                      <>
                        {fcLive.fluffychatMode === 'standalone'
                          ? servicePill('Standalone', fcLive.services.standalone || 'inactive')
                          : servicePill('Nginx', fcLive.services.nginx)}
                        <span className="rounded-lg border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-300">
                          Port: :{fcLive.fluffychatPort}
                        </span>
                        {fcLive.fluffychatHomeserver && (
                          <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] text-slate-300">
                            {fcLive.fluffychatHomeserver}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-[10px] text-slate-500">FluffyChat Web belum diunduh</span>
                    )}
                  </div>
                )}

                {/* Live status pills for aaPanel Legacy */}
                {aapanelLive && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {aapanelLive.webServer === 'apache'
                      ? servicePill('Apache', aapanelLive.services.apache || 'inactive')
                      : servicePill('Nginx', aapanelLive.services.nginx)}
                    <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      {aapanelLive.vhostCount} vhost
                    </span>
                    <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                      {aapanelLive.wwwrootCount} folder wwwroot
                    </span>
                  </div>
                )}

                {/* Live status pills for Telegram IP Notify */}
                {tgLive && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {servicePill('Monitor', tgLive.monitorRunning ? 'active' : 'inactive')}
                    {tgLive.connected ? (
                      <span className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                        {tgLive.botUsername ? `@${tgLive.botUsername}` : 'Terhubung'}
                      </span>
                    ) : (
                      <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                        Belum terhubung
                      </span>
                    )}
                    {!plugin.enabled && (
                      <span className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-2 py-0.5 text-[10px] font-medium text-emerald-300/90">
                        0 beban RAM
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3">
                {isComingSoon ? (
                  <span className="text-[11px] text-slate-500">Menunggu rilis berikutnya</span>
                ) : !plugin.installed ? (
                  <button
                    onClick={() => void openInstallModal(plugin)}
                    disabled={busyId !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-60"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Install
                  </button>
                ) : (
                  <>
                    {plugin.enabled ? (
                      <button
                        onClick={() => {
                          setDisableTarget(plugin);
                          setDropCacheOnDisable(false);
                        }}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-60"
                      >
                        <PowerOff className="h-3.5 w-3.5" />
                        Disable
                      </button>
                    ) : (
                      <button
                        onClick={() => void handleEnable(plugin)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-60"
                      >
                        {busyId === `${plugin.id}:enable` ? (
                          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Power className="h-3.5 w-3.5" />
                        )}
                        Aktifkan
                      </button>
                    )}
                    {plugin.id === 'wifi-nmcli' && wifiLive?.nmcliInstalled && (
                      <button
                        onClick={openWifiModal}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-60"
                      >
                        <Wifi className="h-3.5 w-3.5" />
                        Kelola WiFi
                      </button>
                    )}
                    {plugin.id === 'samba-nas' && sambaLive?.sambaInstalled && (
                      <button
                        onClick={openSambaModal}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-60"
                      >
                        <HardDrive className="h-3.5 w-3.5" />
                        Kelola Samba
                      </button>
                    )}
                    {plugin.id === 'tunnel-helper' &&
                      (tunnelLive?.tailscaleInstalled || tunnelLive?.cloudflaredInstalled) && (
                        <button
                          onClick={openTunnelModal}
                          disabled={busyId !== null}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-60"
                        >
                          <Network className="h-3.5 w-3.5" />
                          Kelola Tailscale
                        </button>
                      )}
                    {plugin.id === 'aapanel-legacy' && (
                      <button
                        onClick={() => setAapanelOpen(true)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-60"
                      >
                        <Globe className="h-3.5 w-3.5" />
                        Kelola aaPanel
                      </button>
                    )}
                    {plugin.id === 'cloudflare-tunnel' && (
                      <button
                        onClick={() => setCloudflareOpen(true)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-orange-500/40 bg-orange-500/10 px-3 py-1.5 text-xs font-semibold text-orange-200 transition hover:bg-orange-500/20 disabled:opacity-60"
                      >
                        <Cloud className="h-3.5 w-3.5" />
                        Kelola Cloudflare
                      </button>
                    )}
                    {plugin.id === 'fluffychat' && (
                      <button
                        onClick={() => setFluffychatOpen(true)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/10 px-3 py-1.5 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/20 disabled:opacity-60"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        Kelola FluffyChat
                      </button>
                    )}
                    {plugin.id === 'gdrive-backup' && (
                      <button
                        onClick={() => setGdriveOpen(true)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/20 disabled:opacity-60"
                      >
                        <Cloud className="h-3.5 w-3.5" />
                        Kelola Google Drive
                      </button>
                    )}
                    {plugin.id === 'telegram-notify' && (
                      <button
                        onClick={() => setTelegramOpen(true)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-60"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Kelola Telegram
                      </button>
                    )}
                    {plugin.id === 'casaos' && casaLive?.casaosInstalled && (
                      <button
                        onClick={openCasaUsersModal}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-60"
                      >
                        <Users className="h-3.5 w-3.5" />
                        Kelola User
                      </button>
                    )}
                    {(plugin.id === 'casaos' || plugin.id === 'docker') && (
                      <button
                        onClick={() => openConfigModal(plugin)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-60"
                      >
                        <Settings className="h-3.5 w-3.5" />
                        Pengaturan
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setDeleteTarget(plugin);
                        setPurgeApps(false);
                        setConfirmText('');
                      }}
                      disabled={busyId !== null}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-60"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Hapus
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Last Log Viewer */}
      {lastLog && (
        <div className="rounded-2xl border border-slate-800 bg-slate-950/90 p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">{lastLog.title}</span>
            <button
              onClick={() => setLastLog(null)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <pre className="max-h-56 overflow-auto rounded-lg bg-slate-900 p-3 font-mono text-[11px] leading-relaxed text-emerald-300 whitespace-pre-wrap">
            {lastLog.output}
          </pre>
        </div>
      )}

      {/* WiFi Manager Modal */}
      {wifiOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="flex max-h-[88vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-700 bg-[#0f172a] p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Wifi className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-bold text-slate-100">WiFi Manager &amp; Auto-Connect (nmcli)</h3>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => {
                    void loadWifiStatus();
                    void scanWifi();
                  }}
                  disabled={wifiScanning || wifiStatusLoading || wifiBusy}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3 w-3 ${wifiScanning || wifiStatusLoading ? 'animate-spin' : ''}`} />
                  Refresh &amp; Scan
                </button>
                <button
                  onClick={() => setWifiOpen(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="mt-3 flex-1 space-y-4 overflow-y-auto pr-1">
              {/* Hardware & LAN Safety Status */}
              {wifiStatus && (
                <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {servicePill('NM', wifiStatus.nmActive)}
                      <span
                        className={`rounded-lg border px-2 py-0.5 text-[10px] font-medium ${
                          wifiStatus.nmEnabled === 'enabled'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                            : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                        }`}
                      >
                        Boot: {wifiStatus.nmEnabled}
                      </span>
                      <span
                        className={`rounded-lg border px-2 py-0.5 text-[10px] font-medium ${
                          wifiStatus.wifiRadio === 'enabled'
                            ? 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300'
                            : 'border-slate-700 bg-slate-900 text-slate-400'
                        }`}
                      >
                        Radio WiFi: {wifiStatus.wifiRadio === 'enabled' ? 'ON' : 'OFF'}
                      </span>
                    </div>
                    <button
                      onClick={() => void handleToggleWifiRadio(wifiStatus.wifiRadio !== 'enabled')}
                      disabled={wifiBusy}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10px] font-semibold transition disabled:opacity-60 ${
                        wifiStatus.wifiRadio === 'enabled'
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                          : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                      }`}
                    >
                      {wifiStatus.wifiRadio === 'enabled' ? (
                        <>
                          <PowerOff className="h-3 w-3" /> Matikan Radio WiFi
                        </>
                      ) : (
                        <>
                          <Power className="h-3 w-3" /> Nyalakan Radio WiFi
                        </>
                      )}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                    <span>
                      LAN:{' '}
                      <strong className="text-slate-200">
                        {wifiStatus.ethernetDevices.length > 0
                          ? wifiStatus.ethernetDevices.map((d) => `${d.device} (${d.state})`).join(', ')
                          : 'tidak terdeteksi di nmcli'}
                      </strong>
                    </span>
                    <span>·</span>
                    <span>
                      WiFi:{' '}
                      <strong className="text-slate-200">
                        {wifiStatus.wifiDevices.length > 0
                          ? wifiStatus.wifiDevices.map((d) => `${d.device} (${d.state})`).join(', ')
                          : 'tidak terdeteksi'}
                      </strong>
                    </span>
                    {wifiStatus.wifiDriver && (
                      <>
                        <span>·</span>
                        <span>
                          Driver: <strong className="font-mono text-slate-200">{wifiStatus.wifiDriver}</strong>
                        </span>
                      </>
                    )}
                    <span>·</span>
                    <span>
                      Powersave:{' '}
                      <strong className={wifiStatus.powersaveDisabled ? 'text-emerald-300' : 'text-amber-300'}>
                        {wifiStatus.powersaveDisabled ? 'OFF (stabil)' : 'default'}
                      </strong>
                    </span>
                    {wifiStatus.netplanRenderer && (
                      <>
                        <span>·</span>
                        <span>
                          Netplan: <strong className="text-slate-200">{wifiStatus.netplanRenderer}</strong>
                        </span>
                      </>
                    )}
                  </div>

                  {(!wifiStatus.powersaveDisabled ||
                    wifiStatus.nmEnabled !== 'enabled' ||
                    wifiStatus.rfkillSoftBlocked ||
                    (wifiStatus.ethernetDevices.length > 0 &&
                      wifiStatus.profiles.some((p) => p.routeMetric === null || p.routeMetric < 200))) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[10px] text-amber-200">
                      <span>
                        STB ini belum sepenuhnya dioptimalkan untuk auto-connect WiFi stabil (powersave/boot/metric/rfkill).
                      </span>
                      <button
                        onClick={() => void handleOptimizeWifi()}
                        disabled={wifiBusy}
                        className="shrink-0 rounded-lg bg-amber-600 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-amber-500 disabled:opacity-60"
                      >
                        Optimasi Otomatis STB
                      </button>
                    </div>
                  )}

                  {wifiStatus.ethernetDevices.length > 0 && (
                    <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 px-2.5 py-1.5 text-[10px] text-cyan-200">
                      Mode Aman LAN aktif: WiFi menggunakan <strong>route metric 600</strong> agar LAN tetap prioritas utama (failover otomatis ke WiFi jika kabel dicabut). Menonaktifkan plugin hanya mematikan radio WiFi, bukan NetworkManager.
                    </div>
                  )}

                  {(wifiStatus.rfkillSoftBlocked || wifiStatus.rfkillHardBlocked) && (
                    <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[10px] text-amber-200">
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-400" />
                      <span>
                        WiFi terdeteksi diblokir rfkill ({wifiStatus.rfkillHardBlocked ? 'hard-blocked' : 'soft-blocked'}). Klik <strong>Nyalakan Radio WiFi</strong> untuk membuka blokir otomatis.
                      </span>
                    </div>
                  )}

                  {wifiStatus.conflicts.length > 0 && (
                    <div className="space-y-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[10px] text-rose-200">
                      {wifiStatus.conflicts.map((c, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-rose-400" />
                          <span>Potensi konflik: {c}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  Jika STB terhubung ke SSH melalui WiFi, mengganti atau memutus jaringan dapat memutuskan sesi SSH sementara.
                </span>
              </div>

              {wifiError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                  {wifiError}
                </div>
              )}

              {/* Saved WiFi Profiles (Auto-Connect on Boot) */}
              {wifiStatus && (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    Profil WiFi Tersimpan (Auto-Connect Saat Hidup)
                  </div>
                  {wifiStatus.profiles.length === 0 ? (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3 text-center text-xs text-slate-500">
                      Belum ada profil WiFi tersimpan di NetworkManager.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {wifiStatus.profiles.map((p) => {
                        const needsSafeMetric =
                          wifiStatus.ethernetDevices.length > 0 &&
                          (p.routeMetric === null || p.routeMetric < 200);
                        return (
                          <div
                            key={p.uuid}
                            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                              p.active
                                ? 'border-emerald-500/40 bg-emerald-500/10'
                                : 'border-slate-800 bg-slate-900/70'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate font-semibold text-slate-100">
                                  {p.ssid || p.name}
                                </span>
                                {p.active && (
                                  <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                                    Aktif
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                                <span>Metric: {p.routeMetric === null || p.routeMetric === -1 ? 'default' : p.routeMetric}</span>
                                <span>Prioritas: {p.priority}</span>
                                {p.device && <span>{p.device}</span>}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {needsSafeMetric && (
                                <button
                                  onClick={() => void handleToggleProfileAutoConnect(p, p.autoconnect, 600)}
                                  disabled={wifiBusy}
                                  title="Set ipv4.route-metric 600 agar LAN tetap jadi prioritas utama"
                                  className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-60"
                                >
                                  Set Metric 600
                                </button>
                              )}
                              <button
                                onClick={() => void handleToggleProfileAutoConnect(p, !p.autoconnect)}
                                disabled={wifiBusy}
                                className={`rounded-lg border px-2.5 py-1 text-[10px] font-semibold transition disabled:opacity-60 ${
                                  p.autoconnect
                                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                                    : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                                }`}
                              >
                                Auto-Connect: {p.autoconnect ? 'ON' : 'OFF'}
                              </button>
                              <button
                                onClick={() => void handleDeleteWifiProfile(p)}
                                disabled={wifiBusy}
                                title="Hapus profil WiFi"
                                className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1 text-rose-300 hover:bg-rose-500/20 disabled:opacity-60"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Nearby WiFi Scan List */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Jaringan WiFi Sekitar
                </div>
                {wifiScanning && wifiNetworks.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400">
                    <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />
                    Memindai WiFi di sekitar STB...
                  </div>
                ) : wifiNetworks.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-500">
                    Tidak ada jaringan WiFi yang terdeteksi. Pastikan radio WiFi ON dan interface tersedia.
                  </div>
                ) : (
                  wifiNetworks.map((net) => {
                    const selected = wifiSelected?.ssid === net.ssid;
                    const secured = net.security && net.security !== 'Open' && net.security !== '--';
                    return (
                      <div
                        key={`${net.ssid}-${net.device}`}
                        className={`flex items-center justify-between rounded-xl border px-3 py-2.5 text-xs transition ${
                          net.active
                            ? 'border-emerald-500/40 bg-emerald-500/10'
                            : selected
                            ? 'border-cyan-500/50 bg-cyan-500/10'
                            : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-semibold text-slate-100">{net.ssid}</span>
                            {net.active && (
                              <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                                Terhubung
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-400">
                            <span>Sinyal: {net.signal}%</span>
                            <span className="inline-flex items-center gap-0.5">
                              {secured && <Lock className="h-2.5 w-2.5" />}
                              {net.security || 'Open'}
                            </span>
                            {net.device && <span>{net.device}</span>}
                          </div>
                        </div>
                        <div className="ml-2 shrink-0">
                          {net.active ? (
                            <button
                              onClick={() => void handleWifiDisconnect(net.device || undefined)}
                              disabled={wifiBusy}
                              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-60"
                            >
                              Putus
                            </button>
                          ) : (
                            <button
                              onClick={() => {
                                setWifiSelected(net);
                                setWifiPassword('');
                                setWifiAutoConnectNew(true);
                              }}
                              disabled={wifiBusy}
                              className="rounded-lg bg-cyan-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
                            >
                              Pilih
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {wifiSelected && (
              <div className="mt-3 space-y-2.5 rounded-xl border border-cyan-500/30 bg-slate-950/80 p-3 text-xs">
                <div className="font-semibold text-cyan-200">
                  Hubungkan ke: {wifiSelected.ssid}
                </div>
                {wifiSelected.security && wifiSelected.security !== 'Open' && wifiSelected.security !== '--' && (
                  <input
                    type="password"
                    value={wifiPassword}
                    onChange={(e) => setWifiPassword(e.target.value)}
                    placeholder="Masukkan password WiFi"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                )}
                <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={wifiAutoConnectNew}
                    onChange={(e) => setWifiAutoConnectNew(e.target.checked)}
                  />
                  Auto-Connect otomatis saat STB hidup (metric 600, LAN tetap prioritas)
                </label>
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => setWifiSelected(null)}
                    className="rounded-lg border border-slate-700 px-3 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                  >
                    Batal
                  </button>
                  <button
                    onClick={() => void handleWifiConnect()}
                    disabled={wifiBusy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
                  >
                    {wifiBusy && <RefreshCw className="h-3 w-3 animate-spin" />}
                    Connect
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Samba / NAS Share Modal */}
      {sambaOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-2xl border border-slate-700 bg-[#0f172a] p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <HardDrive className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-bold text-slate-100">Samba / NAS Share</h3>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => void loadSambaShares()}
                  disabled={sambaLoading || sambaBusy}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3 w-3 ${sambaLoading ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
                <button
                  onClick={() => setSambaOpen(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="mt-3 flex-1 space-y-4 overflow-y-auto pr-1 text-xs">
              {/* Existing shares */}
              <div>
                <div className="mb-2 font-semibold text-slate-300">Daftar Folder Share (`/etc/samba/smb.conf`)</div>
                {sambaLoading && sambaShares.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-6 text-slate-400">
                    <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />
                    Membaca smb.conf...
                  </div>
                ) : sambaShares.length === 0 ? (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-center text-slate-500">
                    Belum ada folder share kustom. Tambahkan di bawah.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {sambaShares.map((s) => (
                      <div
                        key={s.name}
                        className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-100">[{s.name}]</span>
                            <span className="truncate font-mono text-[10px] text-cyan-300">{s.path || '-'}</span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap gap-2 text-[10px] text-slate-400">
                            <span>{s.readOnly ? 'Read-Only' : 'Read/Write'}</span>
                            <span>{s.guestOk ? 'Guest OK' : 'Auth Required'}</span>
                            {s.comment && <span>· {s.comment}</span>}
                          </div>
                        </div>
                        <button
                          onClick={() => void handleDeleteShare(s.name)}
                          disabled={sambaBusy}
                          className="ml-2 shrink-0 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-60"
                        >
                          Hapus
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Quick Access Guide: Windows, Linux, Android */}
              <div className="space-y-2 rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-3 text-[11px]">
                <div className="font-semibold text-cyan-200">
                  Panduan Singkat Akses Share
                </div>
                <div className="grid gap-2 text-slate-300">
                  <div>
                    <span className="font-semibold text-slate-100">Windows (File Explorer):</span>{' '}
                    Tekan <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[10px] text-cyan-300">Win + R</code>, ketik{' '}
                    <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[10px] text-emerald-300">
                      \\&lt;IP_STB&gt;\{sambaShares[0]?.name || 'nama-share'}
                    </code>{' '}
                    lalu Enter. Bisa juga klik kanan <em>This PC → Map network drive</em>.
                  </div>
                  <div>
                    <span className="font-semibold text-slate-100">Linux (File Manager / Nautilus / Thunar):</span>{' '}
                    Masukkan alamat{' '}
                    <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[10px] text-emerald-300">
                      smb://&lt;IP_STB&gt;/{sambaShares[0]?.name || 'nama-share'}
                    </code>{' '}
                    di address bar / <em>Connect to Server</em>.
                  </div>
                  <div>
                    <span className="font-semibold text-slate-100">Android:</span>{' '}
                    Gunakan aplikasi file manager yang mendukung SMB (mis. <em>CX File Explorer</em>, <em>Solid Explorer</em>, atau <em>MixPlorer</em>) → tambah <strong>SMB / Jaringan Lokal</strong> → isi Host <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[10px] text-emerald-300">&lt;IP_STB&gt;</code> (port <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[10px] text-cyan-300">445</code>), lalu pilih <em>Anonymous</em> (jika Guest OK) atau isi username &amp; password Samba.
                  </div>
                </div>
                <div className="text-[10px] text-slate-400">
                  Ganti <code className="font-mono text-slate-300">&lt;IP_STB&gt;</code> dengan IP LAN, WiFi, atau Tailscale STB Anda.
                </div>
              </div>

              {/* Add share form - beginner friendly */}
              <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-100">Buat Folder Share Baru</div>
                    <div className="text-[10px] text-slate-400">
                      Isi 3 langkah sederhana atau klik contoh nyata di samping.
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setShareName('share-usb');
                        setSharePath('/mnt/usb/share');
                        setShareComment('Folder bersama USB untuk HP & PC');
                        setShareReadOnly(false);
                        setShareGuestOk(true);
                      }}
                      className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/20"
                    >
                      Contoh: Flashdisk USB
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShareName('dokumen');
                        setSharePath('/srv/samba/dokumen');
                        setShareComment('Folder dokumen bersama di STB');
                        setShareReadOnly(false);
                        setShareGuestOk(true);
                      }}
                      className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/20"
                    >
                      Contoh: Folder Dokumen
                    </button>
                  </div>
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="block text-[10px] font-medium text-slate-300">
                      1. Nama yang tampil di HP / PC (tanpa spasi)
                    </span>
                    <input
                      type="text"
                      value={shareName}
                      onChange={(e) => setShareName(e.target.value)}
                      placeholder="contoh: share-usb"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[10px] font-medium text-slate-300">
                      2. Lokasi folder di STB (dibuat otomatis jika belum ada)
                    </span>
                    <input
                      type="text"
                      value={sharePath}
                      onChange={(e) => setSharePath(e.target.value)}
                      placeholder="contoh: /mnt/usb/share"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="block text-[10px] font-medium text-slate-300">
                    Catatan singkat (opsional)
                  </span>
                  <input
                    type="text"
                    value={shareComment}
                    onChange={(e) => setShareComment(e.target.value)}
                    placeholder="contoh: Folder foto & file keluarga"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                </label>

                <div className="space-y-2">
                  <div className="text-[10px] font-medium text-slate-300">
                    3. Izin &amp; Keamanan Akses
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={shareReadOnly}
                          onChange={(e) => setShareReadOnly(e.target.checked)}
                        />
                        Hanya lihat (tidak bisa hapus/simpan)
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={shareGuestOk}
                          onChange={(e) => setShareGuestOk(e.target.checked)}
                        />
                        Tanpa password (semua perangkat di WiFi/LAN)
                      </label>
                    </div>
                    <button
                      onClick={() => void handleSaveShare()}
                      disabled={sambaBusy}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
                    >
                      {sambaBusy && <RefreshCw className="h-3 w-3 animate-spin" />}
                      Simpan Share
                    </button>
                  </div>
                </div>

                {!shareGuestOk && (
                  <label className="block space-y-1">
                    <span className="block text-[10px] font-medium text-slate-300">
                      Username Samba pemilik folder (opsional — otomatis diatur <code className="font-mono text-cyan-300">chown</code> &amp; izin tulis)
                    </span>
                    <input
                      type="text"
                      value={shareOwnerUser}
                      onChange={(e) => setShareOwnerUser(e.target.value)}
                      placeholder="contoh: stbuser (buat dulu di Akun Login Samba)"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                    />
                  </label>
                )}

                {shareName.trim() && (
                  <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-2.5 py-2 text-[10px] text-emerald-200">
                    Preview alamat akses:{' '}
                    <code className="font-mono font-semibold text-emerald-300">
                      \\&lt;IP_STB&gt;\{shareName.trim()}
                    </code>{' '}
                    (Windows) ·{' '}
                    <code className="font-mono font-semibold text-emerald-300">
                      smb://&lt;IP_STB&gt;/{shareName.trim()}
                    </code>{' '}
                    (Linux/Android)
                  </div>
                )}
              </div>

              {/* Add/update Samba user */}
              <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <div>
                  <div className="font-semibold text-slate-200">Akun Login Samba (Opsional)</div>
                  <div className="text-[10px] text-slate-400">
                    Lewati bagian ini jika Anda mencentang <strong>Tanpa password</strong> di atas.
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    value={smbUser}
                    onChange={(e) => setSmbUser(e.target.value)}
                    placeholder="Username (mis: stbuser)"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                  <input
                    type="password"
                    value={smbPass}
                    onChange={(e) => setSmbPass(e.target.value)}
                    placeholder="Password Samba (min. 4 karakter)"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    onClick={() => void handleSaveSambaUser()}
                    disabled={sambaBusy}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-60"
                  >
                    Simpan User Samba
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tunnel & HTTPS Helper Modal */}
      {tunnelOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-2xl border border-slate-700 bg-[#0f172a] p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Network className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-bold text-slate-100">Tailscale Tunnel</h3>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => void loadTunnelStatus()}
                  disabled={tunnelLoading || tunnelBusy}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3 w-3 ${tunnelLoading ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
                <button
                  onClick={() => setTunnelOpen(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {tunnelLoading && !tunnelStatus ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
                <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />
                Memeriksa status Tailscale &amp; Cloudflared...
              </div>
            ) : tunnelStatus ? (
              <div className="mt-3 flex-1 space-y-4 overflow-y-auto pr-1 text-xs">
                <div className="flex flex-wrap gap-2">
                  {servicePill('Tailscale', tunnelStatus.tailscaleActive)}
                  {tunnelStatus.tailscaleIp && (
                    <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                      IP: {tunnelStatus.tailscaleIp}
                    </span>
                  )}
                  {servicePill('Cloudflared', tunnelStatus.cloudflaredActive)}
                  {tunnelStatus.cloudflaredVersion && (
                    <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                      {tunnelStatus.cloudflaredVersion}
                    </span>
                  )}
                </div>

                {tunnelStatus.tailscaleInstalled &&
                tunnelStatus.tailscaleBackendState &&
                tunnelStatus.tailscaleBackendState !== 'Running' ? (
                  <div className="space-y-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="font-bold text-amber-200">Login Tailscale Diperlukan</h4>
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                        {tunnelStatus.tailscaleBackendState}
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed text-amber-100/90">
                      Tailscale di server ini belum login. Klik tombol di bawah untuk membuat tautan login web, lalu otorisasi di browser Anda.
                    </p>
                    {tsLoginUrl || tunnelStatus.tailscaleAuthUrl ? (
                      <div className="space-y-2 rounded-xl border border-cyan-500/30 bg-slate-950/80 p-3">
                        <a
                          href={tsLoginUrl || tunnelStatus.tailscaleAuthUrl || '#'}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Buka Halaman Login Tailscale
                        </a>
                        <div className="flex items-center gap-1.5">
                          <input
                            readOnly
                            value={tsLoginUrl || tunnelStatus.tailscaleAuthUrl || ''}
                            className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[10px] text-slate-300"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const u = tsLoginUrl || tunnelStatus.tailscaleAuthUrl || '';
                              void navigator.clipboard.writeText(u);
                              onNotify('success', 'Link login Tailscale disalin');
                            }}
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-800"
                          >
                            Salin
                          </button>
                        </div>
                        {tsWaitingLogin && (
                          <div className="flex items-center gap-1.5 text-[10px] text-cyan-300">
                            <RefreshCw className="h-3 w-3 animate-spin" />
                            Menunggu otorisasi di browser... (otomatis berubah setelah login)
                          </div>
                        )}
                      </div>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleStartTailscaleLogin()}
                        disabled={tunnelBusy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {tsLoginUrl || tunnelStatus.tailscaleAuthUrl
                          ? 'Buat Ulang Link Login'
                          : 'Login Tailscale via Web'}
                      </button>
                    </div>
                  </div>
                ) : tunnelStatus.tailscaleInstalled ? (
                  <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold text-slate-200">Kelola Route Tailscale Serve / Funnel</div>
                      <button
                        type="button"
                        onClick={() => void handleLogoutTailscale()}
                        disabled={tunnelBusy}
                        className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        Logout
                      </button>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-12">
                      <div className="sm:col-span-3">
                        <label className="mb-1 block text-[10px] text-slate-400">Mode</label>
                        <select
                          value={tunnelMode}
                          onChange={(e) => setTunnelMode(e.target.value as 'funnel' | 'serve')}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] text-slate-100 outline-none focus:border-cyan-500"
                        >
                          <option value="funnel">Funnel (Publik)</option>
                          <option value="serve">Serve (Privat)</option>
                        </select>
                      </div>
                      <div className="sm:col-span-4">
                        <label className="mb-1 block text-[10px] text-slate-400">Subpath (mis. /umpeg)</label>
                        <input
                          value={tunnelPath}
                          onChange={(e) => setTunnelPath(e.target.value)}
                          placeholder="/ atau /umpeg"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="mb-1 block text-[10px] text-slate-400">Port Server</label>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          value={tunnelPort}
                          onChange={(e) => setTunnelPort(Number(e.target.value))}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-100 outline-none focus:border-cyan-500"
                          placeholder="8088"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-[10px] text-slate-400">HTTPS</label>
                        <select
                          value={tunnelHttpsPort}
                          onChange={(e) => setTunnelHttpsPort(Number(e.target.value))}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-1.5 py-1.5 text-[11px] text-slate-100 outline-none focus:border-cyan-500"
                        >
                          <option value={443}>:443</option>
                          <option value={8443}>:8443</option>
                          <option value={10000}>:10000</option>
                        </select>
                      </div>
                    </div>

                    {/* Preview URL */}
                    <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 font-mono text-[10px] text-cyan-300">
                      {`https://${tunnelStatus.tailscaleDnsName || '<domain-funnel>'}${tunnelHttpsPort === 443 ? '' : `:${tunnelHttpsPort}`}${
                        !tunnelPath.trim() || tunnelPath.trim() === '/'
                          ? '/'
                          : tunnelPath.trim().startsWith('/')
                          ? tunnelPath.trim()
                          : `/${tunnelPath.trim()}`
                      }  →  http://127.0.0.1:${tunnelPort}`}
                    </div>

                    {/* Quick port chips detected live from server */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span className="text-slate-500">Port aktif:</span>
                      {(tunnelStatus.localPorts && tunnelStatus.localPorts.length > 0
                        ? tunnelStatus.localPorts
                        : [
                            { port: 80, process: 'Web' },
                            { port: 81, process: 'CasaOS' },
                            { port: 8088, process: 'FluffyChat' },
                          ]
                      ).map((lp) => (
                        <button
                          key={lp.port}
                          type="button"
                          onClick={() => setTunnelPort(lp.port)}
                          className={`rounded border px-2 py-0.5 transition ${
                            tunnelPort === lp.port
                              ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200'
                              : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                          }`}
                        >
                          {lp.process} :{lp.port}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        onClick={() =>
                          void handleTailscaleAction(tunnelMode, {
                            port: tunnelPort,
                            path: tunnelPath.trim() || '/',
                            httpsPort: tunnelHttpsPort,
                          })
                        }
                        disabled={tunnelBusy}
                        className={`rounded-lg px-3.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-60 ${
                          tunnelMode === 'funnel'
                            ? 'bg-emerald-600 hover:bg-emerald-500'
                            : 'bg-cyan-600 hover:bg-cyan-500'
                        }`}
                      >
                        Pasang {tunnelMode === 'funnel' ? 'Funnel' : 'Serve'}
                      </button>
                      <button
                        onClick={() => void handleTailscaleAction('reset')}
                        disabled={tunnelBusy}
                        className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-60"
                      >
                        Reset Semua
                      </button>
                    </div>
                  </div>
                ) : null}

                {tunnelStatus.tailscaleInstalled &&
                  (!tunnelStatus.tailscaleBackendState || tunnelStatus.tailscaleBackendState === 'Running') && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold text-slate-300">
                      Route Aktif ({tunnelStatus.routes?.length || 0})
                    </div>
                    {tunnelStatus.routes && tunnelStatus.routes.length > 0 ? (
                      <div className="space-y-1.5">
                        {tunnelStatus.routes.map((r, idx) => (
                          <div
                            key={`${r.httpsPort}-${r.path}-${idx}`}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-[11px]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`rounded-full border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${
                                    r.mode === 'funnel'
                                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                      : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                                  }`}
                                >
                                  {r.mode}
                                </span>
                                {r.url ? (
                                  <a
                                    href={r.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="truncate font-mono text-cyan-300 hover:underline"
                                  >
                                    {r.url}
                                  </a>
                                ) : (
                                  <code className="text-slate-200">{r.path}</code>
                                )}
                              </div>
                              <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                                → {r.target} (:{r.httpsPort})
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setTunnelMode(r.mode);
                                  setTunnelPath(r.path);
                                  setTunnelHttpsPort(r.httpsPort);
                                  const pm = r.target.match(/:(\d+)$/);
                                  if (pm) setTunnelPort(Number(pm[1]));
                                }}
                                className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-200 hover:bg-slate-800"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                disabled={tunnelBusy}
                                onClick={() =>
                                  void handleTailscaleAction('off', {
                                    path: r.path,
                                    httpsPort: r.httpsPort,
                                    mode: r.mode,
                                  })
                                }
                                className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                              >
                                Hapus
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded-xl border border-dashed border-slate-800 p-3 text-center text-[11px] text-slate-500">
                        Belum ada route Serve / Funnel aktif.
                      </div>
                    )}

                    <details className="rounded-lg border border-slate-800 bg-slate-950/60 p-2">
                      <summary className="cursor-pointer text-[10px] font-semibold text-slate-400">
                        Lihat Output Raw Status Tailscale
                      </summary>
                      <div className="mt-2 space-y-2">
                        <pre className="max-h-28 overflow-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-emerald-300 whitespace-pre-wrap">
                          {tunnelStatus.tailscaleServeStatus || '(tidak ada konfigurasi serve)'}
                        </pre>
                        <pre className="max-h-28 overflow-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-cyan-300 whitespace-pre-wrap">
                          {tunnelStatus.tailscaleFunnelStatus || '(tidak ada konfigurasi funnel)'}
                        </pre>
                      </div>
                    </details>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Install Modal */}
      {installTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4">
          <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-700 bg-[#0f172a] p-4 shadow-xl sm:p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-slate-100">
                Install Plugin: {installTarget.name}
              </h3>
              <button
                onClick={() => setInstallTarget(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {preflightLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
                <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />
                Memeriksa status STB...
              </div>
            ) : preflight ? (
              <div className="mt-4 space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-[11px]">
                  <div>OS: <strong className="text-slate-200">{preflight.os}</strong></div>
                  <div>Arch: <strong className="text-slate-200">{preflight.arch}</strong></div>
                  <div>RAM Bebas: <strong className="text-slate-200">{formatBytes(preflight.memAvailBytes)}</strong></div>
                  <div>eMMC Bebas: <strong className="text-slate-200">{formatBytes(preflight.rootDisk.availBytes)}</strong></div>
                  {installTarget.id === 'web-stack' ? (
                    <>
                      <div>Nginx: <strong className={preflight.nginxInstalled ? 'text-emerald-300' : 'text-amber-300'}>{preflight.nginxInstalled ? 'Terpasang' : 'Belum ada'}</strong></div>
                      <div>MariaDB: <strong className={preflight.mariadbInstalled ? 'text-emerald-300' : 'text-amber-300'}>{preflight.mariadbInstalled ? 'Terpasang' : 'Belum ada'}</strong></div>
                    </>
                  ) : installTarget.id === 'cloudflare-tunnel' ? (
                    <>
                      <div>Cloudflared: <strong className={preflight.cloudflaredInstalled ? 'text-emerald-300' : 'text-amber-300'}>{preflight.cloudflaredInstalled ? 'Terpasang' : 'Bisa install 1-klik di modal'}</strong></div>
                      <div>Status Service: <strong className="text-slate-200">{preflight.services.cloudflared}</strong></div>
                    </>
                  ) : installTarget.id === 'fluffychat' ? (
                    <>
                      <div>Nginx: <strong className={preflight.nginxInstalled ? 'text-emerald-300' : 'text-amber-300'}>{preflight.nginxInstalled ? 'Terpasang' : 'Disarankan aktif'}</strong></div>
                      <div>Status: <strong className="text-slate-200">{preflight.services.nginx}</strong></div>
                    </>
                  ) : installTarget.id === 'gdrive-backup' ? (
                    <>
                      <div>Mesin: <strong className="text-sky-300">rclone (install otomatis jika belum ada)</strong></div>
                      <div>Fitur: <strong className="text-slate-200">Login Web + Backup DB &amp; Source</strong></div>
                    </>
                  ) : installTarget.id === 'tunnel-helper' ? (
                    <>
                      <div>Tailscale: <strong className={preflight.tailscaleInstalled ? 'text-emerald-300' : 'text-amber-300'}>{preflight.tailscaleInstalled ? 'Terpasang' : 'Belum ada'}</strong></div>
                      <div>Cloudflared: <strong className={preflight.cloudflaredInstalled ? 'text-emerald-300' : 'text-amber-300'}>{preflight.cloudflaredInstalled ? 'Terpasang' : 'Belum ada'}</strong></div>
                    </>
                  ) : installTarget.id === 'samba-nas' ? (
                    <>
                      <div>Samba (smbd): <strong className={preflight.sambaInstalled ? 'text-emerald-300' : 'text-amber-300'}>{preflight.sambaInstalled ? 'Terpasang' : 'Belum ada'}</strong></div>
                      <div>Status: <strong className="text-slate-200">{preflight.services.smbd}</strong></div>
                    </>
                  ) : installTarget.id === 'wifi-nmcli' ? (
                    <>
                      <div>nmcli: <strong className={preflight.nmcliInstalled ? 'text-emerald-300' : 'text-amber-300'}>{preflight.nmcliInstalled ? 'Terpasang' : 'Belum ada'}</strong></div>
                      <div>Status: <strong className="text-slate-200">{preflight.services.networkManager}</strong></div>
                    </>
                  ) : installTarget.id === 'bluetooth' ? (
                    <>
                      <div>Hardware: <strong className={preflight.btHardware ? 'text-emerald-300' : 'text-amber-300'}>{preflight.btHardware ? (preflight.btDevice || 'Terdeteksi') : 'Tidak ada'}</strong></div>
                      <div>BlueZ: <strong className={preflight.bluezInstalled ? 'text-emerald-300' : 'text-slate-400'}>{preflight.bluezInstalled ? 'Terpasang' : 'Opsional'}</strong></div>
                    </>
                  ) : installTarget.id === 'telegram-notify' ? (
                    <>
                      <div>Status Bot: <strong className={preflight.telegramConnected ? 'text-emerald-300' : 'text-amber-300'}>{preflight.telegramConnected ? (preflight.telegramBotUsername ? `@${preflight.telegramBotUsername}` : 'Terhubung') : 'Belum terhubung'}</strong></div>
                      <div>Monitor: <strong className="text-slate-200">{preflight.telegramMonitorRunning ? 'Aktif' : 'OFF (0 RAM)'}</strong></div>
                    </>
                  ) : installTarget.id === 'docker' ? (
                    <>
                      <div>Docker: <strong className={preflight.dockerInstalled ? 'text-emerald-300' : 'text-amber-300'}>{preflight.dockerInstalled ? 'Terpasang' : 'Belum ada'}</strong></div>
                      <div>Data Root: <strong className="text-slate-200">{preflight.dockerDataRoot || '/var/lib/docker'}</strong></div>
                    </>
                  ) : (
                    <>
                      <div>CasaOS: <strong className={preflight.casaosInstalled ? 'text-emerald-300' : 'text-amber-300'}>{preflight.casaosInstalled ? 'Terpasang' : 'Belum ada'}</strong></div>
                      <div>Port Saat Ini: <strong className="text-slate-200">{preflight.casaosPort ? `:${preflight.casaosPort}` : '-'}</strong></div>
                    </>
                  )}
                </div>

                {installTarget.id === 'casaos' && (
                  <>
                    <label className="block text-slate-300">
                      <span className="mb-1 block font-medium">
                        Port CasaOS (disarankan :81 agar tidak bentrok dengan Nginx :80)
                      </span>
                      <input
                        type="number"
                        min={80}
                        max={65535}
                        value={casaosPort}
                        onChange={(e) => setCasaosPort(Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                      />
                    </label>
                    {!preflight.casaosInstalled && (
                      <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-slate-200">
                        <input
                          type="checkbox"
                          checked={installCasaos}
                          onChange={(e) => setInstallCasaos(e.target.checked)}
                        />
                        Auto-install CasaOS (`get.casaos.io`)
                      </label>
                    )}
                    {preflight.casaosInstalled && (
                      <div className="flex items-center gap-2 text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        CasaOS sudah terpasang — siap didaftarkan sebagai plugin.
                      </div>
                    )}
                  </>
                )}

                {installTarget.id === 'docker' && (
                  <>
                    {preflight.usbMounts.length > 0 && (
                      <label className="block text-slate-300">
                        <span className="mb-1 inline-flex items-center gap-1.5 font-medium">
                          <HardDrive className="h-3.5 w-3.5 text-cyan-400" />
                          Penyimpanan USB Eksternal (`/mnt/*`)
                        </span>
                        <select
                          value={usbMount}
                          onChange={(e) => setUsbMount(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                        >
                          <option value="">Tidak pakai USB (gunakan eMMC)</option>
                          {preflight.usbMounts.map((m) => (
                            <option key={m.mount} value={m.mount}>
                              {m.mount} ({formatBytes(m.availBytes)} bebas)
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                      {!preflight.dockerInstalled && (
                        <label className="flex cursor-pointer items-center gap-2 text-slate-200">
                          <input
                            type="checkbox"
                            checked={installDocker}
                            onChange={(e) => setInstallDocker(e.target.checked)}
                          />
                          Auto-install Docker Engine (`get.docker.com`)
                        </label>
                      )}
                      {usbMount && (
                        <label className="flex cursor-pointer items-center gap-2 text-slate-200">
                          <input
                            type="checkbox"
                            checked={configureDockerUsb}
                            onChange={(e) => setConfigureDockerUsb(e.target.checked)}
                          />
                          Arahkan Docker `data-root` ke <code>{usbMount}/docker</code>
                        </label>
                      )}
                      {preflight.dockerInstalled && !usbMount && (
                        <div className="flex items-center gap-2 text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Docker sudah terpasang — siap didaftarkan sebagai plugin.
                        </div>
                      )}
                    </div>
                  </>
                )}

                <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-slate-200">
                  <input
                    type="checkbox"
                    checked={startNow}
                    onChange={(e) => setStartNow(e.target.checked)}
                  />
                  Langsung aktifkan (start service) setelah dipasang
                </label>
              </div>
            ) : null}

            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setInstallTarget(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                onClick={() => void handleInstall()}
                disabled={preflightLoading || busyId !== null}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
              >
                {busyId === `${installTarget.id}:install` && (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                )}
                Pasang Plugin
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Disable Modal */}
      {disableTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4">
          <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-700 bg-[#0f172a] p-4 shadow-xl sm:p-5">
            <h3 className="text-sm font-bold text-slate-100">
              Nonaktifkan {disableTarget.name}?
            </h3>
            <p className="mt-2 text-xs text-slate-400">
              {disableTarget.id === 'wifi-nmcli'
                ? 'Hanya radio WiFi yang akan dimatikan. Service NetworkManager tetap dibiarkan aktif agar koneksi LAN & SSH tidak terputus.'
                : disableTarget.id === 'bluetooth'
                ? 'Radio Bluetooth akan diblokir (rfkill block) dan service bluetooth dihentikan serta tidak diaktifkan saat boot agar hemat daya & RAM.'
                : disableTarget.id === 'telegram-notify'
                ? 'Monitor & timer notifikasi IP Telegram akan dihentikan penuh sehingga tidak memakan RAM maupun melakukan pengecekan jaringan. Kartu tetap muncul di Home jika terpasang.'
                : 'Service milik plugin ini akan dihentikan tanpa memengaruhi plugin lainnya maupun menghapus konfigurasi.'}
            </p>
            <label className="mt-4 flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={dropCacheOnDisable}
                onChange={(e) => setDropCacheOnDisable(e.target.checked)}
              />
              Bersihkan cache RAM setelah disable
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setDisableTarget(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                onClick={() => void handleConfirmDisable()}
                disabled={busyId !== null}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-60"
              >
                {busyId === `${disableTarget.id}:disable` && (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                )}
                Disable Plugin
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Config Modal (CasaOS / Docker) */}
      {configTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4">
          <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-700 bg-[#0f172a] p-4 shadow-xl sm:p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-slate-100">
                Pengaturan {configTarget.shortName}
              </h3>
              <button
                onClick={() => setConfigTarget(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-4 text-xs">
              {configTarget.id === 'casaos' ? (
                <>
                  <label className="block text-slate-300">
                    <span className="mb-1 block font-medium">Port CasaOS</span>
                    <input
                      type="number"
                      min={80}
                      max={65535}
                      value={cfgPort}
                      onChange={(e) => setCfgPort(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-slate-200">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={cfgAutomountUsb}
                      onChange={(e) => setCfgAutomountUsb(e.target.checked)}
                    />
                    <span>
                      <span className="block font-medium">
                        Aktifkan automount USB (<code className="font-mono text-[11px] text-cyan-300">devmon@devmon.service</code>) saat CasaOS aktif
                      </span>
                      <span className="mt-0.5 block text-[11px] text-slate-400">
                        Nonaktif secara default agar flashdisk tidak memicu hang/drop daya di STB saat CasaOS mati. Akan otomatis ikut dihentikan saat CasaOS dinonaktifkan.
                      </span>
                    </span>
                  </label>
                </>
              ) : (
                <label className="flex cursor-pointer items-center gap-2 text-slate-200">
                  <input
                    type="checkbox"
                    checked={cfgRemember}
                    onChange={(e) => setCfgRemember(e.target.checked)}
                  />
                  Ingat &amp; jalankan ulang container terakhir saat Docker diaktifkan kembali
                </label>
              )}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setConfigTarget(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                onClick={() => void handleSaveConfig()}
                disabled={savingConfig}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
              >
                {savingConfig && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                Simpan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CasaOS User Manager Modal */}
      {casaUsersOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-2xl border border-slate-700 bg-[#0f172a] p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-bold text-slate-100">Kelola User CasaOS</h3>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => void loadCasaOsUsers()}
                  disabled={casaUsersLoading || casaUsersBusy}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3 w-3 ${casaUsersLoading ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
                <button
                  onClick={() => setCasaUsersOpen(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="mt-3 flex-1 space-y-4 overflow-y-auto pr-1 text-xs">
              {/* List of users */}
              <div>
                <div className="mb-2 font-semibold text-slate-300">Daftar Akun CasaOS</div>
                {casaUsersLoading && casaUsers.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-6 text-slate-400">
                    <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />
                    Membaca user.db CasaOS...
                  </div>
                ) : casaUsers.length === 0 ? (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-center text-amber-200">
                    Belum ada akun di CasaOS. Tambahkan di form bawah atau buka URL CasaOS untuk setup awal.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {casaUsers.map((u) => (
                      <div
                        key={u.id}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 ${
                          casaEditId === u.id
                            ? 'border-cyan-500/50 bg-cyan-500/10'
                            : 'border-slate-800 bg-slate-900/70'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-100">{u.username}</span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-cyan-300">
                              {u.role || 'admin'}
                            </span>
                            {u.nickname && (
                              <span className="text-[10px] text-slate-400">({u.nickname})</span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap gap-2 text-[10px] text-slate-400">
                            <span>ID #{u.id}</span>
                            {u.email && <span>· {u.email}</span>}
                            {u.description && <span>· {u.description}</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => startEditCasaUser(u)}
                            disabled={casaUsersBusy}
                            className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-60"
                          >
                            Edit / Ganti PW
                          </button>
                          <button
                            onClick={() => void handleDeleteCasaUser(u)}
                            disabled={casaUsersBusy}
                            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-60"
                          >
                            Hapus
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Add / Edit form */}
              <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <div className="flex items-center justify-between">
                  <div className="font-semibold text-slate-100">
                    {casaEditId === null ? 'Tambah User CasaOS Baru' : `Edit User #${casaEditId}`}
                  </div>
                  {casaEditId !== null && (
                    <button
                      onClick={resetCasaUserForm}
                      className="text-[10px] text-slate-400 hover:text-slate-200"
                    >
                      Batal Edit
                    </button>
                  )}
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    value={casaFormUsername}
                    onChange={(e) => setCasaFormUsername(e.target.value)}
                    placeholder="Username (min. 2 karakter)"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                  <input
                    type="password"
                    value={casaFormPassword}
                    onChange={(e) => setCasaFormPassword(e.target.value)}
                    placeholder={
                      casaEditId === null
                        ? 'Password (min. 5 karakter)'
                        : 'Password baru (kosongkan jika tidak ganti)'
                    }
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                  <select
                    value={casaFormRole}
                    onChange={(e) => setCasaFormRole(e.target.value === 'user' ? 'user' : 'admin')}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  >
                    <option value="admin">Role: admin</option>
                    <option value="user">Role: user</option>
                  </select>
                  <input
                    type="text"
                    value={casaFormNickname}
                    onChange={(e) => setCasaFormNickname(e.target.value)}
                    placeholder="Nickname (opsional)"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                  <input
                    type="email"
                    value={casaFormEmail}
                    onChange={(e) => setCasaFormEmail(e.target.value)}
                    placeholder="Email (opsional)"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                  <input
                    type="text"
                    value={casaFormDesc}
                    onChange={(e) => setCasaFormDesc(e.target.value)}
                    placeholder="Keterangan (opsional)"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    onClick={() => void handleSaveCasaUser()}
                    disabled={casaUsersBusy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
                  >
                    {casaUsersBusy && <RefreshCw className="h-3 w-3 animate-spin" />}
                    {casaEditId === null ? 'Tambah User' : 'Simpan Perubahan'}
                  </button>
                </div>
              </div>

              {/* Reset accounts */}
              <div className="space-y-2 rounded-xl border border-rose-500/30 bg-rose-500/5 p-3">
                <div className="font-semibold text-rose-200">
                  Reset Semua Akun CasaOS (Lupa Password)
                </div>
                <p className="text-[11px] text-slate-400">
                  Menghapus semua akun di <code className="font-mono text-slate-300">user.db</code> (backup disimpan di <code className="font-mono text-slate-300">user.db.stbpanel.bak</code>) sehingga CasaOS kembali ke layar buat akun admin baru.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={casaResetConfirm}
                    onChange={(e) => setCasaResetConfirm(e.target.value)}
                    placeholder="Ketik RESET"
                    className="w-36 rounded-lg border border-rose-500/40 bg-slate-900 px-2.5 py-1 text-xs text-slate-100 outline-none focus:border-rose-400"
                  />
                  <button
                    onClick={() => void handleResetCasaUsers()}
                    disabled={casaUsersBusy || casaResetConfirm !== 'RESET'}
                    className="rounded-lg bg-rose-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                  >
                    Reset Akun CasaOS
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* aaPanel Legacy Manager Modal */}
      {aapanelOpen && (
        <Suspense fallback={null}>
          <AaPanelPluginModal
            deviceId={deviceId}
            onClose={() => setAapanelOpen(false)}
            onNotify={onNotify}
            onChanged={() => void loadPlugins()}
          />
        </Suspense>
      )}

      {/* Cloudflare Tunnel Controller Modal */}
      {cloudflareOpen && (
        <Suspense fallback={null}>
          <CloudflareTunnelModal
            deviceId={deviceId}
            onClose={() => setCloudflareOpen(false)}
            onNotify={onNotify}
            onChanged={() => void loadPlugins()}
          />
        </Suspense>
      )}

      {/* FluffyChat Web Controller Modal */}
      {fluffychatOpen && (
        <Suspense fallback={null}>
          <FluffyChatModal
            deviceId={deviceId}
            deviceHost={effectiveHost}
            onClose={() => setFluffychatOpen(false)}
            onNotify={onNotify}
            onChanged={() => void loadPlugins()}
            onOpenCloudflare={() => {
              setFluffychatOpen(false);
              setCloudflareOpen(true);
            }}
          />
        </Suspense>
      )}

      {/* Google Drive Cloud Backup Modal */}
      {gdriveOpen && (
        <Suspense fallback={null}>
          <GdrivePluginModal
            deviceId={deviceId}
            onClose={() => setGdriveOpen(false)}
            onNotify={onNotify}
            onChanged={() => void loadPlugins()}
          />
        </Suspense>
      )}

      {/* Telegram IP Notify Modal */}
      {telegramOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4">
          <div className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-700 bg-[#0f172a] p-4 shadow-xl sm:p-5">
            <div className="mb-4 flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Send className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-bold text-slate-100">
                  Kelola Notifikasi IP Telegram
                </h3>
              </div>
              <button
                onClick={() => setTelegramOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <TelegramBootCard
              embedded
              onNotify={onNotify}
              onStatusChange={() => void loadPlugins()}
            />
            <p className="mt-3 text-[11px] text-slate-400">
              Saat plugin ini terpasang, kartu Telegram tetap tampil di halaman Home. Jika
              dinonaktifkan, seluruh monitor &amp; timer berhenti penuh agar tidak memakan RAM.
            </p>
          </div>
        </div>
      )}

      {/* Delete Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4">
          <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-rose-500/40 bg-[#0f172a] p-4 shadow-xl sm:p-5">
            <h3 className="text-sm font-bold text-rose-200">
              Hapus {deleteTarget.name}?
            </h3>
            <p className="mt-2 text-xs text-slate-400">
              Secara default hanya menghapus plugin dari MyLight Panel tanpa menghapus paket di STB.
            </p>
            {deleteTarget.id === 'casaos' && (
              <div className="mt-4 space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
                <label className="flex cursor-pointer items-center gap-2 text-rose-200">
                  <input
                    type="checkbox"
                    checked={purgeApps}
                    onChange={(e) => setPurgeApps(e.target.checked)}
                  />
                  Hapus juga CasaOS dari STB (opsional)
                </label>
                {purgeApps && (
                  <label className="block text-slate-300">
                    <span className="mb-1 block text-[11px]">
                      Ketik <strong>HAPUS</strong> untuk konfirmasi uninstall CasaOS:
                    </span>
                    <input
                      type="text"
                      value={confirmText}
                      onChange={(e) => setConfirmText(e.target.value)}
                      placeholder="HAPUS"
                      className="w-full rounded-lg border border-rose-500/40 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-rose-400"
                    />
                  </label>
                )}
              </div>
            )}
            {deleteTarget.id === 'telegram-notify' && (
              <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
                <label className="flex cursor-pointer items-center gap-2 text-rose-200">
                  <input
                    type="checkbox"
                    checked={purgeApps}
                    onChange={(e) => setPurgeApps(e.target.checked)}
                  />
                  Putuskan &amp; hapus Bot Token Telegram tersimpan
                </label>
                <p className="mt-1.5 text-[11px] text-slate-400">
                  Jika tidak dicentang, plugin hanya disembunyikan dari Home &amp; monitor
                  dihentikan (0 RAM). Token tetap tersimpan jika ingin dipasang lagi.
                </p>
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                onClick={() => void handleConfirmDelete()}
                disabled={busyId !== null || (deleteTarget.id === 'casaos' && purgeApps && confirmText !== 'HAPUS')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                Hapus Plugin
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
