import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  DoorClosed,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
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
import { api, formatBytes } from '../api';
import type { DeviceProfile } from '../types';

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

  // Version & GitHub Releases auto-update state
  const [updVersion, setUpdVersion] = useState<string>('');
  const [updRepo, setUpdRepo] = useState<string>('mhdr1zky/MyLight-Panel');
  const [updAutoRestart, setUpdAutoRestart] = useState(false);
  const [updAutoCheck, setUpdAutoCheck] = useState(true);
  const [updAutoApply, setUpdAutoApply] = useState(false);
  const [updChecking, setUpdChecking] = useState(false);
  const [updApplying, setUpdApplying] = useState(false);
  const [updWaitingRestart, setUpdWaitingRestart] = useState(false);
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
    setUpdMsg({ type: 'info', text: 'Mengunduh, memverifikasi SHA-256, dan memasang rilis terbaru...' });
    try {
      const res = await api.applyUpdate();
      setUpdMsg({ type: 'ok', text: res.message });
      if (res.restarting) {
        setUpdWaitingRestart(true);
        const startedAt = Date.now();
        const poll = setInterval(async () => {
          if (Date.now() - startedAt > 60000) {
            clearInterval(poll);
            setUpdWaitingRestart(false);
            setUpdApplying(false);
            setUpdMsg({
              type: 'info',
              text: 'Restart membutuhkan waktu lebih lama. Silakan muat ulang halaman secara manual.',
            });
            return;
          }
          try {
            const h = await fetch('/api/health', { cache: 'no-store' });
            if (h.ok) {
              const data = await h.json().catch(() => null);
              if (data?.ok) {
                clearInterval(poll);
                window.location.reload();
              }
            }
          } catch {
            // still restarting
          }
        }, 2000);
      } else {
        setUpdApplying(false);
      }
    } catch (err) {
      setUpdApplying(false);
      setUpdMsg({ type: 'err', text: err instanceof Error ? err.message : 'Gagal memasang update.' });
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const st = await api.getSecuritySettings();
        if (!active) return;
        setAuthEnabled(st.authEnabled);
        setUsername(st.username || 'admin');
        setGateEnabled(st.gateEnabled);
        setGateCode(st.gateCode || '');
        setSavedGateCode(st.gateEnabled ? st.gateCode : '');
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

  const cleanedGatePreview = gateCode.trim().replace(/^\/+|\/+$/g, '');
  const gatePreviewUrl = `${window.location.origin}/${cleanedGatePreview || 'kodeakses'}`;

  const handleCopyGate = async () => {
    const url = `${window.location.origin}/${cleanedGatePreview || savedGateCode}`;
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
                    {gateEnabled ? gatePreviewUrl : `${window.location.origin}/`}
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
                <Download className="h-3.5 w-3.5" />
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

        {updMsg && (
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
            className="min-w-[220px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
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
