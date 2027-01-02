import { sshPool } from '../ssh/sshPool';
import { shellQuote } from '../utils/sanitize';

const JSON_START = '___ML_AC_START___';
const JSON_END = '___ML_AC_END___';

const SERVICE_RE = /^[a-zA-Z0-9@._-]+\.(service|socket)$/;

export const CORE_PROTECTED_SERVICES = new Set([
  'ssh.service',
  'sshd.service',
  'NetworkManager.service',
  'networking.service',
  'systemd-networkd.service',
  'systemd-udevd.service',
  'systemd-journald.service',
  'afs-health-guard.service',
  'afs-boot-guard.service',
  'afs-boot-healthy.service',
  'afs-staggered-boot.service',
]);

const OPTIONAL_DEFAULT_SKIP = new Set([
  'docker.service',
  'docker.socket',
  'containerd.service',
  'samba-ad-dc.service',
  'openvpn.service',
]);

export interface AntiCrashServiceCandidate {
  unit: string;
  enabled: boolean;
  active: boolean;
}

export interface AntiCrashThresholds {
  bootDelaySec: number;
  stepDelaySec: number;
  minFreeMb: number;
  maxTempC: number;
  maxLoadInt: number;
  maxDiskPct: number;
  maxUncleanBoots: number;
}

export interface AntiCrashRecommendation {
  level: 'none' | 'recommended' | 'upgrade' | 'safe_mode';
  title: string;
  message: string;
}

export interface AntiCrashShieldStatus {
  supported: boolean;
  installed: boolean;
  needsUpgrade: boolean;
  safeModeActive: boolean;
  uncleanBoots: number;
  cutCount: number;
  healthGuardActive: string;
  healthGuardMemKb: number | null;
  staggerTimerEnabled: string;
  healthyTimerEnabled: string;
  bootGuardEnabled: string;
  sshOomProtected: boolean;
  kernelPanic: string;
  staggerServices: string[];
  detectedHeavyServices: AntiCrashServiceCandidate[];
  thresholds: AntiCrashThresholds;
  memTotalMb: number | null;
  memAvailMb: number | null;
  tempC: number | null;
  diskUsedPct: number | null;
  recommendation: AntiCrashRecommendation;
  logTail: string;
}

export interface AntiCrashInstallOptions {
  staggeredServices?: string[];
  bootDelaySec?: number;
  stepDelaySec?: number;
  minFreeMb?: number;
  maxTempC?: number;
  maxLoadInt?: number;
  maxDiskPct?: number;
  maxUncleanBoots?: number;
}

export function validateAntiCrashService(name: string): string {
  const value = String(name || '').trim();
  if (!SERVICE_RE.test(value) || value.includes('..')) {
    throw new Error(`Nama service systemd tidak valid: ${value}`);
  }
  if (CORE_PROTECTED_SERVICES.has(value)) {
    throw new Error(
      `Service inti "${value}" dilindungi dan tidak boleh dimasukkan ke staggered/auto-cut.`
    );
  }
  return value;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function extractJsonBlock(stdout: string): Record<string, unknown> {
  const startIdx = stdout.lastIndexOf(JSON_START);
  const endIdx = stdout.lastIndexOf(JSON_END);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error('Output remote Anti-Crash Shield tidak memuat blok JSON yang valid.');
  }
  const raw = stdout.slice(startIdx + JSON_START.length, endIdx).trim();
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Payload JSON Anti-Crash Shield tidak valid.');
  }
  return parsed as Record<string, unknown>;
}

async function runBashScript(
  deviceId: string,
  script: string,
  args: string[] = [],
  timeoutMs = 60000
): Promise<{ stdout: string; stderr: string; code: number }> {
  const b64 = Buffer.from(script.replace(/\r\n/g, '\n'), 'utf8').toString('base64');
  const argPart = args.length > 0 ? ' ' + args.map((a) => shellQuote(a)).join(' ') : '';
  const cmd = `printf '%s' ${shellQuote(b64)} | base64 -d | bash -s --${argPart}`;
  return sshPool.exec(deviceId, cmd, timeoutMs);
}

function buildRecommendation(raw: {
  supported: boolean;
  installed: boolean;
  needsUpgrade: boolean;
  safeModeActive: boolean;
  uncleanBoots: number;
  memTotalMb: number | null;
  detectedHeavyServices: AntiCrashServiceCandidate[];
}): AntiCrashRecommendation {
  if (!raw.supported) {
    return {
      level: 'none',
      title: 'Tidak Didukung',
      message: 'Target tidak menggunakan systemd atau bukan Linux kompatibel.',
    };
  }
  if (raw.safeModeActive) {
    return {
      level: 'safe_mode',
      title: 'Auto Safe Mode Aktif',
      message: `STB terdeteksi gagal boot ${raw.uncleanBoots}x berturut-turut sehingga service berat ditahan agar SSH tetap aman. Periksa log lalu klik Reset Safe Mode.`,
    };
  }
  if (raw.needsUpgrade) {
    return {
      level: 'upgrade',
      title: 'Upgrade Anti-Crash Shield Tersedia',
      message:
        'Versi lama (Boot Shield) terdeteksi tanpa Live Resource Circuit Breaker. Klik 1 tombol untuk upgrade ke perlindungan terpadu (< 1 MB RAM).',
    };
  }
  if (!raw.installed) {
    const lowRam = raw.memTotalMb !== null && raw.memTotalMb <= 2500;
    const svcCount = raw.detectedHeavyServices.length;
    return {
      level: 'recommended',
      title: lowRam
        ? 'Sangat Direkomendasikan: Pasang Anti-Crash Shield'
        : 'Rekomendasi: Pasang Anti-Crash Shield',
      message: `Melindungi dari lonjakan arus boot (${svcCount} service berat terdeteksi), OOM RAM, overheat, disk penuh, & git pull stuck. Beban sangat ringan (< 1 MB RAM).`,
    };
  }
  return {
    level: 'none',
    title: 'Anti-Crash Shield Aktif',
    message: 'Perlindungan boot & live resource circuit breaker berjalan normal.',
  };
}

