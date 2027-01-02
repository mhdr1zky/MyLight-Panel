import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  DoorClosed,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Flame,
  KeyRound,
  Lock,
  Network,
  Plus,
  Plug,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unplug,
  Upload,
} from 'lucide-react';
import { api, formatBytes, getBasePath, withBasePath } from '../api';
import type { DeviceProfile, PanelSettingsResponse, UfwStatusResponse } from '../types';

interface SettingsPageProps {
  devices: DeviceProfile[];
  activeDeviceId: string | null;
  onSelectDevice: (id: string) => void;
  onAddDevice: () => void;
  onEditDevice: (device: DeviceProfile) => void;
  onDeleteDevice: (device: DeviceProfile) => void;
  onConnect: (device: DeviceProfile) => void;
  onDisconnect: (device: DeviceProfile) => void;
  onAuthChanged?: (enabled: boolean, user: string) => void;
  onUpdateStatusChanged?: (version: string, hasUpdate: boolean) => void;
}

function randomGateCode(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const buf = new Uint8Array(12);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => chars[b % chars.length]).join('');
}

export function SettingsPage({
  devices,
  activeDeviceId,
  onSelectDevice,
  onAddDevice,
  onEditDevice,
  onDeleteDevice,
  onConnect,
  onDisconnect,
  onAuthChanged,
  onUpdateStatusChanged,
}: SettingsPageProps) {
  const [passphrase, setPassphrase] = useState('');
  const [portMsg, setPortMsg] = useState<string | null>(null);
  const [portBusy, setPortBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // Dashboard login password & security gate state
  const [secLoaded, setSecLoaded] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [username, setUsername] = useState('admin');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [gateEnabled, setGateEnabled] = useState(false);
  const [gateCode, setGateCode] = useState('');
  const [savedGateCode, setSavedGateCode] = useState('');
  const [gateBusy, setGateBusy] = useState(false);
  const [gateMsg, setGateMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedGate, setCopiedGate] = useState(false);

  // Panel port, bind host & UFW firewall state
  const [panelSettings, setPanelSettings] = useState<PanelSettingsResponse | null>(null);
  const [panelPortInput, setPanelPortInput] = useState('');
  const [panelHostInput, setPanelHostInput] = useState<'0.0.0.0' | '127.0.0.1'>('0.0.0.0');
  const [openUfwOnSave, setOpenUfwOnSave] = useState(true);
  const [removeOldUfwOnSave, setRemoveOldUfwOnSave] = useState(false);
  const [panelNetBusy, setPanelNetBusy] = useState(false);
  const [panelNetMsg, setPanelNetMsg] = useState<{
    type: 'ok' | 'err' | 'info';
    text: string;
    newUrl?: string;
  } | null>(null);
  const [ufwBusy, setUfwBusy] = useState(false);
  const [ufwMsg, setUfwMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [ufwPortInput, setUfwPortInput] = useState('');
  const [ufwProtoInput, setUfwProtoInput] = useState<'tcp' | 'udp' | 'any'>('tcp');
  const [ufwActionInput, setUfwActionInput] = useState<'allow' | 'deny'>('allow');
  const [ufwFromInput, setUfwFromInput] = useState('');
  const [ufwCommentInput, setUfwCommentInput] = useState('');
  const [showUfwRules, setShowUfwRules] = useState(false);
  const [copiedPanelUrl, setCopiedPanelUrl] = useState(false);

  // Version & GitHub Releases auto-update state
  const [updVersion, setUpdVersion] = useState<string>('');
  const [updRepo, setUpdRepo] = useState<string>('mhdr1zky/MyLight-Panel');
  const [updAutoRestart, setUpdAutoRestart] = useState(false);
  const [updAutoCheck, setUpdAutoCheck] = useState(true);
  const [updAutoApply, setUpdAutoApply] = useState(false);
  const [updChecking, setUpdChecking] = useState(false);
  const [updApplying, setUpdApplying] = useState(false);
  const [updWaitingRestart, setUpdWaitingRestart] = useState(false);
  const [updStage, setUpdStage] = useState<
    'idle' | 'downloading' | 'verifying' | 'installing' | 'restarting' | 'error'
  >('idle');
  const [updPercent, setUpdPercent] = useState(0);
  const [updDownloaded, setUpdDownloaded] = useState(0);
  const [updTotal, setUpdTotal] = useState(0);
  const [updMsg, setUpdMsg] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const [updInfo, setUpdInfo] = useState<{
    latestVersion: string | null;
    hasUpdate: boolean;
    noReleasesYet: boolean;
    releaseName: string | null;
    releaseUrl: string | null;
    releaseNotes: string;
    publishedAt: string | null;
    assetName: string | null;
    assetUrl: string | null;
    assetSizeBytes: number;
    hasSha256: boolean;
    checkedAt: string;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const st = await api.getUpdateStatus();
        if (!active) return;
        setUpdVersion(st.currentVersion);
        setUpdRepo(st.repo);
        setUpdAutoRestart(st.autoRestartSupported);
        setUpdAutoCheck(st.config.autoCheck);
        setUpdAutoApply(st.config.autoApply);
        if (st.cachedCheck) {
          setUpdInfo(st.cachedCheck);
          onUpdateStatusChanged?.(st.currentVersion, st.cachedCheck.hasUpdate);
        } else {
          onUpdateStatusChanged?.(st.currentVersion, false);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      active = false;
    };
  }, [onUpdateStatusChanged]);

  const handleCheckUpdates = async () => {
    setUpdChecking(true);
    setUpdMsg(null);
    try {
      const res = await api.checkForUpdates(true);
      setUpdVersion(res.currentVersion);
      setUpdInfo(res);
      onUpdateStatusChanged?.(res.currentVersion, res.hasUpdate);
      if (res.error) {
        setUpdMsg({ type: 'err', text: res.error });
      } else if (res.noReleasesYet) {
        setUpdMsg({ type: 'info', text: 'Belum ada rilis resmi di GitHub Releases.' });
      } else if (res.hasUpdate) {
        setUpdMsg({
          type: 'info',
          text: `Versi baru v${res.latestVersion} tersedia di GitHub Releases!`,
        });
      } else {
        setUpdMsg({
          type: 'ok',
          text: `Sudah menggunakan versi terbaru (v${res.currentVersion}).`,
        });
      }
    } catch (err) {
      setUpdMsg({ type: 'err', text: err instanceof Error ? err.message : 'Gagal cek pembaruan.' });
    } finally {
      setUpdChecking(false);
    }
  };

  const handleToggleUpdateConfig = async (patch: { autoCheck?: boolean; autoApply?: boolean }) => {
    try {
      const res = await api.saveUpdateConfig(patch);
      setUpdAutoCheck(res.config.autoCheck);
      setUpdAutoApply(res.config.autoApply);
    } catch (err) {
      setUpdMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan update.',
      });
    }
  };

  const handleApplyUpdate = async () => {
    setUpdApplying(true);
    setUpdStage('downloading');
    setUpdPercent(5);
    setUpdDownloaded(0);
    setUpdTotal(updInfo?.assetSizeBytes || 0);
    setUpdMsg({
      type: 'info',
      text: 'Memulai pembaruan: menyiapkan unduhan rilis terbaru...',
    });

    const stageFallbackPct: Record<string, number> = {
      downloading: 35,
      verifying: 70,
      installing: 82,
      restarting: 95,
      idle: 100,
    };

    const statusPoll = setInterval(async () => {
      try {
        const st = await api.getUpdateStatus();
        if (st.state === 'error' || st.state === 'idle') return;
        setUpdStage(st.state);
        if (typeof st.progressPercent === 'number' && st.progressPercent > 0) {
          setUpdPercent((prev) => Math.max(prev, st.progressPercent || 0));
        } else {
          const fallback = stageFallbackPct[st.state] ?? 0;
          setUpdPercent((prev) => Math.max(prev, fallback));
        }
        if (typeof st.downloadedBytes === 'number') {
          setUpdDownloaded(st.downloadedBytes);
        }
        if (typeof st.totalBytes === 'number' && st.totalBytes > 0) {
          setUpdTotal(st.totalBytes);
        }
        if (st.message) {
          setUpdMsg({ type: 'info', text: st.message });
        }
      } catch {
        // Server mungkin sedang restart atau sibuk mengekstrak
      }
    }, 900);

    try {
      const res = await api.applyUpdate();
      clearInterval(statusPoll);
      if (res.restarting) {
        setUpdStage('restarting');
        setUpdPercent(95);
        setUpdMsg({ type: 'ok', text: res.message });
        setUpdWaitingRestart(true);
        const startedAt = Date.now();
        const poll = setInterval(async () => {
          if (Date.now() - startedAt > 60000) {
            clearInterval(poll);
            setUpdWaitingRestart(false);
            setUpdApplying(false);
            setUpdStage('idle');
            setUpdMsg({
              type: 'info',
              text: 'Restart membutuhkan waktu lebih lama. Silakan muat ulang halaman secara manual.',
            });
            return;
          }
          try {
            const h = await fetch(withBasePath('/api/health'), { cache: 'no-store' });
            if (h.ok) {
              const data = await h.json().catch(() => null);
              if (data?.ok) {
                clearInterval(poll);
                setUpdPercent(100);
                window.location.reload();
              }
            }
          } catch {
            // still restarting
          }
        }, 2000);
      } else {
        setUpdStage('idle');
        setUpdPercent(100);
        setUpdMsg({ type: 'ok', text: res.message });
        setUpdApplying(false);
      }
    } catch (err) {
      clearInterval(statusPoll);
      setUpdApplying(false);
      setUpdStage('error');
      setUpdPercent(0);
      setUpdMsg({ type: 'err', text: err instanceof Error ? err.message : 'Gagal memasang update.' });
    }
  };

  const loadPanelSettings = async () => {
    try {
      const ps = await api.getPanelSettings();
      setPanelSettings(ps);
      setPanelPortInput(String(ps.configuredPort));
      setPanelHostInput(ps.configuredHost === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0');
    } catch {
      // ignore if unavailable
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [st, ps] = await Promise.all([
          api.getSecuritySettings(),
          api.getPanelSettings().catch(() => null),
        ]);
        if (!active) return;
        setAuthEnabled(st.authEnabled);
        setUsername(st.username || 'admin');
        setGateEnabled(st.gateEnabled);
        setGateCode(st.gateCode || '');
        setSavedGateCode(st.gateEnabled ? st.gateCode : '');
        if (ps) {
          setPanelSettings(ps);
          setPanelPortInput(String(ps.configuredPort));
          setPanelHostInput(ps.configuredHost === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0');
        }
      } catch {
        // ignore
      } finally {
        if (active) setSecLoaded(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const syncUfwState = (ufw: UfwStatusResponse) => {
    setPanelSettings((prev) => (prev ? { ...prev, ufw } : prev));
  };

  const handleSuggestFreePort = async () => {
    setPanelNetMsg(null);
    try {
      const res = await api.suggestPanelPort(panelHostInput);
      setPanelPortInput(String(res.port));
    } catch (err) {
      setPanelNetMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mencari port kosong.',
      });
    }
  };

  const handleSavePanelNetwork = async (e: React.FormEvent) => {
    e.preventDefault();
    setPanelNetMsg(null);
    const parsedPort = Number(panelPortInput);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setPanelNetMsg({ type: 'err', text: 'Port harus berupa angka antara 1 sampai 65535.' });
      return;
    }
    setPanelNetBusy(true);
    try {
      const res = await api.updatePanelNetwork({
        port: parsedPort,
        host: panelHostInput,
        openUfw: openUfwOnSave,
        removeOldUfw: removeOldUfwOnSave,
        restartNow: true,
      });
      const basePath = getBasePath();
      const targetUrl = (() => {
        const suffix = savedGateCode
          ? `${basePath}/${savedGateCode}`
          : basePath
            ? `${basePath}/`
            : '';
        return `${window.location.protocol}//${window.location.hostname}:${res.port}${suffix}`;
      })();
      setPanelNetMsg({
        type: res.restarting ? 'info' : 'ok',
        text: res.message,
        newUrl:
          res.host === '127.0.0.1'
            ? `http://127.0.0.1:${res.port}${savedGateCode ? `${basePath}/${savedGateCode}` : basePath ? `${basePath}/` : ''}`
            : targetUrl,
      });
      if (!res.restarting) {
        await loadPanelSettings();
      }
    } catch (err) {
      setPanelNetMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan port panel.',
      });
    } finally {
      setPanelNetBusy(false);
    }
  };

  const handleRefreshUfw = async () => {
    setUfwBusy(true);
    setUfwMsg(null);
    try {
      const ufw = await api.getPanelUfw();
      syncUfwState(ufw);
    } catch (err) {
      setUfwMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memuat status UFW.',
      });
    } finally {
      setUfwBusy(false);
    }
  };

  const handleQuickOpenPanelPort = async () => {
    if (!panelSettings) return;
    setUfwBusy(true);
    setUfwMsg(null);
    try {
      const res = await api.allowPanelUfw({
        port: String(panelSettings.configuredPort),
        proto: 'tcp',
        comment: 'MyLight Panel',
      });
      syncUfwState(res.ufw);
      setUfwMsg({
        type: 'ok',
        text: `Port ${panelSettings.configuredPort}/tcp berhasil dibuka di UFW.`,
      });
    } catch (err) {
      setUfwMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal membuka port di UFW.',
      });
    } finally {
      setUfwBusy(false);
    }
  };

  const handleAddUfwRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ufwPortInput.trim()) return;
    setUfwBusy(true);
    setUfwMsg(null);
    try {
      const payload = {
        port: ufwPortInput.trim(),
        proto: ufwProtoInput,
        from: ufwFromInput.trim() || undefined,
        comment: ufwCommentInput.trim() || undefined,
      };
      const res =
        ufwActionInput === 'deny'
          ? await api.denyPanelUfw(payload)
          : await api.allowPanelUfw(payload);
      syncUfwState(res.ufw);
      setUfwPortInput('');
      setUfwFromInput('');
      setUfwCommentInput('');
      setUfwMsg({ type: 'ok', text: res.message || 'Rule UFW berhasil ditambahkan.' });
    } catch (err) {
      setUfwMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menambahkan rule UFW.',
      });
    } finally {
      setUfwBusy(false);
    }
  };

  const handleDeleteUfwRule = async (index: number) => {
    setUfwBusy(true);
    setUfwMsg(null);
    try {
      const res = await api.deletePanelUfwRule(index);
      syncUfwState(res.ufw);
      setUfwMsg({ type: 'ok', text: res.message || `Rule #${index} berhasil dihapus.` });
    } catch (err) {
      setUfwMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus rule UFW.',
      });
    } finally {
      setUfwBusy(false);
    }
  };

  const handleToggleUfw = async (enable: boolean) => {
    setUfwBusy(true);
    setUfwMsg(null);
    try {
      const res = await api.togglePanelUfw(enable);
      syncUfwState(res.ufw);
      setUfwMsg({
        type: 'ok',
        text: enable
          ? 'UFW diaktifkan (port SSH dan panel otomatis diizinkan).'
          : 'UFW dinonaktifkan.',
      });
    } catch (err) {
      setUfwMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengubah status UFW.',
      });
    } finally {
      setUfwBusy(false);
    }
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwMsg(null);
    if (newPassword.length < 6) {
      setPwMsg({ type: 'err', text: 'Password baru minimal 6 karakter.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwMsg({ type: 'err', text: 'Konfirmasi password tidak cocok.' });
      return;
    }
    setPwBusy(true);
    try {
      const res = await api.changePassword({
        currentPassword,
        newUsername: username.trim(),
        newPassword,
      });
      setAuthEnabled(res.authEnabled);
      setUsername(res.username);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwMsg({ type: 'ok', text: res.message });
      onAuthChanged?.(res.authEnabled, res.username);
    } catch (err) {
      setPwMsg({ type: 'err', text: err instanceof Error ? err.message : 'Gagal mengubah password.' });
    } finally {
      setPwBusy(false);
    }
  };

  const handleSaveGate = async (e: React.FormEvent) => {
    e.preventDefault();
    setGateMsg(null);
    const cleaned = gateCode.trim().replace(/^\/+|\/+$/g, '');
    if (gateEnabled && !cleaned) {
      setGateMsg({ type: 'err', text: 'Masukkan kode gerbang atau klik tombol Acak.' });
      return;
    }
    setGateBusy(true);
    try {
      const res = await api.updateGateSettings({ enabled: gateEnabled, gateCode: cleaned });
      setGateEnabled(res.gateEnabled);
      setGateCode(res.gateCode);
      setSavedGateCode(res.gateEnabled ? res.gateCode : '');
      setGateMsg({ type: 'ok', text: res.message });
    } catch (err) {
      setGateMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menyimpan kode gerbang.',
      });
    } finally {
      setGateBusy(false);
    }
  };

  const basePath = getBasePath();
  const cleanedGatePreview = gateCode.trim().replace(/^\/+|\/+$/g, '');
  const gatePreviewUrl = `${window.location.origin}${basePath}/${cleanedGatePreview || 'kodeakses'}`;

  const handleCopyGate = async () => {
    const url = `${window.location.origin}${basePath}/${cleanedGatePreview || savedGateCode}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedGate(true);
      setTimeout(() => setCopiedGate(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleExport = async () => {
    setPortBusy(true);
    setPortMsg(null);
    try {
      const payload = await api.exportConfig(passphrase);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `mylight-panel-backup-${new Date().toISOString().slice(0, 10)}.mylight.enc`;
      a.click();
      URL.revokeObjectURL(url);
      setPortMsg('Backup terenkripsi berhasil diunduh.');
    } catch (err) {
      setPortMsg(err instanceof Error ? err.message : 'Gagal export');
    } finally {
      setPortBusy(false);
    }
  };

  const handleImportFile = async (file: File) => {
    setPortBusy(true);
    setPortMsg(null);
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      const res = await api.importConfig(passphrase, payload);
      setPortMsg(`Import berhasil (${res.restored.join(', ')}). Muat ulang halaman untuk melihat perubahan.`);
    } catch (err) {
      setPortMsg(err instanceof Error ? err.message : 'Gagal import');
    } finally {
      setPortBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-100">Manajemen Server STB</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Kelola satu atau beberapa perangkat Linux/STB melalui koneksi SSH persistent.
          </p>
        </div>
        <button
          onClick={onAddDevice}
          className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500"
        >
          <Plus className="h-4 w-4" />
          Tambah Server STB
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {devices.map((device) => {
          const isSelected = device.id === activeDeviceId;
          const isConnected = device.status === 'connected';
          return (
            <div
              key={device.id}
              className={`rounded-2xl border bg-[#0f172a]/90 p-5 transition ${
                isSelected ? 'border-cyan-500/50 ring-1 ring-cyan-500/20' : 'border-slate-800/90'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="rounded-xl bg-cyan-500/10 p-2.5 text-cyan-400">
                    <Server className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-100">{device.name}</h3>
                      {isSelected && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-300">
                          <CheckCircle2 className="h-3 w-3" />
                          Aktif
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 font-mono text-xs text-slate-400">
                      {device.username}@{device.host}:{device.port}
                    </p>
                    <div className="mt-2 flex items-center gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-slate-300">
                        {device.authType === 'privateKey' ? (
                          <KeyRound className="h-3 w-3 text-cyan-400" />
                        ) : (
                          <Lock className="h-3 w-3 text-amber-400" />
                        )}
                        {device.authType === 'privateKey' ? 'SSH Key' : 'Password'}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 font-semibold uppercase ${
                          isConnected
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {device.status}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
                <div className="flex items-center gap-2">
                  {!isSelected && (
                    <button
                      onClick={() => onSelectDevice(device.id)}
                      className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    >
                      Pilih
                    </button>
                  )}
                  {isConnected ? (
                    <button
                      onClick={() => onDisconnect(device)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-slate-700"
                    >
                      <Unplug className="h-3.5 w-3.5" />
                      Disconnect
                    </button>
                  ) : (
                    <button
                      onClick={() => onConnect(device)}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <Plug className="h-3.5 w-3.5" />
                      Connect
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => onEditDevice(device)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    Edit
                  </button>
                  <button
                    onClick={() => onDeleteDevice(device)}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Hapus
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Port Panel & Firewall UFW (Otomatis + Kustom) */}
      {panelSettings && (
        <div className="rounded-2xl border border-slate-800/90 bg-[#0f172a] p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="rounded-xl bg-sky-500/10 p-2 text-sky-400">
                <Network className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Port Panel &amp; Firewall (UFW)
                </h3>
                <p className="text-[11px] text-slate-400">
                  Ubah port/mode akses panel secara kustom dan kelola aturan UFW langsung dari
                  dashboard.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {panelSettings.ufw.available ? (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    !panelSettings.ufw.canManage
                      ? 'bg-slate-800 text-slate-300'
                      : !panelSettings.ufw.active
                        ? 'bg-slate-800 text-slate-300'
                        : panelSettings.ufw.portAllowed
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  <Flame className="h-3.5 w-3.5" />
                  {!panelSettings.ufw.canManage
                    ? 'UFW: Butuh root/sudo'
                    : !panelSettings.ufw.active
                      ? 'UFW: Nonaktif'
                      : panelSettings.ufw.portAllowed
                        ? `UFW: Port ${panelSettings.ufw.port} Terbuka`
                        : `UFW: Port ${panelSettings.ufw.port} Belum Terbuka`}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-800 px-2.5 py-1 text-[11px] text-slate-400">
                  <Flame className="h-3.5 w-3.5" />
                  UFW tidak terpasang
                </span>
              )}
              {panelSettings.ufw.available && panelSettings.ufw.canManage && (
                <button
                  type="button"
                  onClick={() => void handleRefreshUfw()}
                  disabled={ufwBusy}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${ufwBusy ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              )}
            </div>
          </div>

          {/* Warning Banner when UFW is active and panel port is blocked */}
          {panelSettings.ufw.available &&
            panelSettings.ufw.canManage &&
            panelSettings.ufw.active &&
            !panelSettings.ufw.portAllowed &&
            panelHostInput === '0.0.0.0' && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <div className="text-xs text-amber-100">
                    Port <strong>{panelSettings.configuredPort}/tcp</strong> belum diizinkan di UFW.
                    Akses dari luar mungkin terblokir hingga port ini dibuka.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleQuickOpenPanelPort()}
                  disabled={ufwBusy}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
                >
                  <Flame className="h-3.5 w-3.5" />
                  {ufwBusy ? 'Membuka...' : `Buka Port ${panelSettings.configuredPort} di UFW`}
                </button>
              </div>
            )}

          {/* Active Access URL Preview */}
          <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950/70 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  URL Akses Panel Aktif
                </div>
                <div className="mt-0.5 truncate font-mono text-xs text-cyan-300">
                  {`${window.location.protocol}//${window.location.hostname}:${panelPortInput || panelSettings.configuredPort}${savedGateCode ? `${basePath}/${savedGateCode}` : basePath ? `${basePath}/` : ''}`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const u = `${window.location.protocol}//${window.location.hostname}:${panelPortInput || panelSettings.configuredPort}${savedGateCode ? `${basePath}/${savedGateCode}` : basePath ? `${basePath}/` : ''}`;
                  navigator.clipboard
                    .writeText(u)
                    .then(() => {
                      setCopiedPanelUrl(true);
                      setTimeout(() => setCopiedPanelUrl(false), 2000);
                    })
                    .catch(() => null);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
              >
                {copiedPanelUrl ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    Tersalin
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Salin
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Port & Bind Host Form */}
          <form onSubmit={handleSavePanelNetwork} className="mt-4 space-y-3">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  Port Panel (1–65535)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    required
                    value={panelPortInput}
                    onChange={(e) => setPanelPortInput(e.target.value)}
                    disabled={!panelSettings.envWritable || panelNetBusy}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500 disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSuggestFreePort()}
                    disabled={!panelSettings.envWritable || panelNetBusy}
                    title="Pilih port acak yang tersedia"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Port Acak
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  Mode Akses (Bind Host)
                </label>
                <select
                  value={panelHostInput}
                  onChange={(e) =>
                    setPanelHostInput(e.target.value === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0')
                  }
                  disabled={!panelSettings.envWritable || panelNetBusy}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500 disabled:opacity-50"
                >
                  <option value="0.0.0.0">0.0.0.0 — Langsung via IP LAN / Publik / Tailscale</option>
                  <option value="127.0.0.1">127.0.0.1 — Lokal / Reverse Proxy (Nginx/Apache)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-5 text-xs text-slate-300">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={openUfwOnSave}
                  onChange={(e) => setOpenUfwOnSave(e.target.checked)}
                  disabled={panelHostInput !== '0.0.0.0' || !panelSettings.ufw.available}
                  className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-cyan-500 disabled:opacity-40"
                />
                <span>Otomatis buka port baru di UFW</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={removeOldUfwOnSave}
                  onChange={(e) => setRemoveOldUfwOnSave(e.target.checked)}
                  disabled={!panelSettings.ufw.available || !panelSettings.ufw.active}
                  className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-amber-500 disabled:opacity-40"
                />
                <span>Hapus rule UFW lama (berkomentar MyLight Panel)</span>
              </label>
            </div>

            {!panelSettings.envWritable && (
              <p className="text-[11px] text-amber-300/90">
                File <code>{panelSettings.envFilePath}</code> tidak dapat ditulis oleh proses panel
                saat ini. Ubah lewat root/SSH jika ingin mengganti port.
              </p>
            )}

            {panelNetMsg && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
                  panelNetMsg.type === 'ok'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : panelNetMsg.type === 'err'
                      ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                      : 'border-cyan-500/30 bg-cyan-500/10 text-cyan-200'
                }`}
              >
                <p>{panelNetMsg.text}</p>
                {panelNetMsg.newUrl && (
                  <a
                    href={panelNetMsg.newUrl}
                    className="mt-1.5 inline-flex items-center gap-1 font-mono text-xs font-semibold text-cyan-300 underline hover:text-cyan-200"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Buka {panelNetMsg.newUrl}
                  </a>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={!panelSettings.envWritable || panelNetBusy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
              >
                <Network className="h-3.5 w-3.5" />
                {panelNetBusy
                  ? 'Menyimpan...'
                  : panelSettings.autoRestartSupported
                    ? 'Simpan & Restart Panel'
                    : 'Simpan Pengaturan Port'}
              </button>

              {panelSettings.ufw.available && panelSettings.ufw.canManage && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowUfwRules((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                  >
                    <Flame className="h-3.5 w-3.5 text-amber-400" />
                    {showUfwRules ? 'Tutup Editor UFW' : `Kelola Rule UFW (${panelSettings.ufw.rules.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleUfw(!panelSettings.ufw.active)}
                    disabled={ufwBusy}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium disabled:opacity-50 ${
                      panelSettings.ufw.active
                        ? 'border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    }`}
                  >
                    {panelSettings.ufw.active ? 'Nonaktifkan UFW' : 'Aktifkan UFW'}
                  </button>
                </>
              )}
            </div>
          </form>

          {ufwMsg && (
            <p
              className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
                ufwMsg.type === 'ok'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              }`}
            >
              {ufwMsg.text}
            </p>
          )}

          {/* Expandable UFW Rule Manager */}
          {showUfwRules && panelSettings.ufw.available && panelSettings.ufw.canManage && (
            <div className="mt-4 space-y-3 border-t border-slate-800 pt-4">
              <form
                onSubmit={handleAddUfwRule}
                className="grid grid-cols-1 gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3 sm:grid-cols-6"
              >
                <input
                  type="text"
                  required
                  value={ufwPortInput}
                  onChange={(e) => setUfwPortInput(e.target.value)}
                  placeholder="Port (mis. 8080)"
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
                <select
                  value={ufwProtoInput}
                  onChange={(e) => setUfwProtoInput(e.target.value as 'tcp' | 'udp' | 'any')}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                >
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                  <option value="any">TCP+UDP</option>
                </select>
                <select
                  value={ufwActionInput}
                  onChange={(e) => setUfwActionInput(e.target.value as 'allow' | 'deny')}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                >
                  <option value="allow">ALLOW</option>
                  <option value="deny">DENY</option>
                </select>
                <input
                  type="text"
                  value={ufwFromInput}
                  onChange={(e) => setUfwFromInput(e.target.value)}
                  placeholder="Dari IP (opsional)"
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
                <input
                  type="text"
                  value={ufwCommentInput}
                  onChange={(e) => setUfwCommentInput(e.target.value)}
                  placeholder="Komentar (opsional)"
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
                <button
                  type="submit"
                  disabled={ufwBusy || !ufwPortInput.trim()}
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Tambah Rule
                </button>
              </form>

              <p className="text-[11px] text-slate-400">
                Perlindungan aktif: port SSH ({panelSettings.ufw.sshPort}) tidak dapat diblokir atau
                dihapus secara tidak sengaja agar Anda tidak terkunci dari server.
              </p>

              <div className="max-h-72 overflow-auto rounded-xl border border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-900 text-[10px] uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Tujuan</th>
                      <th className="px-3 py-2">Aksi</th>
                      <th className="px-3 py-2">Dari</th>
                      <th className="px-3 py-2">Komentar</th>
                      <th className="px-3 py-2 text-right">Hapus</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 bg-slate-950/50">
                    {panelSettings.ufw.rules.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-3 py-4 text-center text-slate-500">
                          Belum ada rule UFW.
                        </td>
                      </tr>
                    ) : (
                      panelSettings.ufw.rules.map((r) => (
                        <tr key={r.index} className="hover:bg-slate-900/50">
                          <td className="px-3 py-2 font-mono text-slate-400">{r.index}</td>
                          <td className="px-3 py-2 font-mono text-slate-100">{r.to}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                r.action.startsWith('ALLOW')
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-rose-500/15 text-rose-300'
                              }`}
                            >
                              {r.action}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-300">{r.from}</td>
                          <td className="px-3 py-2 text-slate-400">{r.comment || '-'}</td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => void handleDeleteUfwRule(r.index)}
                              disabled={ufwBusy}
                              className="inline-flex items-center gap-1 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-300 hover:bg-rose-500/20 disabled:opacity-40"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Keamanan Login & Gerbang Akses */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Ubah Username & Password Login */}
        <form
          onSubmit={handleSavePassword}
          className="rounded-2xl border border-slate-800/90 bg-[#0f172a] p-5"
        >
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-cyan-500/10 p-2 text-cyan-400">
              <Lock className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Ubah Password Login Panel</h3>
              <p className="text-[11px] text-slate-400">
                {authEnabled
                  ? 'Disimpan ter-hash aman (scrypt) di server/data/auth.json.'
                  : 'Login saat ini nonaktif. Isi password di bawah untuk mengaktifkannya.'}
              </p>
            </div>
          </div>

          <div className="mt-4 space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-300">Username</label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={!secLoaded}
                placeholder="admin"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
              />
            </div>

            {authEnabled && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  Password Saat Ini
                </label>
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Masukkan password lama"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 pr-9 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                    title={showPass ? 'Sembunyikan' : 'Tampilkan'}
                  >
                    {showPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  Password Baru
                </label>
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min. 6 karakter"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  Ulangi Password Baru
                </label>
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Ulangi password baru"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
              </div>
            </div>
          </div>

          {pwMsg && (
            <p
              className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
                pwMsg.type === 'ok'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              }`}
            >
              {pwMsg.text}
            </p>
          )}

          <button
            type="submit"
            disabled={pwBusy || !secLoaded}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
          >
            <Lock className="h-3.5 w-3.5" />
            {pwBusy ? 'Menyimpan...' : authEnabled ? 'Simpan Password Baru' : 'Aktifkan Login'}
          </button>
        </form>

        {/* Kode Gerbang Akses (Security Entrance) */}
        <form
          onSubmit={handleSaveGate}
          className="rounded-2xl border border-slate-800/90 bg-[#0f172a] p-5"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="rounded-xl bg-amber-500/10 p-2 text-amber-400">
                <DoorClosed className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Kode Gerbang Akses</h3>
                <p className="text-[11px] text-slate-400">
                  Sembunyikan halaman login di balik URL rahasia (seperti aaPanel).
                </p>
              </div>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={gateEnabled}
                onChange={(e) => setGateEnabled(e.target.checked)}
                disabled={!secLoaded}
                className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-cyan-500"
              />
              <span>Aktif</span>
            </label>
          </div>

          <div className="mt-4 space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-300">
                Kode Gerbang (3–48 karakter: huruf, angka, <code>-</code>, <code>_</code>)
              </label>
              <div className="flex items-center gap-2">
                <div className="flex flex-1 items-center rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 focus-within:border-cyan-500">
                  <span className="select-none font-mono text-xs text-slate-500">/</span>
                  <input
                    type="text"
                    value={gateCode}
                    onChange={(e) => setGateCode(e.target.value.replace(/^\/+/, ''))}
                    disabled={!gateEnabled || !secLoaded}
                    placeholder="kodeakses"
                    className="w-full bg-transparent font-mono text-xs text-slate-100 outline-none disabled:opacity-50"
                  />
                </div>
                <button
                  type="button"
                  disabled={!gateEnabled || !secLoaded}
                  onClick={() => setGateCode(randomGateCode())}
                  title="Buat kode acak"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Acak
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    {gateEnabled ? 'Link Gerbang Akses' : 'Akses Normal (Tanpa Gerbang)'}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-xs text-cyan-300">
                    {gateEnabled ? gatePreviewUrl : `${window.location.origin}${basePath}/`}
                  </div>
                </div>
                {gateEnabled && (
                  <button
                    type="button"
                    onClick={() => void handleCopyGate()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                  >
                    {copiedGate ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        Tersalin
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Salin
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            {gateEnabled && (
              <p className="text-[11px] leading-relaxed text-amber-300/90">
                Catat atau bookmark link ini sebelum keluar. Jika pengunjung membuka{' '}
                <code>/</code> langsung tanpa lewat kode gerbang, server menampilkan{' '}
                <strong>404 Not Found</strong>.
              </p>
            )}
          </div>

          {gateMsg && (
            <p
              className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
                gateMsg.type === 'ok'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              }`}
            >
              {gateMsg.text}
            </p>
          )}

          <button
            type="submit"
            disabled={gateBusy || !secLoaded}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-amber-500 disabled:opacity-50"
          >
            <DoorClosed className="h-3.5 w-3.5" />
            {gateBusy ? 'Menyimpan...' : 'Simpan Gerbang Akses'}
          </button>
        </form>
      </div>

      {/* Versi & Pembaruan Otomatis (GitHub Releases) */}
      <div className="rounded-2xl border border-slate-800/90 bg-[#0f172a] p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-emerald-500/10 p-2 text-emerald-400">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Versi &amp; Pembaruan Otomatis (GitHub Releases)
              </h3>
              <p className="text-[11px] text-slate-400">
                Repository: <code className="text-slate-300">{updRepo}</code> · Unduh paket
                prebuilt ringan dengan verifikasi SHA-256 (tanpa merusak <code>.env</code> /{' '}
                <code>server/data/</code>).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCheckUpdates()}
              disabled={updChecking || updApplying}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${updChecking ? 'animate-spin' : ''}`} />
              {updChecking ? 'Memeriksa...' : 'Cek Pembaruan'}
            </button>

            {updInfo?.hasUpdate && updInfo.assetUrl && (
              <button
                type="button"
                onClick={() => void handleApplyUpdate()}
                disabled={updApplying}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
              >
                {updApplying || updWaitingRestart ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {updWaitingRestart
                  ? 'Menunggu Restart...'
                  : updApplying
                    ? 'Memperbarui...'
                    : `Update ke v${updInfo.latestVersion}`}
              </button>
            )}

            {updInfo?.releaseUrl && (
              <a
                href={updInfo.releaseUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800 hover:text-white"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                GitHub
              </a>
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Versi Terpasang
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-slate-100">
              {updVersion ? `v${updVersion}` : '-'}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Rilis Terbaru
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-cyan-300">
              {updInfo?.latestVersion
                ? `v${updInfo.latestVersion}`
                : updInfo?.noReleasesYet
                  ? 'Belum ada rilis'
                  : '-'}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Ukuran Paket / Restart
            </div>
            <div className="mt-1 text-xs font-medium text-slate-300">
              {updInfo?.assetSizeBytes ? formatBytes(updInfo.assetSizeBytes) : '-'}{' '}
              {updInfo?.hasSha256 && <span className="text-emerald-400">· SHA-256</span>}
              <span className="block text-[10px] text-slate-500">
                {updAutoRestart ? 'Restart otomatis (systemd)' : 'Restart manual setelah update'}
              </span>
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-5 border-t border-slate-800 pt-3 text-xs text-slate-300">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={updAutoCheck}
              onChange={(e) => void handleToggleUpdateConfig({ autoCheck: e.target.checked })}
              className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-cyan-500"
            />
            <span>Auto-cek pembaruan tiap 6 jam</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={updAutoApply}
              onChange={(e) => void handleToggleUpdateConfig({ autoApply: e.target.checked })}
              disabled={!updAutoCheck || !updAutoRestart}
              className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-emerald-500 disabled:opacity-40"
            />
            <span className={!updAutoCheck || !updAutoRestart ? 'text-slate-500' : ''}>
              Auto-update otomatis (khusus Server systemd)
            </span>
          </label>
        </div>

        {updInfo?.hasUpdate && updInfo.releaseNotes && (
          <div className="mt-3 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3">
            <div className="text-[11px] font-semibold text-amber-300">
              Catatan Rilis {updInfo.releaseName || `v${updInfo.latestVersion}`}
            </div>
            <pre className="mt-1.5 max-h-36 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-300">
              {updInfo.releaseNotes}
            </pre>
          </div>
        )}

        {(updApplying || updWaitingRestart) && (
          <div className="mt-3 rounded-xl border border-cyan-500/30 bg-cyan-500/5 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-2 font-semibold text-cyan-200">
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                {updMsg?.text || 'Memperbarui MyLight Panel...'}
              </span>
              <span className="font-mono text-[11px] font-semibold text-cyan-300">
                {updStage === 'downloading' && updTotal > 0 && updDownloaded > 0
                  ? `${formatBytes(updDownloaded)} / ${formatBytes(updTotal)} · `
                  : ''}
                {Math.min(100, Math.max(5, updPercent))}%
              </span>
            </div>

            <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-800/90">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-500 via-emerald-400 to-cyan-400 transition-all duration-500 ease-out animate-pulse"
                style={{ width: `${Math.min(100, Math.max(5, updPercent))}%` }}
              />
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-[10px] sm:grid-cols-4">
              {(
                [
                  { key: 'downloading', label: '1. Unduh Paket' },
                  { key: 'verifying', label: '2. Verifikasi SHA-256' },
                  { key: 'installing', label: '3. Ekstrak & Pasang' },
                  { key: 'restarting', label: '4. Restart Server' },
                ] as const
              ).map((step, idx) => {
                const order = ['downloading', 'verifying', 'installing', 'restarting'];
                const activeIdx = order.indexOf(updStage);
                const isDone = activeIdx > idx || updPercent >= 100;
                const isActive = activeIdx === idx && updPercent < 100;
                return (
                  <div
                    key={step.key}
                    className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 font-medium transition ${
                      isDone
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        : isActive
                          ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                          : 'border-slate-800 bg-slate-900/60 text-slate-500'
                    }`}
                  >
                    {isDone ? (
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                    ) : isActive ? (
                      <RefreshCw className="h-3 w-3 shrink-0 animate-spin text-cyan-300" />
                    ) : (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-slate-600" />
                    )}
                    <span className="truncate">{step.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {updMsg && !(updApplying || updWaitingRestart) && (
          <p
            className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
              updMsg.type === 'ok'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : updMsg.type === 'err'
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                  : 'border-cyan-500/30 bg-cyan-500/10 text-cyan-200'
            }`}
          >
            {updMsg.text}
          </p>
        )}
      </div>

      <div className="rounded-2xl border border-slate-800/90 bg-[#0f172a] p-5">
        <h3 className="text-sm font-semibold text-slate-100">
          Export / Import Konfigurasi Terenkripsi
        </h3>
        <p className="mt-1 text-xs text-slate-400">
          Backup daftar STB, konfigurasi GitHub Deploy, jadwal Backup, dan Alert ke 1 file
          terenkripsi (<strong>AES-256-GCM</strong>) dengan passphrase pilihan Anda.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="Passphrase (min 6 karakter)"
            className="w-full min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500 sm:w-auto sm:min-w-[220px]"
          />
          <button
            onClick={() => void handleExport()}
            disabled={portBusy || passphrase.length < 6}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            Export
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".enc,.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportFile(f);
              e.target.value = '';
            }}
          />
          <button
            onClick={() => fileRef.current?.click()}
            disabled={portBusy || passphrase.length < 6}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            <Upload className="h-3.5 w-3.5" />
            Import
          </button>
        </div>
        {portMsg && <p className="mt-2 text-xs text-cyan-300">{portMsg}</p>}
      </div>

      <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-5">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 text-emerald-400" />
          <div>
            <h3 className="text-sm font-semibold text-emerald-200">Keamanan Lokal Aktif</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-300">
              Password &amp; SSH Private Key dienkripsi menggunakan <strong>AES-256-GCM</strong>{' '}
              di <code>server/data/devices.json</code> dengan kunci acak lokal di{' '}
              <code>server/data/.master.key</code> (tidak pernah di-commit ke Git dan tidak pernah
              dikirim balik ke browser). Password login panel di-hash menggunakan{' '}
              <strong>scrypt</strong> di <code>server/data/auth.json</code>.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
