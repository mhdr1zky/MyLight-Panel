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
import { getConfiguredBasePath } from './utils/basePath';
import {
  ENV_FILE_PATH,
  getSuggestedPanelUrls,
  readEnvSummary,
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
  console.log('  (1) Reset Password Panel      (4) Kelola / Matikan Gerbang');
  console.log('  (2) Ubah Username Panel       (5) Restart Layanan Panel');
  console.log('  (3) Info & URL Akses Panel    (6) Cek Status & Log');
  console.log('  (0) Keluar');
  console.log('================================================================');

  const choice = (await promptText('Pilih menu [0-6]: ')).trim();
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