const STATUS_SCRIPT = `set -uo pipefail
if ! command -v systemctl >/dev/null 2>&1; then
  printf '___ML_AC_START___\\n{"supported":false}\\n___ML_AC_END___\\n'
  exit 0
fi

python3 - <<'PYEOF'
import json, pathlib, re, subprocess

def sh(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True, check=False)
    return p.stdout.strip()

state_dir = pathlib.Path("/var/lib/afs-anticrash")
stagger_conf = pathlib.Path("/etc/afs-anticrash/stagger.conf")
guard_conf = pathlib.Path("/etc/afs-anticrash/guard.conf")
log_path = pathlib.Path("/var/log/afs-anticrash.log")

has_stagger = pathlib.Path("/usr/local/sbin/afs-staggered-boot.sh").is_file()
has_guard = pathlib.Path("/usr/local/sbin/afs-health-guard.sh").is_file()
installed = has_stagger and has_guard
needs_upgrade = has_stagger and not has_guard
safe_mode = (state_dir / "SAFE_MODE_ACTIVE").is_file()

def read_int(path, default=0):
    try:
        return int(path.read_text().strip())
    except Exception:
        return default

unclean_boots = read_int(state_dir / "unclean_boots", 0)
cut_count = read_int(state_dir / "cut_count", 0)

def parse_kv(path):
    out = {}
    if path.is_file():
        for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            out[k.strip()] = v.strip()
    return out

scv = parse_kv(stagger_conf)
gcv = parse_kv(guard_conf)

stagger_services = []
if stagger_conf.is_file():
    for line in stagger_conf.read_text(encoding="utf-8", errors="ignore").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" in s:
            continue
        if s.endswith(".service") or s.endswith(".socket"):
            stagger_services.append(s)

# Boot delay parsed from timer unit if available
boot_delay_sec = 25
timer_file = pathlib.Path("/etc/systemd/system/afs-staggered-boot.timer")
if timer_file.is_file():
    m = re.search(r"OnBootSec=(\\d+)s?", timer_file.read_text(encoding="utf-8", errors="ignore"))
    if m:
        boot_delay_sec = int(m.group(1))

def as_int(v, default):
    try:
        return int(v)
    except Exception:
        return default

# Detect heavy/custom non-core services available on this host
known_heavy = [
    "nginx.service", "apache2.service", "httpd.service",
    "php8.3-fpm.service", "php8.2-fpm.service", "php8.1-fpm.service",
    "mariadb.service", "mysql.service", "postgresql.service",
    "redis-server.service", "smbd.service", "nmbd.service",
    "samba-ad-dc.service", "rclone.service", "openvpn.service",
    "docker.socket", "docker.service", "containerd.service",
    "mylight-panel.service", "pool-anything.service", "aikey-bridge.service",
]
core_skip = {
    "ssh.service", "sshd.service", "NetworkManager.service", "networking.service",
    "systemd-networkd.service", "systemd-udevd.service", "systemd-journald.service",
    "afs-health-guard.service", "afs-boot-guard.service", "afs-boot-healthy.service",
    "afs-staggered-boot.service", "cloudflared.service", "tailscaled.service",
}
unit_set = set(known_heavy)
custom_dir = pathlib.Path("/etc/systemd/system")
if custom_dir.is_dir():
    for f in custom_dir.iterdir():
        if f.is_file() and f.name.endswith(".service") and not f.name.startswith("afs-"):
            unit_set.add(f.name)

detected = []
for u in sorted(unit_set):
    if u in core_skip:
        continue
    en = sh(["systemctl", "is-enabled", u])
    if not en or en == "not-found" or "No such file" in en:
        continue
    ac = sh(["systemctl", "is-active", u])
    detected.append({
        "unit": u,
        "enabled": en == "enabled",
        "active": ac == "active",
    })

mem_total_mb = None
mem_avail_mb = None
try:
    for line in pathlib.Path("/proc/meminfo").read_text().splitlines():
        if line.startswith("MemTotal:"):
            mem_total_mb = int(line.split()[1]) // 1024
        elif line.startswith("MemAvailable:"):
            mem_avail_mb = int(line.split()[1]) // 1024
except Exception:
    pass

temp_c = None
try:
    tp = pathlib.Path("/sys/class/thermal/thermal_zone0/temp")
    if tp.is_file():
        temp_c = round(int(tp.read_text().strip()) / 1000.0, 1)
except Exception:
    pass

hg_mem_raw = sh(["systemctl", "show", "-p", "MemoryCurrent", "--value", "afs-health-guard.service"])
try:
    hg_mem_val = int(hg_mem_raw)
    hg_mem_kb = hg_mem_val // 1024 if hg_mem_val < (1 << 60) else None
except ValueError:
    hg_mem_kb = None

disk_used_pct = None
try:
    df_lines = sh(["df", "-P", "/"]).splitlines()
    if len(df_lines) >= 2:
        disk_used_pct = int(df_lines[1].split()[4].rstrip("%"))
except Exception:
    pass

log_tail = ""
if log_path.is_file():
    log_tail = "\\n".join(log_path.read_text(encoding="utf-8", errors="ignore").splitlines()[-30:])

payload = {
    "supported": True,
    "installed": installed,
    "needsUpgrade": needs_upgrade,
    "safeModeActive": safe_mode,
    "uncleanBoots": unclean_boots,
    "cutCount": cut_count,
    "healthGuardActive": sh(["systemctl", "is-active", "afs-health-guard.service"]) or "inactive",
    "healthGuardMemKb": hg_mem_kb,
    "staggerTimerEnabled": sh(["systemctl", "is-enabled", "afs-staggered-boot.timer"]) or "disabled",
    "healthyTimerEnabled": sh(["systemctl", "is-enabled", "afs-boot-healthy.timer"]) or "disabled",
    "bootGuardEnabled": sh(["systemctl", "is-enabled", "afs-boot-guard.service"]) or "disabled",
    "sshOomProtected": pathlib.Path("/etc/systemd/system/ssh.service.d/99-afs-oom-protect.conf").is_file(),
    "kernelPanic": sh(["sysctl", "-n", "kernel.panic"]) or "0",
    "staggerServices": stagger_services,
    "detectedHeavyServices": detected,
    "thresholds": {
        "bootDelaySec": boot_delay_sec,
        "stepDelaySec": as_int(scv.get("STEP_DELAY", "5"), 5),
        "minFreeMb": as_int(gcv.get("MIN_FREE_MB", "150"), 150),
        "maxTempC": round(as_int(gcv.get("MAX_TEMP_MC", "83000"), 83000) / 1000),
        "maxLoadInt": as_int(gcv.get("MAX_LOAD_INT", "6"), 6),
        "maxDiskPct": as_int(gcv.get("MAX_DISK_PCT", "95"), 95),
        "maxUncleanBoots": as_int(scv.get("MAX_UNCLEAN_BOOTS", "3"), 3),
    },
    "memTotalMb": mem_total_mb,
    "memAvailMb": mem_avail_mb,
    "tempC": temp_c,
    "diskUsedPct": disk_used_pct,
    "logTail": log_tail,
}
print("___ML_AC_START___")
print(json.dumps(payload))
print("___ML_AC_END___")
PYEOF
`;

