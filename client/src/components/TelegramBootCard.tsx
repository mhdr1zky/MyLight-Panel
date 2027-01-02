import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Bot,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  LogOut,
  Power,
  PowerOff,
  RefreshCw,
  Send,
  ShieldAlert,
  Terminal,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { api } from '../api';
import type {
  TelegramBootPendingLogin,
  TelegramBootStatusResponse,
  TelegramControlLevel,
} from '../types';

interface TelegramBootCardProps {
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onStatusChange?: () => void;
  refreshKey?: number;
  embedded?: boolean;
}

export function TelegramBootCard({
  onNotify,
  onStatusChange,
  refreshKey,
  embedded = false,
}: TelegramBootCardProps) {
  const [status, setStatus] = useState<TelegramBootStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);

  const [panelOpen, setPanelOpen] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [botToken, setBotToken] = useState('');
  const [manualChatId, setManualChatId] = useState('');
  const [pending, setPending] = useState<TelegramBootPendingLogin | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const loadStatus = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    try {
      const res = await api.getTelegramBootStatus(forceRefresh);
      setStatus(res);
      if (res.pendingLogin) {
        setPending(res.pendingLogin);
        setPanelOpen(true);
      } else {
        setPending(null);
      }
    } catch {
      // silent fallback on dashboard overview
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus, refreshKey]);

  // Poll Telegram pairing session every 2.5s while waiting for /start
  useEffect(() => {
    if (!pending) return;
    let active = true;
    let inFlight = false;

    const timer = window.setInterval(async () => {
      if (!active || inFlight) return;
      inFlight = true;
      try {
        const res = await api.pollTelegramBootLogin(pending.sessionId);
        if (!active) return;
        if (res.status === 'connected') {
          setPending(null);
          setPanelOpen(false);
          setBotToken('');
          setManualChatId('');
          setStatus(res.data);
          onStatusChange?.();
          onNotify('success', 'Telegram terhubung! IP server otomatis dikirim saat online.');
        } else if (res.status === 'expired') {
          setPending(null);
          onNotify('error', 'Sesi login Telegram kedaluwarsa. Silakan coba lagi.');
        }
      } catch {
        // keep polling quietly on transient errors
      } finally {
        inFlight = false;
      }
    }, 2500);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [pending, onNotify]);

  const handleStartLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!botToken.trim()) {
      onNotify('error', 'Masukkan Bot Token dari @BotFather terlebih dahulu.');
      return;
    }
    setBusy(true);
    try {
      const sess = await api.startTelegramBootLogin(botToken.trim());
      setPending(sess);
      onNotify('success', `Bot @${sess.botUsername} siap! Klik "Buka Telegram & Klik START".`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memulai login Telegram');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelLogin = async () => {
    setBusy(true);
    try {
      await api.cancelTelegramBootLogin();
    } catch {
      // ignore
    } finally {
      setPending(null);
      setBusy(false);
    }
  };

  const handleConnectManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualChatId.trim()) {
      onNotify('error', 'Masukkan Chat ID atau @username channel.');
      return;
    }
    setBusy(true);
    try {
      const next = await api.connectTelegramBootManual({
        botToken: botToken.trim() || undefined,
        chatId: manualChatId.trim(),
      });
      setStatus(next);
      setPanelOpen(false);
      setManualMode(false);
      setBotToken('');
      setManualChatId('');
      onStatusChange?.();
      onNotify('success', 'Telegram berhasil dihubungkan & IP server telah dikirim!');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghubungkan Telegram');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEnabled = async () => {
    if (!status) return;
    setBusy(true);
    try {
      const next = await api.updateTelegramBootSettings({ enabled: !status.enabled });
      setStatus(next);
      onStatusChange?.();
      onNotify(
        'success',
        next.enabled
          ? 'Notifikasi IP Telegram diaktifkan'
          : 'Notifikasi IP Telegram dinonaktifkan (monitor dihentikan, 0 beban RAM)'
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengubah status notifikasi');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleIpChange = async (checked: boolean) => {
    if (!status) return;
    try {
      const next = await api.updateTelegramBootSettings({ notifyOnIpChange: checked });
      setStatus(next);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan pengaturan');
    }
  };

  const handleToggleControl = async (checked: boolean) => {
    if (!status) return;
    setBusy(true);
    try {
      const next = await api.updateTelegramBootSettings({
        controlEnabled: checked,
        ...(checked && !status.enabled ? { enabled: true } : {}),
      });
      setStatus(next);
      onStatusChange?.();
      onNotify(
        'success',
        next.controlEnabled
          ? 'Kontrol server 2-arah via Telegram diaktifkan (ketik /menu di bot)'
          : 'Kontrol server 2-arah via Telegram dinonaktifkan'
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengubah kontrol bot');
    } finally {
      setBusy(false);
    }
  };

  const handleChangeControlLevel = async (level: TelegramControlLevel) => {
    if (!status) return;
    setBusy(true);
    try {
      const next = await api.updateTelegramBootSettings({ controlLevel: level });
      setStatus(next);
      onNotify('success', `Level izin bot diubah ke ${level.toUpperCase()}`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengubah level izin');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleShellExec = async (checked: boolean) => {
    if (!status) return;
    setBusy(true);
    try {
      const next = await api.updateTelegramBootSettings({ allowShellExec: checked });
      setStatus(next);
      onNotify(
        'success',
        next.allowShellExec
          ? 'Perintah /exec di Telegram diaktifkan (hati-hati, akses shell penuh)'
          : 'Perintah /exec di Telegram dinonaktifkan'
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan pengaturan /exec');
    } finally {
      setBusy(false);
    }
  };

  const handleSendNow = async () => {
    setBusy(true);
    try {
      const next = await api.sendTelegramBootNow();
      setStatus(next);
      onNotify('success', 'IP server berhasil dikirim ke Telegram');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengirim IP ke Telegram');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    try {
      const next = await api.logoutTelegramBoot();
      setStatus(next);
      setPending(null);
      setPanelOpen(false);
      setBotToken('');
      setManualChatId('');
      onStatusChange?.();
      onNotify('success', 'Koneksi Telegram diputuskan');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memutuskan Telegram');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyDeepLink = async () => {
    if (!pending) return;
    try {
      await navigator.clipboard.writeText(pending.deepLink);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      onNotify('error', 'Gagal menyalin link Telegram');
    }
  };

  if (loading || !status) {
    return null;
  }

  const reasonLabel: Record<string, string> = {
    boot: 'boot',
    reconnect: 'reconnect',
    ip_change: 'IP berubah',
    manual: 'manual',
  };

  const cardClass = embedded
    ? 'rounded-xl border border-slate-800/90 bg-slate-950/60 px-4 py-3'
    : 'rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 px-4 py-3';

  // Connected compact card
  if (status.connected) {
    return (
      <div className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                status.enabled
                  ? 'border-cyan-500/30 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-700 bg-slate-800 text-slate-400'
              }`}
            >
              <Bell className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-slate-100">
                  Telegram Bot &amp; Notifikasi IP
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    status.enabled
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {status.enabled ? 'Aktif' : 'Nonaktif · Hemat RAM'}
                </span>
                {status.panelMode && (
                  <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                    Mode: {status.panelMode === 'telegram' ? 'Telegram-Only' : 'Hybrid'}
                  </span>
                )}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-slate-400">
                Terhubung ke{' '}
                <span className="font-medium text-slate-200">
                  {status.accountName}
                  {status.accountUsername ? ` (@${status.accountUsername})` : ''}
                </span>
                {status.botUsername ? ` · @${status.botUsername}` : ''}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleToggleEnabled()}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                status.enabled
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
              }`}
              title={status.enabled ? 'Matikan notifikasi otomatis' : 'Aktifkan notifikasi otomatis'}
            >
              {status.enabled ? (
                <>
                  <PowerOff className="h-3.5 w-3.5" />
                  OFF
                </>
              ) : (
                <>
                  <Power className="h-3.5 w-3.5" />
                  ON
                </>
              )}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSendNow()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              Kirim IP
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void loadStatus(true)}
              title="Refresh status IP & internet"
              className="rounded-lg border border-slate-700 bg-slate-800/80 p-1.5 text-slate-300 transition hover:bg-slate-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleLogout()}
              title="Putuskan Telegram"
              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              Putuskan
            </button>
          </div>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-2.5 text-[11px]">
          {status.enabled ? (
            <span
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-medium ${
                status.internetOnline
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
              }`}
            >
              {status.internetOnline ? (
                <>
                  <Wifi className="h-3 w-3" />
                  Internet Online
                </>
              ) : (
                <>
                  <WifiOff className="h-3 w-3" />
                  Offline
                </>
              )}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 font-medium text-slate-400">
              <PowerOff className="h-3 w-3" />
              Monitor OFF (0 RAM)
            </span>
          )}

          {status.currentIps.local.length > 0 && (
            <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 font-mono text-slate-200">
              LAN: {status.currentIps.local.join(', ')}
            </span>
          )}
          {status.currentIps.tailscale.length > 0 && (
            <span className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-cyan-200">
              Tailscale: {status.currentIps.tailscale.join(', ')}
            </span>
          )}
          {status.currentIps.publicIp && (
            <span className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 font-mono text-slate-200">
              <Globe className="h-3 w-3 text-slate-400" />
              {status.currentIps.publicIp}
            </span>
          )}

          <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-slate-400 hover:text-slate-200">
            <input
              type="checkbox"
              checked={status.notifyOnIpChange}
              onChange={(e) => void handleToggleIpChange(e.target.checked)}
              className="accent-cyan-500"
            />
            Kirim jika IP berubah
          </label>
        </div>

        {status.enabled &&
          ((status.tailscaleHttpsUrls && status.tailscaleHttpsUrls.length > 0) ||
            (status.publicHttpsUrls && status.publicHttpsUrls.length > 0) ||
            status.tailscaleDns) && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
              {status.tailscaleHttpsUrls &&
                status.tailscaleHttpsUrls.slice(0, 2).map((url) => (
                  <a
                    key={url}
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-cyan-200 transition hover:bg-cyan-500/20"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" />
                    <span className="truncate">Tailscale HTTPS: {url}</span>
                  </a>
                ))}
              {status.publicHttpsUrls &&
                status.publicHttpsUrls.slice(0, 2).map((url) => (
                  <a
                    key={url}
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-emerald-200 transition hover:bg-emerald-500/20"
                  >
                    <Globe className="h-3 w-3 shrink-0" />
                    <span className="truncate">Publik HTTPS: {url}</span>
                  </a>
                ))}
              {(!status.tailscaleHttpsUrls || status.tailscaleHttpsUrls.length === 0) &&
                status.tailscaleDns && (
                  <span className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 font-mono text-slate-300">
                    DNS: {status.tailscaleDns}
                  </span>
                )}
            </div>
          )}

        {/* 2-Way Telegram Bot Control Section */}
        <div className="mt-2.5 rounded-xl border border-slate-800/80 bg-slate-950/60 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Bot
                className={`h-3.5 w-3.5 ${
                  status.botControlRunning ? 'text-cyan-300' : 'text-slate-500'
                }`}
              />
              <span className="text-xs font-semibold text-slate-200">
                Kontrol Server 2-Arah (Bot Telegram)
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  status.botControlRunning
                    ? 'bg-cyan-500/15 text-cyan-300'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                {status.botControlRunning ? 'Bot Kontrol Aktif' : 'Bot Kontrol OFF'}
              </span>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-200">
              <input
                type="checkbox"
                disabled={busy}
                checked={Boolean(status.controlEnabled)}
                onChange={(e) => void handleToggleControl(e.target.checked)}
                className="accent-cyan-500"
              />
              Kontrol via Telegram
            </label>
          </div>

          {status.controlEnabled && (
            <div className="mt-2 space-y-2 border-t border-slate-800/70 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-400">Level izin perintah:</span>
                <div className="inline-flex overflow-hidden rounded-lg border border-slate-700/80 bg-slate-900">
                  {(['readonly', 'standard', 'admin'] as TelegramControlLevel[]).map((lvl) => {
                    const active = (status.controlLevel || 'standard') === lvl;
                    const label =
                      lvl === 'readonly' ? 'Read-Only' : lvl === 'standard' ? 'Standard' : 'Admin';
                    return (
                      <button
                        key={lvl}
                        type="button"
                        disabled={busy}
                        onClick={() => void handleChangeControlLevel(lvl)}
                        className={`px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                          active
                            ? 'bg-cyan-600 text-white'
                            : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {(status.controlLevel || 'standard') === 'admin' && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px]">
                  <span className="inline-flex items-center gap-1.5 text-amber-200">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    Akses shell langsung (hanya untuk admin terpercaya)
                  </span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-amber-100">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={Boolean(status.allowShellExec)}
                      onChange={(e) => void handleToggleShellExec(e.target.checked)}
                      className="accent-amber-500"
                    />
                    Izinkan /exec
                  </label>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                <Terminal className="h-3 w-3 text-slate-500" />
                <span>Perintah:</span>
                {['/menu', '/status', '/fleet', '/services', '/docker', '/power', '/top', '/logs', '/web'].map(
                  (cmd) => (
                    <code
                      key={cmd}
                      className="rounded border border-slate-800 bg-slate-900/90 px-1.5 py-0.5 text-cyan-300"
                    >
                      {cmd}
                    </code>
                  )
                )}
              </div>

              {(status.lastCommandAt || status.botLastError) && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                  {status.lastCommandAt ? (
                    <span className="text-slate-500">
                      Perintah terakhir: {new Date(status.lastCommandAt).toLocaleString('id-ID')}
                    </span>
                  ) : (
                    <span />
                  )}
                  {status.botLastError && (
                    <span className="text-rose-400">Bot error: {status.botLastError}</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {(status.lastSentAt || status.lastError) && (
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px]">
            {status.lastSentAt ? (
              <span className="text-slate-500">
                Terakhir kirim: {new Date(status.lastSentAt).toLocaleString('id-ID')}
                {status.lastSentReason ? ` (${reasonLabel[status.lastSentReason] || status.lastSentReason})` : ''}
              </span>
            ) : (
              <span />
            )}
            {status.lastError && (
              <span className="text-rose-400">Error terakhir: {status.lastError}</span>
            )}
          </div>
        )}
      </div>
    );
  }

  // Disconnected compact card with inline 1-click pairing flow
  return (
    <div className={cardClass}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-cyan-500/25 bg-cyan-500/10 text-cyan-400">
            <Send className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-100">
              Telegram Bot &amp; Notifikasi IP
            </div>
            <p className="text-[11px] text-slate-400">
              Kirim IP server otomatis sekaligus cek &amp; kontrol server 2-arah dari Telegram (hemat RAM).
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            if (panelOpen && pending) {
              void handleCancelLogin();
            }
            setPanelOpen((v) => !v);
          }}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
            panelOpen
              ? 'border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
              : 'bg-cyan-600 text-white hover:bg-cyan-500'
          }`}
        >
          {panelOpen ? (
            <>
              <X className="h-3.5 w-3.5" />
              Tutup
            </>
          ) : (
            <>
              <Send className="h-3.5 w-3.5" />
              Hubungkan Telegram
            </>
          )}
        </button>
      </div>

      {panelOpen && (
        <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
          {pending ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                  Bot @{pending.botUsername} terverifikasi
                </div>
                <span className="inline-flex items-center gap-1.5 text-[11px] text-cyan-300">
                  <RefreshCw className="h-3 w-3 animate-spin" />
                  Menunggu Anda menekan START di Telegram...
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={pending.deepLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Buka Telegram &amp; Klik START
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopyDeepLink()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedLink ? 'Tersalin!' : 'Salin Link'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancelLogin()}
                  className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
                >
                  Batal
                </button>
              </div>
            </div>
          ) : manualMode ? (
            <form onSubmit={handleConnectManual} className="space-y-2.5">
              <div className="text-[11px] text-slate-400">
                Mode manual (cocok untuk grup/channel). Pastikan bot sudah menjadi anggota/admin
                tujuan.
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="password"
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                  placeholder="Bot Token dari @BotFather"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
                <input
                  value={manualChatId}
                  onChange={(e) => setManualChatId(e.target.value)}
                  placeholder="Chat ID (mis. 987654321 atau @channel)"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setManualMode(false)}
                  className="text-[11px] text-cyan-400 hover:underline"
                >
                  ← Kembali ke Login 1-Klik
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {busy ? 'Menghubungkan...' : 'Hubungkan'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleStartLogin} className="space-y-2.5">
              <ol className="list-inside list-decimal space-y-0.5 text-[11px] text-slate-400">
                <li>
                  Buat bot &amp; salin token dari{' '}
                  <a
                    href="https://t.me/BotFather"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-cyan-400 hover:underline"
                  >
                    @BotFather
                  </a>{' '}
                  (perintah <code>/newbot</code>).
                </li>
                <li>Tempel token di bawah, lalu klik START di Telegram untuk otomatis terhubung.</li>
              </ol>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                  placeholder="123456789:AAH..."
                  className="min-w-[220px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {busy ? 'Memverifikasi...' : 'Login via Telegram'}
                </button>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setManualMode(true)}
                  className="text-[11px] text-slate-400 hover:text-cyan-300 hover:underline"
                >
                  Atau pakai Chat ID manual
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
