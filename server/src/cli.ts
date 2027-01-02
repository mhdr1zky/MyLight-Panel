import crypto from 'crypto';
import { execFileSync, spawnSync } from 'child_process';
import readline from 'readline';
import {
  AUTH_FILE_PATH,
  generateRandomGateCode,
  getActiveGateCode,
  getConfiguredUser,
  getTokenVersion,
  hashPassword,
  isUsingDefaultPassword,
  loadAuthConfig,
  saveAuthConfig,
  validateGateCode,
  validateUsername,
} from './auth';
import {
  telegramBootStore,
  type TelegramControlLevel,
} from './store/telegramBootStore';
import {
  telegramApiRequest,
  type TelegramMeResponse,
  type TelegramUpdateItem,
} from './telegram/api';
import { getConfiguredBasePath } from './utils/basePath';
import {
  ENV_FILE_PATH,
  getSuggestedPanelUrls,
  readEnvSummary,
  updateEnvValues,
  validatePortNumber,
} from './utils/panelSettings';

const SERVICE_NAME = 'mylight-panel.service';

function loadEnvIntoProcess(): void {
  const env = readEnvSummary();
  for (const [key, val] of Object.entries(env.values)) {
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function isRoot(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

function hasSystemdService(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    const out = execFileSync('systemctl', ['list-unit-files', SERVICE_NAME, '--no-legend'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    });
    return out.includes(SERVICE_NAME);
  } catch {
    return false;
  }
}

function getSystemdState(): string | null {
  if (!hasSystemdService()) return null;
  try {
    const out = execFileSync('systemctl', ['is-active', SERVICE_NAME], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    return out || 'unknown';
  } catch (err) {
    const e = err as { stdout?: Buffer | string };
    const out = String(e.stdout || '').trim();
    return out || 'inactive';
  }
}

function restartServiceIfAvailable(quietWhenMissing = true): boolean {
  if (!hasSystemdService()) {
    if (!quietWhenMissing) {
      console.log('[Info] Layanan systemd mylight-panel.service tidak terdeteksi.');
    }
    return false;
  }
  if (!isRoot()) {
    console.log(
      '[Info] Jalankan "sudo systemctl restart mylight-panel" agar perubahan sesi/lockout langsung disegarkan.'
    );
    return false;
  }
  try {
    execFileSync('systemctl', ['restart', SERVICE_NAME], { stdio: 'inherit' });
    console.log(`[OK] Layanan ${SERVICE_NAME} berhasil di-restart.`);
    return true;
  } catch {
    console.warn(`[!] Gagal me-restart ${SERVICE_NAME}. Coba: sudo systemctl restart mylight-panel`);
    return false;
  }
}

function isPermissionError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'EACCES' || code === 'EPERM';
}

function handleCliError(err: unknown): never {
  if (isPermissionError(err)) {
    console.error('[!] Izin ditolak saat mengakses file autentikasi panel.');
    console.error('    Jalankan dengan sudo: sudo mylight reset');
    process.exit(1);
  }
  console.error(`[!] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

let pipedLinesPromise: Promise<string[]> | null = null;
let pipedCursor = 0;

function readPipedLines(): Promise<string[]> {
  if (pipedLinesPromise) return pipedLinesPromise;
  pipedLinesPromise = new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += String(chunk);
    });
    process.stdin.on('end', () => {
      const lines = data.split(/\r?\n/);
      if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
      }
      resolve(lines);
    });
    process.stdin.resume();
  });
  return pipedLinesPromise;
}

async function promptText(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    const lines = await readPipedLines();
    return lines[pipedCursor++] ?? '';
  }
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await new Promise<string>((resolve) => {
      rl.question(question, (answer) => resolve(answer));
    });
  } finally {
    rl.close();
  }
}

async function promptPassword(question: string): Promise<string> {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    const lines = await readPipedLines();
    return lines[pipedCursor++] ?? '';
  }

  return new Promise<string>((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    let value = '';
    const wasRaw = stdin.isRaw;

    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();

    const cleanup = () => {
      stdin.removeListener('data', onData);
      try {
        stdin.setRawMode(Boolean(wasRaw));
      } catch {
        // ignore
      }
      stdin.pause();
    };

    const onData = (buf: Buffer) => {
      const chunk = buf.toString('utf8');
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdout.write('\n');
          cleanup();
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdout.write('\n');
          cleanup();
          process.exit(130);
        }
        if (ch === '\u0004') {
          stdout.write('\n');
          cleanup();
          resolve(value);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = Array.from(value).slice(0, -1).join('');
            stdout.write('\b \b');
          }
          continue;
        }
        // Ignore control / escape sequence characters
        if (ch.charCodeAt(0) < 32) {
          continue;
        }
        value += ch;
        stdout.write('*');
      }
    };

    stdin.on('data', onData);
  });
}

function getPanelAccessSummary() {
  const port = validatePortNumber(process.env.PORT) ?? 4100;
  const host = (process.env.HOST || '127.0.0.1').trim() || '127.0.0.1';
  const basePath = getConfiguredBasePath();
  const gateCode = getActiveGateCode();
  const urls = getSuggestedPanelUrls(port, host, gateCode, basePath);
  const username = getConfiguredUser();
  const cfg = loadAuthConfig();
  const hasCustomPassword = Boolean(cfg.passwordHash);
  const hasEnvPassword = Boolean((process.env.MYLIGHT_PASSWORD || process.env.STBPANEL_PASSWORD || '').trim());
  const passwordInfo = hasCustomPassword
    ? 'Custom (ter-hash scrypt di server/data/auth.json)'
    : hasEnvPassword
      ? `Diatur di ${ENV_FILE_PATH}`
      : isUsingDefaultPassword()
        ? 'admin123 (default — segera ubah!)'
        : 'Custom';

  return { port, host, basePath, gateCode, urls, username, passwordInfo, serviceState: getSystemdState() };
}

function printInfo(): void {
  const info = getPanelAccessSummary();
  console.log('');
  console.log('================================================================');
  console.log('   MyLight Panel — Info Akses Dashboard');
  console.log('================================================================');
  if (info.serviceState) {
    console.log(`  Status Service  : ${info.serviceState}`);
  }
  console.log(`  Alamat Host     : ${info.host}:${info.port}`);
  if (info.basePath) {
    console.log(`  Base Path       : ${info.basePath}`);
  }
  if (info.gateCode) {
    console.log(`  Gerbang Akses   : /${info.gateCode} (aktif)`);
  } else {
    console.log('  Gerbang Akses   : nonaktif');
  }
  if (info.urls.length > 0) {
    console.log(`  URL Akses       : ${info.urls[0]}`);
    for (const extra of info.urls.slice(1)) {
      console.log(`                    ${extra}`);
    }
  }
  console.log(`  Username        : ${info.username}`);
  console.log(`  Password        : ${info.passwordInfo}`);
  console.log('================================================================');
  console.log('  Lupa password?  : sudo mylight reset');
  console.log('');
}

async function cmdResetPassword(directPassword?: string): Promise<void> {
  let newPassword = '';

  if (typeof directPassword === 'string') {
    newPassword = directPassword;
    if (newPassword.length < 6) {
      console.error('[!] Password baru minimal 6 karakter.');
      process.exit(1);
    }
  } else {
    console.log('');
    console.log('--- Reset Password Login MyLight Panel ---');
    newPassword = await promptPassword('  Password baru (min. 6 karakter): ');
    if (newPassword.length < 6) {
      console.error('[!] Password baru minimal 6 karakter.');
      process.exit(1);
    }
    const confirm = await promptPassword('  Ulangi password baru           : ');
    if (process.stdin.isTTY || confirm.length > 0) {
      if (newPassword !== confirm) {
        console.error('[!] Konfirmasi password tidak cocok.');
        process.exit(1);
      }
    }
  }

  const cur = loadAuthConfig();
  const username = getConfiguredUser();
  const nextVersion = getTokenVersion() + 1;

  saveAuthConfig({
    ...cur,
    username,
    passwordHash: hashPassword(newPassword),
    tokenVersion: nextVersion,
  });

  console.log('');
  console.log('[OK] Password login MyLight Panel berhasil direset!');
  console.log(`     Username  : ${username}`);
  console.log(`     Disimpan  : ${AUTH_FILE_PATH}`);
  console.log('     Catatan   : Semua sesi lama otomatis keluar (silakan login ulang).');
  if (typeof directPassword === 'string') {
    console.log('     Tips aman : Lain kali jalankan "sudo mylight reset" tanpa argumen agar tidak tercatat di riwayat shell.');
  }
  restartServiceIfAvailable(true);
  console.log('');
}

async function cmdChangeUsername(directUsername?: string): Promise<void> {
  let rawUser = typeof directUsername === 'string' ? directUsername : '';
  if (!rawUser) {
    console.log('');
    console.log(`Username saat ini: ${getConfiguredUser()}`);
    rawUser = await promptText('Username baru (min. 3 karakter): ');
  }

  const check = validateUsername(rawUser);
  if (!check.ok) {
    console.error(`[!] ${check.error}`);
    process.exit(1);
  }

  const cur = loadAuthConfig();
  const nextVersion = getTokenVersion() + 1;

  saveAuthConfig({
    ...cur,
    username: check.username,
    tokenVersion: nextVersion,
  });

  console.log('');
  console.log(`[OK] Username login berhasil diubah menjadi: ${check.username}`);
  console.log('     Catatan: Semua sesi lama otomatis keluar.');
  restartServiceIfAvailable(true);
  console.log('');
}

function cmdGate(arg?: string): void {
  const cur = loadAuthConfig();
  const action = (arg || '').trim();

  if (!action) {
    const info = getPanelAccessSummary();
    if (info.gateCode) {
      console.log(`Kode gerbang aktif : /${info.gateCode}`);
      if (info.urls[0]) console.log(`URL masuk          : ${info.urls[0]}`);
    } else {
      console.log('Kode gerbang akses : nonaktif (akses langsung lewat /)');
    }
    console.log('');
    console.log('Perintah gerbang:');
    console.log('  sudo mylight gate off       # nonaktifkan kode gerbang');
    console.log('  sudo mylight gate random    # buat kode gerbang acak baru');
    console.log('  sudo mylight gate <kode>    # atur kode gerbang kustom');
    return;
  }

  const lower = action.toLowerCase();
  if (lower === 'off' || lower === 'disable' || lower === 'none') {
    saveAuthConfig({
      ...cur,
      gateEnabled: false,
      gateCode: '',
    });
    console.log('[OK] Kode gerbang akses dinonaktifkan. Panel kini bisa diakses langsung lewat /.');
    restartServiceIfAvailable(true);
    return;
  }

  const codeToSet = lower === 'random' ? generateRandomGateCode(10) : action;
  const check = validateGateCode(codeToSet);
  if (!check.ok) {
    console.error(`[!] ${check.error}`);
    process.exit(1);
  }

  saveAuthConfig({
    ...cur,
    gateEnabled: true,
    gateCode: check.code,
  });

  const info = getPanelAccessSummary();
  console.log(`[OK] Kode gerbang akses diperbarui: /${check.code}`);
  if (info.urls[0]) console.log(`     URL masuk baru: ${info.urls[0]}`);
  restartServiceIfAvailable(true);
}

function cmdStatus(): void {
  if (!hasSystemdService()) {
    console.log('[Info] Layanan systemd mylight-panel.service tidak terdeteksi di sistem ini.');
    return;
  }
  spawnSync('systemctl', ['status', SERVICE_NAME, '--no-pager'], { stdio: 'inherit' });
}

function cmdLogs(): void {
  if (!hasSystemdService()) {
    console.log('[Info] Layanan systemd mylight-panel.service tidak terdeteksi di sistem ini.');
    return;
  }
  spawnSync('journalctl', ['-u', SERVICE_NAME, '-n', '50', '--no-pager'], { stdio: 'inherit' });
}

function printTelegramStatus(): void {
  const cfg = telegramBootStore.getRaw();
  const connected = telegramBootStore.isConnected(cfg);
  const env = readEnvSummary();
  const mode = (env.values.MYLIGHT_MODE || process.env.MYLIGHT_MODE || 'hybrid').trim().toLowerCase();
  const svcState = getSystemdState();

  console.log('');
  console.log('================================================================');
  console.log('   MyLight Panel — Status Bot Telegram & Mode Hemat');
  console.log('================================================================');
  if (svcState) {
    console.log(`  Status Service  : ${svcState}`);
  }
  console.log(`  Mode Panel      : ${mode === 'telegram' ? 'telegram (Telegram-Only / Hemat RAM)' : 'hybrid (Web + Telegram)'}`);
  console.log(`  Koneksi Bot     : ${connected ? `Terhubung (@${cfg.botUsername || '-'})` : 'Belum terhubung'}`);
  if (connected) {
    console.log(`  Chat ID Utama   : ${cfg.chatId}`);
    console.log(`  Akun Terhubung  : ${cfg.accountName || '-'}${cfg.accountUsername ? ` (@${cfg.accountUsername})` : ''}`);
  }
  console.log(`  Notif IP Aktif  : ${cfg.enabled ? 'ON' : 'OFF'}`);
  console.log(`  Kontrol 2-Arah  : ${cfg.controlEnabled ? 'ON' : 'OFF'}`);
  console.log(`  Level Izin      : ${cfg.controlLevel || 'standard'}`);
  console.log(`  Izinkan /exec   : ${cfg.allowShellExec ? 'ON (hati-hati!)' : 'OFF'}`);
  if (cfg.lastError) {
    console.log(`  Error Terakhir  : ${cfg.lastError}`);
  }
  console.log('================================================================');
  console.log('  Perintah: sudo mylight telegram [status|pair|on|off|level|exec|mode]');
  console.log('');
}

async function cmdTelegramPair(): Promise<void> {
  const existing = telegramBootStore.getRaw();
  let token = '';
  const hasSavedToken = Boolean(existing.encryptedBotToken);

  console.log('');
  console.log('--- Pairing Bot Telegram (Tanpa Browser) ---');
  if (hasSavedToken) {
    const reuse = (await promptText('Gunakan Bot Token yang sudah tersimpan? [Y/n]: ')).trim().toLowerCase();
    if (!reuse || reuse === 'y' || reuse === 'yes') {
      token = telegramBootStore.getBotToken(existing) || '';
    }
  }
  if (!token) {
    token = (await promptText('Masukkan Bot Token dari @BotFather: ')).trim();
  }
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) {
    console.error('[!] Format Bot Token tidak valid.');
    process.exit(1);
  }

  const me = await telegramApiRequest<TelegramMeResponse>(token, 'getMe');
  if (!me?.username) {
    console.error('[!] Bot Telegram tidak memiliki username valid.');
    process.exit(1);
  }

  const initial = await telegramApiRequest<TelegramUpdateItem[]>(token, 'getUpdates', {
    offset: -1,
    limit: 1,
    timeout: 0,
  });
  let offset =
    Array.isArray(initial) && initial.length > 0 ? initial[initial.length - 1].update_id + 1 : 0;

  const pairCode = `ml_${crypto.randomBytes(5).toString('hex')}`;
  const deepLink = `https://t.me/${me.username}?start=${pairCode}`;
  const createdAt = Date.now();
  const expiresAt = createdAt + 3 * 60_000;

  console.log('');
  console.log(`[OK] Bot @${me.username} terverifikasi.`);
  console.log(`     Buka link ini di Telegram lalu klik START:`);
  console.log(`     ${deepLink}`);
  console.log('     Menunggu konfirmasi /start (maks 3 menit)...');

  while (Date.now() < expiresAt) {
    const updates = await telegramApiRequest<TelegramUpdateItem[]>(token, 'getUpdates', {
      offset,
      limit: 20,
      timeout: 5,
    }).catch(() => [] as TelegramUpdateItem[]);

    if (Array.isArray(updates) && updates.length > 0) {
      offset = Math.max(...updates.map((u) => u.update_id)) + 1;
      const expected = pairCode.toLowerCase();
      const matched = updates.find((u) => {
        const msg = u.message;
        if (!msg?.text) return false;
        const text = msg.text.trim();
        const codeMatch = /^\/start(?:@\S+)?\s+(\S+)/i.exec(text);
        if (codeMatch && codeMatch[1].toLowerCase() === expected) return true;
        return (
          msg.chat.type === 'private' &&
          /^\/start(?:@\S+)?$/i.test(text) &&
          typeof msg.date === 'number' &&
          msg.date * 1000 >= createdAt - 10_000
        );
      });

      if (matched?.message) {
        const msg = matched.message;
        const chatId = String(msg.chat.id);
        const accountName =
          [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ').trim() ||
          msg.chat.title ||
          msg.chat.username ||
          'Telegram User';
        const accountUsername = msg.from?.username || msg.chat.username || '';

        telegramBootStore.saveConnection({
          botToken: token,
          botUsername: me.username,
          botFirstName: me.first_name || me.username,
          chatId,
          accountName,
          accountUsername,
          enabled: true,
          controlEnabled: true,
          controlLevel: existing.controlLevel || 'standard',
        });

        await telegramApiRequest(token, 'sendMessage', {
          chat_id: chatId,
          text: '✅ MyLight Panel terhubung via CLI! Ketik /menu untuk mulai mengontrol server.',
        }).catch(() => undefined);

        console.log('');
        console.log(`[OK] Berhasil terhubung ke ${accountName} (Chat ID: ${chatId}).`);
        console.log('     Notifikasi IP & Kontrol Bot 2-Arah telah diaktifkan.');
        restartServiceIfAvailable(true);
        return;
      }
    }

    await new Promise((r) => setTimeout(r, 2000));
  }

  console.error('[!] Waktu pairing habis (3 menit). Silakan jalankan ulang: sudo mylight telegram pair');
  process.exit(1);
}

async function cmdTelegram(subCmdRaw?: string, argRaw?: string): Promise<void> {
  const sub = (subCmdRaw || 'status').trim().toLowerCase();
  const arg = (argRaw || '').trim().toLowerCase();

  switch (sub) {
    case 'status':
      printTelegramStatus();
      return;
    case 'pair':
    case 'login':
      await cmdTelegramPair();
      return;
    case 'on': {
      const cur = telegramBootStore.getRaw();
      if (!telegramBootStore.isConnected(cur)) {
        console.error('[!] Bot Telegram belum terhubung. Jalankan: sudo mylight telegram pair');
        process.exit(1);
      }
      telegramBootStore.updateSettings({ enabled: true, controlEnabled: true });
      console.log('[OK] Kontrol Bot Telegram 2-Arah diaktifkan.');
      restartServiceIfAvailable(true);
      return;
    }
    case 'off': {
      telegramBootStore.updateSettings({ controlEnabled: false });
      console.log('[OK] Kontrol Bot Telegram 2-Arah dinonaktifkan.');
      restartServiceIfAvailable(true);
      return;
    }
    case 'level': {
      if (!['readonly', 'standard', 'admin'].includes(arg)) {
        console.error('[!] Gunakan: sudo mylight telegram level <readonly|standard|admin>');
        process.exit(1);
      }
      telegramBootStore.updateSettings({ controlLevel: arg as TelegramControlLevel });
      console.log(`[OK] Level izin bot Telegram diubah ke: ${arg}`);
      if (arg !== 'admin') {
        console.log('     (Opsi /exec otomatis dimatikan saat level bukan admin.)');
      }
      restartServiceIfAvailable(true);
      return;
    }
    case 'exec': {
      if (arg !== 'on' && arg !== 'off') {
        console.error('[!] Gunakan: sudo mylight telegram exec <on|off>');
        process.exit(1);
      }
      const allow = arg === 'on';
      const cur = telegramBootStore.getRaw();
      if (allow && cur.controlLevel !== 'admin') {
        console.warn('[Info] Level izin saat ini bukan "admin". Set dulu: sudo mylight telegram level admin');
      }
      telegramBootStore.updateSettings({ allowShellExec: allow });
      console.log(`[OK] Perintah /exec di Telegram: ${allow ? 'ON' : 'OFF'}`);
      restartServiceIfAvailable(true);
      return;
    }
    case 'mode': {
      if (arg !== 'hybrid' && arg !== 'telegram') {
        console.error('[!] Gunakan: sudo mylight telegram mode <hybrid|telegram>');
        process.exit(1);
      }
      if (arg === 'telegram') {
        const cur = telegramBootStore.getRaw();
        if (!telegramBootStore.isConnected(cur) || !cur.enabled || !cur.controlEnabled) {
          console.error('[!] Tidak bisa beralih ke mode telegram-only sebelum bot terhubung & kontrol aktif.');
          console.error('    Jalankan dulu: sudo mylight telegram pair && sudo mylight telegram on');
          process.exit(1);
        }
      }
      updateEnvValues({ MYLIGHT_MODE: arg });
      console.log(`[OK] MYLIGHT_MODE diatur ke "${arg}" di ${ENV_FILE_PATH}.`);
      if (arg === 'telegram') {
        console.log('     Saat restart, Web UI tidak akan dimuat (hemat RAM & 0 port HTTP terbuka).');
        console.log('     Nyalakan Web UI kapan saja lewat chat Telegram: /web on 15m');
      }
      restartServiceIfAvailable(true);
      return;
    }
    default:
      console.error(`[!] Subperintah telegram tidak dikenal: "${subCmdRaw}"`);
      console.error('    Gunakan: sudo mylight telegram [status|pair|on|off|level|exec|mode]');
      process.exit(1);
  }
}

function printHelp(): void {
  console.log(`
MyLight Panel CLI — Perintah Singkat Manajemen Panel

Pemakaian:
  sudo mylight                     Tampilkan menu interaktif
  sudo mylight reset               Reset password login panel (input tersembunyi)
  sudo mylight reset <pass_baru>   Reset password langsung (min. 6 karakter)
  sudo mylight user [user_baru]    Ubah username login panel
  sudo mylight info                Tampilkan URL akses, port, username & gerbang
  sudo mylight gate [off|random|<kode>]  Lihat / atur kode gerbang akses
  sudo mylight restart             Restart layanan mylight-panel
  sudo mylight status              Cek status layanan mylight-panel
  sudo mylight logs                Lihat 50 baris log terakhir
  sudo mylight telegram [cmd]      Kelola bot Telegram & mode hemat (status|pair|on|off|level|exec|mode)
  sudo mylight help                Tampilkan bantuan ini

Alias:
  reset   : passwd, password, reset-password, change-password
  user    : username
  info    : default
  logs    : log
`.trim());
}

async function runMenu(): Promise<void> {
  if (!process.stdin.isTTY) {
    printHelp();
    return;
  }

  console.log('');
  console.log('================================================================');
  console.log('   MyLight Panel — Menu Manajemen (CLI)');
  console.log('================================================================');
  console.log('  (1) Reset Password Panel      (5) Restart Layanan Panel');
  console.log('  (2) Ubah Username Panel       (6) Cek Status & Log');
  console.log('  (3) Info & URL Akses Panel    (7) Bot Telegram & Mode Hemat');
  console.log('  (4) Kelola / Matikan Gerbang  (0) Keluar');
  console.log('================================================================');

  const choice = (await promptText('Pilih menu [0-7]: ')).trim();
  switch (choice) {
    case '1':
      await cmdResetPassword();
      break;
    case '2':
      await cmdChangeUsername();
      break;
    case '3':
      printInfo();
      break;
    case '4': {
      cmdGate();
      console.log('');
      const gateAct = (
        await promptText('Ketik "off" untuk mematikan, "random" untuk acak, kode baru, atau Enter untuk batal: ')
      ).trim();
      if (gateAct) {
        cmdGate(gateAct);
      }
      break;
    }
    case '5':
      restartServiceIfAvailable(false);
      break;
    case '6':
      cmdStatus();
      console.log('');
      cmdLogs();
      break;
    case '7':
      printTelegramStatus();
      break;
    case '0':
    case '':
      console.log('Keluar.');
      break;
    default:
      console.error(`[!] Pilihan "${choice}" tidak valid.`);
      process.exit(1);
  }
}

async function main(): Promise<void> {
  loadEnvIntoProcess();

  const [, , rawCmd, ...rest] = process.argv;
  const cmd = (rawCmd || '').trim().toLowerCase();

  if (!cmd) {
    await runMenu();
    return;
  }

  switch (cmd) {
    case 'reset':
    case 'passwd':
    case 'password':
    case 'reset-password':
    case 'change-password':
      await cmdResetPassword(rest[0]);
      break;
    case 'user':
    case 'username':
      await cmdChangeUsername(rest[0]);
      break;
    case 'info':
    case 'default':
      printInfo();
      break;
    case 'gate':
      cmdGate(rest[0]);
      break;
    case 'restart':
      restartServiceIfAvailable(false);
      break;
    case 'status':
      cmdStatus();
      break;
    case 'log':
    case 'logs':
      cmdLogs();
      break;
    case 'telegram':
    case 'tg':
      await cmdTelegram(rest[0], rest[1]);
      break;
    case 'help':
    case '-h':
    case '--help':
      printHelp();
      break;
    default:
      console.error(`[!] Perintah tidak dikenal: "${rawCmd}"`);
      console.error('    Jalankan "sudo mylight help" untuk melihat daftar perintah.');
      process.exit(1);
  }
}

main().catch(handleCliError);