const INSTALL_SCRIPT = `set -euo pipefail
BOOT_DELAY="$1"
STEP_DELAY="$2"
MIN_FREE_MB="$3"
MAX_TEMP_MC="$4"
MAX_LOAD_INT="$5"
MAX_DISK_PCT="$6"
MAX_UNCLEAN="$7"
shift 7
SERVICES=("$@")

mkdir -p /etc/afs-anticrash /var/lib/afs-anticrash /usr/local/sbin /etc/sysctl.d /etc/profile.d
mkdir -p /etc/systemd/journald.conf.d /etc/systemd/system/ssh.service.d
touch /var/log/afs-anticrash.log
ACTIONS=()

# 1) Sysctl: auto-reboot on panic/oops + conservative memory tuning
cat > /etc/sysctl.d/99-afs-anticrash.conf <<'EOF'
kernel.panic = 10
kernel.panic_on_oops = 1
vm.swappiness = 20
vm.vfs_cache_pressure = 50
EOF
sysctl -p /etc/sysctl.d/99-afs-anticrash.conf >/dev/null 2>&1 || true
ACTIONS+=("Sysctl anti-crash diterapkan (kernel.panic=10, panic_on_oops=1, swappiness=20)")

# 2) Volatile journald (RAM-only, max 16M) to protect eMMC/SD card from wear
cat > /etc/systemd/journald.conf.d/99-afs-persistent.conf <<'EOF'
[Journal]
Storage=volatile
RuntimeMaxUse=16M
RuntimeMaxFileSize=4M
EOF
chmod 0644 /etc/systemd/journald.conf.d/99-afs-persistent.conf
ACTIONS+=("Journald mode volatile aktif di RAM (maks 16M, ramah eMMC/SD card)")

# 3) Protect ssh.service from OOM killer
cat > /etc/systemd/system/ssh.service.d/99-afs-oom-protect.conf <<'EOF'
[Service]
OOMScoreAdjust=-900
EOF
chmod 0644 /etc/systemd/system/ssh.service.d/99-afs-oom-protect.conf
ACTIONS+=("ssh.service dilindungi dari OOM killer (OOMScoreAdjust=-900)")

# 4) Global non-interactive git guard + safe git pull wrapper
cat > /etc/profile.d/afs-git-guard.sh <<'EOF'
export GIT_TERMINAL_PROMPT=0
export GIT_HTTP_LOW_SPEED_LIMIT=1000
export GIT_HTTP_LOW_SPEED_TIME=15
EOF
chmod 0644 /etc/profile.d/afs-git-guard.sh

cat > /usr/local/sbin/afs-safe-git-pull.sh <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
REPO_DIR="\${1:-}"
NON_BLOCKING="\${2:-}"
LOG_FILE="/var/log/afs-safe-git-pull.log"
TIMEOUT_SEC="45"

if [[ -z "$REPO_DIR" || ! -d "$REPO_DIR/.git" ]]; then
  echo "Penggunaan: afs-safe-git-pull.sh <repo_dir> [--non-blocking]" >&2
  exit 2
fi

if [[ -f "$REPO_DIR/.git/index.lock" ]]; then
  if find "$REPO_DIR/.git/index.lock" -mmin +5 | grep -q .; then
    rm -f -- "$REPO_DIR/.git/index.lock"
  fi
fi

export GIT_TERMINAL_PROMPT=0
export GIT_HTTP_LOW_SPEED_LIMIT=1000
export GIT_HTTP_LOW_SPEED_TIME=15

if timeout --kill-after=10 "$TIMEOUT_SEC" git -C "$REPO_DIR" pull --ff-only >>"$LOG_FILE" 2>&1; then
  exit 0
fi
RC=$?
echo "[$(date -u +%FT%TZ)] WARN: git pull gagal/timeout (rc=$RC) di $REPO_DIR" >>"$LOG_FILE"
# Auto-trim log > 256 KB agar eMMC/SD card & /var/log ZRAM tidak penuh
if [[ -f "$LOG_FILE" ]] && [[ "$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)" -gt 262144 ]]; then
  tail -n 200 "$LOG_FILE" > "\${LOG_FILE}.tmp" 2>/dev/null && mv -f "\${LOG_FILE}.tmp" "$LOG_FILE" || true
fi
if [[ "$NON_BLOCKING" == "--non-blocking" ]]; then
  exit 0
fi
exit "$RC"
EOF
chmod 0755 /usr/local/sbin/afs-safe-git-pull.sh
ACTIONS+=("Guard git global & /usr/local/sbin/afs-safe-git-pull.sh terpasang")

# 5) Stagger config + Cgroup v2 throttle drop-ins
STAGGER_CONF="/etc/afs-anticrash/stagger.conf"
{
  echo "# Konfigurasi MyLight Anti-Crash Shield"
  echo "STEP_DELAY=\${STEP_DELAY}"
  echo "MIN_AVAIL_MB=\${MIN_FREE_MB}"
  echo "MAX_TEMP_MC=\${MAX_TEMP_MC}"
  echo "MAX_UNCLEAN_BOOTS=\${MAX_UNCLEAN}"
  echo ""
  echo "# Daftar service yang diaktifkan bertahap setelah SSH hidup:"
  for svc in "\${SERVICES[@]}"; do
    [[ -n "$svc" ]] && echo "$svc"
  done
} > "$STAGGER_CONF"
chmod 0644 "$STAGGER_CONF"

mem_limit_for() {
  case "$1" in
    mariadb.service|mysql.service|postgresql.service) echo "320M" ;;
    docker.service) echo "512M" ;;
    pool-anything.service|mylight-panel.service) echo "256M" ;;
    php*-fpm.service|rclone.service) echo "192M" ;;
    aikey-bridge.service|redis-server.service) echo "128M" ;;
    *) echo "256M" ;;
  esac
}

mem_high_for() {
  case "$1" in
    mariadb.service|mysql.service|postgresql.service) echo "256M" ;;
    docker.service) echo "410M" ;;
    pool-anything.service|mylight-panel.service) echo "205M" ;;
    php*-fpm.service|rclone.service) echo "154M" ;;
    aikey-bridge.service|redis-server.service) echo "102M" ;;
    *) echo "205M" ;;
  esac
}

CONFIGURED_SVCS=()
for svc in "\${SERVICES[@]}"; do
  [[ -n "$svc" ]] || continue
  if ! systemctl list-unit-files "$svc" --no-legend 2>/dev/null | grep -q "^\${svc}"; then
    continue
  fi
  if [[ "$svc" == *.service ]]; then
    MLIM="$(mem_limit_for "$svc")"
    MHIGH="$(mem_high_for "$svc")"
    DROPIN_DIR="/etc/systemd/system/\${svc}.d"
    mkdir -p "$DROPIN_DIR"
    cat > "\${DROPIN_DIR}/99-afs-anticrash.conf" <<EOF
[Unit]
After=ssh.service network-online.target

[Service]
TimeoutStartSec=60
KillMode=mixed
MemoryHigh=\${MHIGH}
MemoryMax=\${MLIM}
CPUQuota=200%
Environment=GIT_TERMINAL_PROMPT=0
Environment=GIT_HTTP_LOW_SPEED_LIMIT=1000
Environment=GIT_HTTP_LOW_SPEED_TIME=15
EOF
    chmod 0644 "\${DROPIN_DIR}/99-afs-anticrash.conf"
  fi
  systemctl disable "$svc" >/dev/null 2>&1 || true
  CONFIGURED_SVCS+=("$svc")
done
ACTIONS+=("Cgroup v2 throttle (MemoryHigh/MemoryMax/CPUQuota=200%) & stagger diterapkan pada \${#CONFIGURED_SVCS[@]} service")

# 6) Boot-loop Auto Safe Mode
cat > /usr/local/sbin/afs-boot-guard.sh <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
STATE_DIR="/var/lib/afs-anticrash"
COUNTER="\${STATE_DIR}/unclean_boots"
SAFE_FLAG="\${STATE_DIR}/SAFE_MODE_ACTIVE"
LOG="/var/log/afs-anticrash.log"
CONF="/etc/afs-anticrash/stagger.conf"
MAX_UNCLEAN=3
if [[ -f "$CONF" ]]; then
  val="$(grep -E '^MAX_UNCLEAN_BOOTS=' "$CONF" | head -n1 | cut -d= -f2- || true)"
  [[ "$val" =~ ^[0-9]+$ ]] && MAX_UNCLEAN="$val"
fi
mkdir -p "$STATE_DIR"
CUR=0
if [[ -f "$COUNTER" ]]; then
  raw="$(tr -dc '0-9' < "$COUNTER")"
  [[ -n "$raw" ]] && CUR="$raw"
fi
NEXT=$((CUR + 1))
echo "$NEXT" > "$COUNTER"
echo "[$(date -Is)] boot-guard: unclean_boots=\${NEXT}/\${MAX_UNCLEAN}" >> "$LOG"
if [[ "$NEXT" -ge "$MAX_UNCLEAN" ]]; then
  touch "$SAFE_FLAG"
  echo "[$(date -Is)] boot-guard: AUTO SAFE MODE DIAKTIFKAN (gagal boot \${NEXT}x berturut-turut)" >> "$LOG"
fi
EOF
chmod 0755 /usr/local/sbin/afs-boot-guard.sh

cat > /etc/systemd/system/afs-boot-guard.service <<'EOF'
[Unit]
Description=MyLight Anti-Crash Boot Counter Guard
After=local-fs.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/afs-boot-guard.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

cat > /usr/local/sbin/afs-boot-healthy.sh <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
STATE_DIR="/var/lib/afs-anticrash"
COUNTER="\${STATE_DIR}/unclean_boots"
LOG="/var/log/afs-anticrash.log"
mkdir -p "$STATE_DIR"
if systemctl is-active --quiet ssh.service || systemctl is-active --quiet sshd.service; then
  echo "0" > "$COUNTER"
  echo "[$(date -Is)] boot-healthy: SSH aktif & mesin sehat, unclean_boots direset ke 0" >> "$LOG"
fi
EOF
chmod 0755 /usr/local/sbin/afs-boot-healthy.sh

cat > /etc/systemd/system/afs-boot-healthy.service <<'EOF'
[Unit]
Description=MyLight Anti-Crash Mark Boot Healthy

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/afs-boot-healthy.sh
EOF

cat > /etc/systemd/system/afs-boot-healthy.timer <<'EOF'
[Unit]
Description=Mark boot healthy 90s after boot

[Timer]
OnBootSec=90s
Unit=afs-boot-healthy.service

[Install]
WantedBy=timers.target
EOF

# 7) Staggered Boot Orchestrator
cat > /usr/local/sbin/afs-staggered-boot.sh <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
CONF="/etc/afs-anticrash/stagger.conf"
SAFE_FLAG="/var/lib/afs-anticrash/SAFE_MODE_ACTIVE"
LOG="/var/log/afs-anticrash.log"

if [[ -f "$SAFE_FLAG" ]]; then
  echo "[$(date -Is)] staggered-boot: SAFE_MODE_ACTIVE terdeteksi! Melewati service berat agar SSH tetap aman." >> "$LOG"
  exit 0
fi

STEP_DELAY=5
MIN_AVAIL_MB=150
MAX_TEMP_MC=83000
SVCS=()
if [[ -f "$CONF" ]]; then
  while IFS= read -r line; do
    line="$(echo "$line" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    [[ -z "$line" || "$line" == \\#* ]] && continue
    case "$line" in
      STEP_DELAY=*) STEP_DELAY="\${line#*=}" ;;
      MIN_AVAIL_MB=*) MIN_AVAIL_MB="\${line#*=}" ;;
      MAX_TEMP_MC=*) MAX_TEMP_MC="\${line#*=}" ;;
      MAX_UNCLEAN_BOOTS=*) ;;
      *.service|*.socket) SVCS+=("$line") ;;
    esac
  done < "$CONF"
fi

echo "[$(date -Is)] staggered-boot: memulai \${#SVCS[@]} service (jeda \${STEP_DELAY}s, min RAM \${MIN_AVAIL_MB}MB)" >> "$LOG"
for svc in "\${SVCS[@]}"; do
  MEM_AVAIL="$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 9999)"
  if [[ "$MEM_AVAIL" -lt "$MIN_AVAIL_MB" ]]; then
    echo "[$(date -Is)] staggered-boot: SKIP $svc (MemAvailable \${MEM_AVAIL}MB < \${MIN_AVAIL_MB}MB)" >> "$LOG"
    continue
  fi
  TEMP_MC="$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || echo 0)"
  if [[ "$TEMP_MC" =~ ^[0-9]+$ && "$TEMP_MC" -gt "$MAX_TEMP_MC" ]]; then
    echo "[$(date -Is)] staggered-boot: DELAY $svc (suhu \${TEMP_MC}mC > \${MAX_TEMP_MC}mC)" >> "$LOG"
    sleep 10
  fi
  if systemctl is-active --quiet "$svc"; then
    echo "[$(date -Is)] staggered-boot: $svc sudah aktif" >> "$LOG"
    continue
  fi
  if systemctl start "$svc" >>"$LOG" 2>&1; then
    echo "[$(date -Is)] staggered-boot: OK $svc (MemAvailable \${MEM_AVAIL}MB)" >> "$LOG"
  else
    echo "[$(date -Is)] staggered-boot: WARN gagal start $svc (rc=$?)" >> "$LOG"
  fi
  sleep "$STEP_DELAY"
done
echo "[$(date -Is)] staggered-boot: selesai" >> "$LOG"
EOF
chmod 0755 /usr/local/sbin/afs-staggered-boot.sh

cat > /etc/systemd/system/afs-staggered-boot.service <<'EOF'
[Unit]
Description=MyLight Anti-Crash Staggered Service Starter
After=ssh.service network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/afs-staggered-boot.sh
TimeoutStartSec=300
EOF

cat > /etc/systemd/system/afs-staggered-boot.timer <<EOF
[Unit]
Description=Start heavy services staggered \${BOOT_DELAY}s after boot

[Timer]
OnBootSec=\${BOOT_DELAY}s
Unit=afs-staggered-boot.service

[Install]
WantedBy=timers.target
EOF

# 8) Live Resource Circuit Breaker (pure-bash /proc reads, < 1 MB RAM)
THRASH_MEM_MB=$((MIN_FREE_MB + 130))
cat > /etc/afs-anticrash/guard.conf <<EOF
CHECK_INTERVAL=5
MIN_FREE_MB=\${MIN_FREE_MB}
THRASH_MEM_MB=\${THRASH_MEM_MB}
MAX_TEMP_MC=\${MAX_TEMP_MC}
MAX_LOAD_INT=\${MAX_LOAD_INT}
MAX_DISK_PCT=\${MAX_DISK_PCT}
EOF
chmod 0644 /etc/afs-anticrash/guard.conf

cat > /usr/local/sbin/afs-health-guard.sh <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
CONF="/etc/afs-anticrash/guard.conf"
STAGGER_CONF="/etc/afs-anticrash/stagger.conf"
STATE_DIR="/var/lib/afs-anticrash"
CUT_FILE="\${STATE_DIR}/cut_count"
LOG="/var/log/afs-anticrash.log"
mkdir -p "$STATE_DIR"
[[ -f "$CUT_FILE" ]] || echo "0" > "$CUT_FILE"

CHECK_INTERVAL=5
MIN_FREE_MB=150
THRASH_MEM_MB=280
MAX_TEMP_MC=83000
MAX_LOAD_INT=6
MAX_DISK_PCT=95

if [[ -f "$CONF" ]]; then
  while IFS='=' read -r k v; do
    case "$k" in
      CHECK_INTERVAL) [[ "$v" =~ ^[0-9]+$ ]] && CHECK_INTERVAL="$v" ;;
      MIN_FREE_MB) [[ "$v" =~ ^[0-9]+$ ]] && MIN_FREE_MB="$v" ;;
      THRASH_MEM_MB) [[ "$v" =~ ^[0-9]+$ ]] && THRASH_MEM_MB="$v" ;;
      MAX_TEMP_MC) [[ "$v" =~ ^[0-9]+$ ]] && MAX_TEMP_MC="$v" ;;
      MAX_LOAD_INT) [[ "$v" =~ ^[0-9]+$ ]] && MAX_LOAD_INT="$v" ;;
      MAX_DISK_PCT) [[ "$v" =~ ^[0-9]+$ ]] && MAX_DISK_PCT="$v" ;;
    esac
  done < "$CONF"
fi

log_event() {
  printf '[%s] health-guard: %s\\n' "$(date -Is)" "$1" >> "$LOG"
  # Auto-trim log > 256 KB agar ramah eMMC/SD card & /var/log ZRAM
  if [[ -f "$LOG" ]] && [[ "$(wc -c < "$LOG" 2>/dev/null || echo 0)" -gt 262144 ]]; then
    tail -n 200 "$LOG" > "\${LOG}.tmp" 2>/dev/null && mv -f "\${LOG}.tmp" "$LOG" || true
  fi
}

bump_cut() {
  local c=0
  [[ -f "$CUT_FILE" ]] && c="$(<"$CUT_FILE")"
  [[ "$c" =~ ^[0-9]+$ ]] || c=0
  echo "$((c + 1))" > "$CUT_FILE"
}

read_mem_avail_mb() {
  local k v _u
  MEM_AVAIL_MB=9999
  while read -r k v _u; do
    if [[ "$k" == "MemAvailable:" ]]; then
      MEM_AVAIL_MB=$((v / 1024))
      return
    fi
  done < /proc/meminfo
}

read_temp_mc() {
  TEMP_MC=0
  if [[ -r /sys/class/thermal/thermal_zone0/temp ]]; then
    read -r TEMP_MC < /sys/class/thermal/thermal_zone0/temp || TEMP_MC=0
  fi
  [[ "$TEMP_MC" =~ ^[0-9]+$ ]] || TEMP_MC=0
}

read_load_int() {
  local l1="" _rest=""
  LOAD_INT=0
  if [[ -r /proc/loadavg ]]; then
    read -r l1 _rest < /proc/loadavg || l1="0.00"
    LOAD_INT="\${l1%%.*}"
  fi
  [[ "$LOAD_INT" =~ ^[0-9]+$ ]] || LOAD_INT=0
}

cut_heaviest_service() {
  local reason="$1"
  local best_svc=""
  local best_mem=0
  local line=""
  local candidates=("docker.service" "containerd.service")
  if [[ -f "$STAGGER_CONF" ]]; then
    while IFS= read -r line; do
      line="\${line#"\${line%%[![:space:]]*}"}"
      line="\${line%"\${line##*[![:space:]]}"}"
      [[ -z "$line" || "$line" == \\#* || "$line" == *=* ]] && continue
      [[ "$line" == *.service ]] && candidates+=("$line")
    done < "$STAGGER_CONF"
  fi

  local svc m
  for svc in "\${candidates[@]}"; do
    case "$svc" in
      ssh.service|sshd.service|NetworkManager.service|tailscaled.service|chrony.service|rsyslog.service|systemd-journald.service|afs-health-guard.service)
        continue
        ;;
    esac
    if systemctl is-active --quiet "$svc" 2>/dev/null; then
      m="$(systemctl show -p MemoryCurrent --value "$svc" 2>/dev/null || echo 0)"
      [[ "$m" =~ ^[0-9]+$ ]] || m=0
      if [[ "$m" -gt "$best_mem" ]]; then
        best_mem="$m"
        best_svc="$svc"
      fi
    fi
  done

  if [[ -n "$best_svc" ]]; then
    local best_mb=$((best_mem / 1048576))
    systemctl stop "$best_svc" >/dev/null 2>&1 || true
    bump_cut
    log_event "AUTO-CUT service=\${best_svc} (\${best_mb}MB) reason=\${reason}"
    return 0
  fi

  local pid comm rss
  while read -r pid rss comm; do
    [[ -n "$pid" && "$pid" -gt 1 ]] || continue
    case "$comm" in
      systemd|sshd|NetworkManager|tailscaled|chronyd|rsyslogd|systemd-journal|bash|afs-health-guar)
        continue
        ;;
      node|npm|git|git-remote-http|cc1|cc1plus|cargo|rustc|python3|dockerd|mariadbd)
        kill -TERM "$pid" 2>/dev/null || true
        sleep 2
        kill -KILL "$pid" 2>/dev/null || true
        bump_cut
        log_event "AUTO-CUT pid=\${pid} comm=\${comm} (\${rss}KB) reason=\${reason}"
        return 0
        ;;
    esac
  done < <(ps -eo pid=,rss=,comm= --sort=-rss 2>/dev/null | head -n 15)
  log_event "WARN tidak ada target non-inti untuk dipotong (reason=\${reason})"
  return 1
}

disk_check_if_needed() {
  local pct=""
  pct="$(df -P / 2>/dev/null | awk 'NR==2{gsub("%","",$5); print $5}')"
  [[ "$pct" =~ ^[0-9]+$ ]] || return 0
  if [[ "$pct" -ge "$MAX_DISK_PCT" ]]; then
    rm -f -- /var/cache/apt/archives/*.deb 2>/dev/null || true
    journalctl --vacuum-size=20M >/dev/null 2>&1 || true
    log_event "DISK-GUARD membersihkan cache APT & journal (pemakaian awal \${pct}%)"
  fi
}

ram_hits=0
temp_hits=0
thrash_hits=0
tick=0
log_event "START interval=\${CHECK_INTERVAL}s min_free=\${MIN_FREE_MB}MB max_temp=\${MAX_TEMP_MC}mC max_load=\${MAX_LOAD_INT}"

while true; do
  read_mem_avail_mb
  read_temp_mc
  read_load_int

  if [[ "$MEM_AVAIL_MB" -lt "$MIN_FREE_MB" ]]; then
    ram_hits=$((ram_hits + 1))
    if [[ "$ram_hits" -ge 2 ]]; then
      cut_heaviest_service "RAM_KRITIS_\${MEM_AVAIL_MB}MB"
      ram_hits=0
    fi
  else
    ram_hits=0
  fi

  if [[ "$TEMP_MC" -ge "$MAX_TEMP_MC" ]]; then
    temp_hits=$((temp_hits + 1))
    if [[ "$temp_hits" -ge 2 ]]; then
      cut_heaviest_service "SUHU_TINGGI_$((TEMP_MC / 1000))C"
      temp_hits=0
    fi
  else
    temp_hits=0
  fi

  if [[ "$LOAD_INT" -ge "$MAX_LOAD_INT" && "$MEM_AVAIL_MB" -lt "$THRASH_MEM_MB" ]]; then
    thrash_hits=$((thrash_hits + 1))
    if [[ "$thrash_hits" -ge 3 ]]; then
      cut_heaviest_service "CPU_THRASH_L\${LOAD_INT}_M\${MEM_AVAIL_MB}MB"
      thrash_hits=0
    fi
  else
    thrash_hits=0
  fi

  tick=$((tick + 1))
  if [[ "$tick" -ge 12 ]]; then
    disk_check_if_needed
    tick=0
  fi

  sleep "$CHECK_INTERVAL"
done
EOF
chmod 0755 /usr/local/sbin/afs-health-guard.sh

cat > /etc/systemd/system/afs-health-guard.service <<'EOF'
[Unit]
Description=MyLight Anti-Crash Live Resource Circuit Breaker
After=local-fs.target

[Service]
Type=simple
ExecStart=/usr/local/sbin/afs-health-guard.sh
Restart=always
RestartSec=3
Nice=-10
OOMScoreAdjust=-950
MemoryMax=24M
CPUQuota=5%

[Install]
WantedBy=multi-user.target
EOF

# 9) CLI helper
cat > /usr/local/sbin/afs-anticrash-ctl.sh <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
CMD="\${1:-status}"
STATE_DIR="/var/lib/afs-anticrash"
case "$CMD" in
  status)
    echo "safe_mode=$( [[ -f "\${STATE_DIR}/SAFE_MODE_ACTIVE" ]] && echo yes || echo no )"
    echo "unclean_boots=$(cat "\${STATE_DIR}/unclean_boots" 2>/dev/null || echo 0)"
    echo "cut_count=$(cat "\${STATE_DIR}/cut_count" 2>/dev/null || echo 0)"
    echo "health_guard=$(systemctl is-active afs-health-guard.service 2>/dev/null || echo inactive)"
    tail -n 20 /var/log/afs-anticrash.log 2>/dev/null || true
    ;;
  reset-safe-mode)
    rm -f "\${STATE_DIR}/SAFE_MODE_ACTIVE"
    echo "0" > "\${STATE_DIR}/unclean_boots"
    echo "[$(date -Is)] manual: SAFE_MODE direset" >> /var/log/afs-anticrash.log
    echo "OK: Safe Mode direset."
    ;;
  run-now)
    exec /usr/local/sbin/afs-staggered-boot.sh
    ;;
  *)
    echo "Penggunaan: afs-anticrash-ctl.sh {status|reset-safe-mode|run-now}"
    exit 1
    ;;
esac
EOF
chmod 0755 /usr/local/sbin/afs-anticrash-ctl.sh

systemctl daemon-reload
systemctl enable afs-boot-guard.service afs-boot-healthy.timer afs-staggered-boot.timer afs-health-guard.service >/dev/null 2>&1
systemctl restart afs-health-guard.service >/dev/null 2>&1 || true
systemctl start afs-boot-healthy.timer afs-staggered-boot.timer >/dev/null 2>&1 || true
echo "0" > /var/lib/afs-anticrash/unclean_boots
rm -f /var/lib/afs-anticrash/SAFE_MODE_ACTIVE
echo "[$(date -Is)] install: MyLight Anti-Crash Shield terpasang (boot_delay=\${BOOT_DELAY}s, step_delay=\${STEP_DELAY}s, services=\${#CONFIGURED_SVCS[@]})" >> /var/log/afs-anticrash.log
ACTIONS+=("Live Circuit Breaker aktif: afs-health-guard.service (MemoryMax=24M, CPUQuota=5%, OOMScoreAdjust=-950)")
ACTIONS+=("Timer aktif: afs-boot-guard.service, afs-boot-healthy.timer (90s), afs-staggered-boot.timer (\${BOOT_DELAY}s)")

ACT_STR="$(printf '%s\\n' "\${ACTIONS[@]}")"
SVC_STR="$(printf '%s\\n' "\${CONFIGURED_SVCS[@]:-}")"
export ACT_STR SVC_STR
python3 - <<'PYEOF'
import json, os
print("___ML_AC_START___")
print(json.dumps({
    "ok": True,
    "actions": [a for a in os.environ.get("ACT_STR", "").splitlines() if a.strip()],
    "staggerServices": [s for s in os.environ.get("SVC_STR", "").splitlines() if s.strip()],
    "message": "Anti-Crash Shield berhasil dipasang dan aktif.",
}))
print("___ML_AC_END___")
PYEOF
`;

const RESET_SCRIPT = `set -euo pipefail
mkdir -p /var/lib/afs-anticrash
rm -f /var/lib/afs-anticrash/SAFE_MODE_ACTIVE
echo "0" > /var/lib/afs-anticrash/unclean_boots
echo "[$(date -Is)] mylight: SAFE_MODE direset dan unclean_boots=0" >> /var/log/afs-anticrash.log
printf '___ML_AC_START___\\n{"ok":true,"message":"Auto Safe Mode berhasil direset (unclean_boots=0)."}\\n___ML_AC_END___\\n'
`;

const UNINSTALL_SCRIPT = `set -uo pipefail
RESTORE="$1"
STAGGER_CONF="/etc/afs-anticrash/stagger.conf"
RESTORED=()

systemctl disable --now afs-health-guard.service afs-boot-guard.service afs-boot-healthy.timer afs-staggered-boot.timer >/dev/null 2>&1 || true

if [[ -f "$STAGGER_CONF" ]]; then
  while IFS= read -r line; do
    line="$(echo "$line" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    [[ -z "$line" || "$line" == \\#* || "$line" == *=* ]] && continue
    if [[ "$line" == *.service || "$line" == *.socket ]]; then
      rm -f "/etc/systemd/system/\${line}.d/99-afs-anticrash.conf"
      rmdir "/etc/systemd/system/\${line}.d" 2>/dev/null || true
      if [[ "$RESTORE" == "1" ]]; then
        systemctl enable "$line" >/dev/null 2>&1 && RESTORED+=("$line") || true
      fi
    fi
  done < "$STAGGER_CONF"
fi

rm -f /etc/systemd/system/afs-health-guard.service \\
      /etc/systemd/system/afs-boot-guard.service \\
      /etc/systemd/system/afs-boot-healthy.service \\
      /etc/systemd/system/afs-boot-healthy.timer \\
      /etc/systemd/system/afs-staggered-boot.service \\
      /etc/systemd/system/afs-staggered-boot.timer \\
      /etc/systemd/system/ssh.service.d/99-afs-oom-protect.conf \\
      /etc/sysctl.d/99-afs-anticrash.conf \\
      /etc/profile.d/afs-git-guard.sh \\
      /usr/local/sbin/afs-health-guard.sh \\
      /usr/local/sbin/afs-boot-guard.sh \\
      /usr/local/sbin/afs-boot-healthy.sh \\
      /usr/local/sbin/afs-staggered-boot.sh \\
      /usr/local/sbin/afs-safe-git-pull.sh \\
      /usr/local/sbin/afs-anticrash-ctl.sh
rm -rf /etc/afs-anticrash /var/lib/afs-anticrash
systemctl daemon-reload >/dev/null 2>&1 || true

REST_STR="$(printf '%s\\n' "\${RESTORED[@]:-}")"
export REST_STR
python3 - <<'PYEOF'
import json, os
print("___ML_AC_START___")
print(json.dumps({
    "ok": True,
    "restored": [s for s in os.environ.get("REST_STR", "").splitlines() if s.strip()],
    "message": "Anti-Crash Shield telah dicopot.",
}))
print("___ML_AC_END___")
PYEOF
`;

const STATUS_CACHE_TTL_MS = 60_000;
const statusCache = new Map<string, { expiresAt: number; data: AntiCrashShieldStatus }>();
const statusInFlight = new Map<string, Promise<AntiCrashShieldStatus>>();

export function invalidateAntiCrashCache(deviceId: string): void {
  statusCache.delete(deviceId);
}

export async function getAntiCrashStatus(
  deviceId: string,
  force = false
): Promise<AntiCrashShieldStatus> {
  const now = Date.now();
  if (!force) {
    const cached = statusCache.get(deviceId);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }
    const existing = statusInFlight.get(deviceId);
    if (existing) return existing;
  }

  const p = fetchAntiCrashStatusUncached(deviceId)
    .then((data) => {
      statusCache.set(deviceId, { expiresAt: Date.now() + STATUS_CACHE_TTL_MS, data });
      return data;
    })
    .finally(() => {
      statusInFlight.delete(deviceId);
    });
  if (!force) {
    statusInFlight.set(deviceId, p);
  }
  return p;
}

async function fetchAntiCrashStatusUncached(deviceId: string): Promise<AntiCrashShieldStatus> {
  const res = await runBashScript(deviceId, STATUS_SCRIPT, [], 20000);
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `Gagal memeriksa status Anti-Crash Shield (exit ${res.code})`);
  }
  const data = extractJsonBlock(res.stdout);
  if (data.supported === false) {
    return {
      supported: false,
      installed: false,
      needsUpgrade: false,
      safeModeActive: false,
      uncleanBoots: 0,
      cutCount: 0,
      healthGuardActive: 'inactive',
      healthGuardMemKb: null,
      staggerTimerEnabled: 'disabled',
      healthyTimerEnabled: 'disabled',
      bootGuardEnabled: 'disabled',
      sshOomProtected: false,
      kernelPanic: '0',
      staggerServices: [],
      detectedHeavyServices: [],
      thresholds: {
        bootDelaySec: 25,
        stepDelaySec: 5,
        minFreeMb: 150,
        maxTempC: 83,
        maxLoadInt: 6,
        maxDiskPct: 95,
        maxUncleanBoots: 3,
      },
      memTotalMb: null,
      memAvailMb: null,
      tempC: null,
      diskUsedPct: null,
      recommendation: buildRecommendation({
        supported: false,
        installed: false,
        needsUpgrade: false,
        safeModeActive: false,
        uncleanBoots: 0,
        memTotalMb: null,
        detectedHeavyServices: [],
      }),
      logTail: '',
    };
  }

  const detectedHeavyServices = Array.isArray(data.detectedHeavyServices)
    ? (data.detectedHeavyServices as AntiCrashServiceCandidate[])
    : [];
  const statusBase = {
    supported: true,
    installed: Boolean(data.installed),
    needsUpgrade: Boolean(data.needsUpgrade),
    safeModeActive: Boolean(data.safeModeActive),
    uncleanBoots: Number(data.uncleanBoots ?? 0),
    memTotalMb: typeof data.memTotalMb === 'number' ? data.memTotalMb : null,
    detectedHeavyServices,
  };

  return {
    ...statusBase,
    cutCount: Number(data.cutCount ?? 0),
    healthGuardActive: String(data.healthGuardActive || 'inactive'),
    healthGuardMemKb: typeof data.healthGuardMemKb === 'number' ? data.healthGuardMemKb : null,
    staggerTimerEnabled: String(data.staggerTimerEnabled || 'disabled'),
    healthyTimerEnabled: String(data.healthyTimerEnabled || 'disabled'),
    bootGuardEnabled: String(data.bootGuardEnabled || 'disabled'),
    sshOomProtected: Boolean(data.sshOomProtected),
    kernelPanic: String(data.kernelPanic || '0'),
    staggerServices: Array.isArray(data.staggerServices)
      ? data.staggerServices.map((s) => String(s))
      : [],
    thresholds: (data.thresholds as AntiCrashThresholds) || {
      bootDelaySec: 25,
      stepDelaySec: 5,
      minFreeMb: 150,
      maxTempC: 83,
      maxLoadInt: 6,
      maxDiskPct: 95,
      maxUncleanBoots: 3,
    },
    memAvailMb: typeof data.memAvailMb === 'number' ? data.memAvailMb : null,
    tempC: typeof data.tempC === 'number' ? data.tempC : null,
    diskUsedPct: typeof data.diskUsedPct === 'number' ? data.diskUsedPct : null,
    recommendation: buildRecommendation(statusBase),
    logTail: String(data.logTail || ''),
  };
}

export async function installAntiCrashShield(
  deviceId: string,
  options: AntiCrashInstallOptions = {}
): Promise<{
  ok: true;
  actions: string[];
  staggerServices: string[];
  message: string;
  status: AntiCrashShieldStatus;
}> {
  let serviceList: string[];
  if (Array.isArray(options.staggeredServices) && options.staggeredServices.length > 0) {
    serviceList = options.staggeredServices.map((s) => validateAntiCrashService(s));
  } else {
    const current = await getAntiCrashStatus(deviceId);
    if (!current.supported) {
      throw new Error('Target tidak mendukung systemd Anti-Crash Shield.');
    }
    if (current.staggerServices.length > 0) {
      serviceList = current.staggerServices.filter((s) => !CORE_PROTECTED_SERVICES.has(s));
    } else {
      serviceList = current.detectedHeavyServices
        .filter((c) => (c.enabled || c.active) && !OPTIONAL_DEFAULT_SKIP.has(c.unit))
        .map((c) => c.unit);
    }
  }

  const bootDelay = clampInt(options.bootDelaySec, 25, 10, 180);
  const stepDelay = clampInt(options.stepDelaySec, 5, 1, 30);
  const minFreeMb = clampInt(options.minFreeMb, 150, 64, 1024);
  const maxTempMc = clampInt(options.maxTempC, 83, 65, 100) * 1000;
  const maxLoadInt = clampInt(options.maxLoadInt, 6, 2, 32);
  const maxDiskPct = clampInt(options.maxDiskPct, 95, 75, 99);
  const maxUnclean = clampInt(options.maxUncleanBoots, 3, 2, 10);

  const res = await runBashScript(
    deviceId,
    INSTALL_SCRIPT,
    [
      String(bootDelay),
      String(stepDelay),
      String(minFreeMb),
      String(maxTempMc),
      String(maxLoadInt),
      String(maxDiskPct),
      String(maxUnclean),
      ...serviceList,
    ],
    60000
  );
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `Gagal memasang Anti-Crash Shield (exit ${res.code})`);
  }
  const parsed = extractJsonBlock(res.stdout);
  invalidateAntiCrashCache(deviceId);
  const status = await getAntiCrashStatus(deviceId, true);
  return {
    ok: true,
    actions: Array.isArray(parsed.actions) ? parsed.actions.map((a) => String(a)) : [],
    staggerServices: Array.isArray(parsed.staggerServices)
      ? parsed.staggerServices.map((s) => String(s))
      : [],
    message: String(parsed.message || 'Anti-Crash Shield berhasil dipasang dan aktif.'),
    status,
  };
}

export async function resetAntiCrashSafeMode(
  deviceId: string
): Promise<{ ok: true; message: string; status: AntiCrashShieldStatus }> {
  const res = await runBashScript(deviceId, RESET_SCRIPT, [], 20000);
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `Gagal mereset Safe Mode (exit ${res.code})`);
  }
  const parsed = extractJsonBlock(res.stdout);
  invalidateAntiCrashCache(deviceId);
  const status = await getAntiCrashStatus(deviceId, true);
  return {
    ok: true,
    message: String(parsed.message || 'Auto Safe Mode berhasil direset.'),
    status,
  };
}

export async function uninstallAntiCrashShield(
  deviceId: string,
  restoreServices = true
): Promise<{ ok: true; restored: string[]; message: string; status: AntiCrashShieldStatus }> {
  const res = await runBashScript(deviceId, UNINSTALL_SCRIPT, [restoreServices ? '1' : '0'], 45000);
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `Gagal mencopot Anti-Crash Shield (exit ${res.code})`);
  }
  const parsed = extractJsonBlock(res.stdout);
  invalidateAntiCrashCache(deviceId);
  const status = await getAntiCrashStatus(deviceId, true);
  return {
    ok: true,
    restored: Array.isArray(parsed.restored) ? parsed.restored.map((s) => String(s)) : [],
    message: String(parsed.message || 'Anti-Crash Shield telah dicopot.'),
    status,
  };
}
