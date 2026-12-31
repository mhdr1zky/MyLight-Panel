#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
#  MyLight Panel — Script Installer Otomatis untuk Server / VPS / STB Linux
#  Mendukung: Debian, Ubuntu, Armbian, Raspberry Pi OS (amd64 / arm64 / armhf)
#
#  Pemakaian 1 baris (otomatis clone dari GitHub):
#    curl -fsSL https://raw.githubusercontent.com/mhdr1zky/MyLight-Panel/main/deploy/install-server.sh | sudo bash
#
#  Pemakaian dari folder hasil git clone:
#    sudo bash deploy/install-server.sh
#
#  Opsi:
#    --prebuilt   Lewati build (jika server/dist & client/dist sudah disiapkan dari PC)
# ==============================================================================

REPO_URL="${MYLIGHT_REPO_URL:-https://github.com/mhdr1zky/MyLight-Panel.git}"
APP_DIR="${MYLIGHT_APP_DIR:-/opt/mylight-panel}"
SERVICE_NAME="mylight-panel.service"
PREBUILT=0

for arg in "$@"; do
  case "$arg" in
    --prebuilt) PREBUILT=1 ;;
    *) ;;
  esac
done

# Helper input yang tetap bekerja walau dijalankan lewat "curl ... | sudo bash"
ask() {
  local prompt="$1"
  local default_val="$2"
  local answer=""
  if [ -t 0 ]; then
    read -r -p "$prompt" answer || true
  elif [ -r /dev/tty ]; then
    read -r -p "$prompt" answer </dev/tty || true
  fi
  if [ -z "$answer" ]; then
    echo "$default_val"
  else
    echo "$answer"
  fi
}

gen_password() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 12 | tr -d '/+=' | head -c 14
  else
    tr -dc 'A-Za-z0-9' </dev/urandom | head -c 14
  fi
}

echo ""
echo "================================================================"
echo "   MyLight Panel — Installer Otomatis Server / VPS / STB"
echo "================================================================"
echo ""

# 1. Wajib root
if [ "$(id -u)" -ne 0 ]; then
  echo "[!] Jalankan script ini sebagai root / sudo." >&2
  echo "    Contoh: sudo bash deploy/install-server.sh" >&2
  exit 1
fi

# 2. Pastikan OS berbasis Debian/Ubuntu/Armbian
if ! command -v apt-get >/dev/null 2>&1; then
  echo "[!] Script otomatis ini saat ini mendukung Linux berbasis Debian/Ubuntu/Armbian (apt)." >&2
  exit 1
fi

# 3. Pasang tool dasar jika belum ada
echo ">>> [1/6] Memeriksa paket sistem (curl, git, ca-certificates)..."
MISSING_PKGS=()
command -v curl >/dev/null 2>&1 || MISSING_PKGS+=(curl)
command -v git >/dev/null 2>&1 || MISSING_PKGS+=(git)
command -v openssl >/dev/null 2>&1 || MISSING_PKGS+=(openssl)
dpkg -s ca-certificates >/dev/null 2>&1 || MISSING_PKGS+=(ca-certificates)
if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  apt-get update -y
  apt-get install -y "${MISSING_PKGS[@]}"
fi

# 4. Pasang Node.js 20 LTS otomatis jika belum ada atau < 18
echo ">>> [2/6] Memeriksa Node.js (minimal v18+)..."
NEED_NODE=0
if ! command -v node >/dev/null 2>&1; then
  NEED_NODE=1
else
  NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [ "$NODE_MAJOR" -lt 18 ]; then
    echo "    Node.js lama terdeteksi ($(node -v)), akan diperbarui ke Node.js 20 LTS..."
    NEED_NODE=1
  else
    echo "    OK: Node.js $(node -v) sudah terpasang."
  fi
fi

if [ "$NEED_NODE" -eq 1 ]; then
  echo "    Memasang Node.js 20 LTS via NodeSource..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
  echo "    OK: Node.js $(node -v) terpasang."
fi

NODE_BIN="$(command -v node)"

# 5. Siapkan source code di /opt/mylight-panel
echo ">>> [3/6] Menyiapkan file aplikasi di ${APP_DIR}..."
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
LOCAL_REPO=""
if [ -n "$SCRIPT_SOURCE" ] && [ -f "$SCRIPT_SOURCE" ]; then
  CANDIDATE="$(cd "$(dirname "$SCRIPT_SOURCE")/.." && pwd)"
  if [ -f "${CANDIDATE}/package.json" ] && [ -d "${CANDIDATE}/server" ] && [ -d "${CANDIDATE}/client" ]; then
    LOCAL_REPO="$CANDIDATE"
  fi
fi

if [ -n "$LOCAL_REPO" ]; then
  if [ "$LOCAL_REPO" != "$APP_DIR" ]; then
    echo "    Menyalin dari ${LOCAL_REPO} ke ${APP_DIR}..."
    mkdir -p "$APP_DIR"
    if command -v rsync >/dev/null 2>&1; then
      rsync -a --exclude 'node_modules' --exclude 'server/data' --exclude '.env' "${LOCAL_REPO}/" "${APP_DIR}/"
    else
      # Fallback tanpa rsync (tetap jaga .env & server/data)
      BACKUP_TMP="$(mktemp -d)"
      [ -f "${APP_DIR}/.env" ] && cp -a "${APP_DIR}/.env" "${BACKUP_TMP}/.env"
      [ -d "${APP_DIR}/server/data" ] && cp -a "${APP_DIR}/server/data" "${BACKUP_TMP}/data"
      cp -a "${LOCAL_REPO}/." "${APP_DIR}/"
      [ -f "${BACKUP_TMP}/.env" ] && cp -a "${BACKUP_TMP}/.env" "${APP_DIR}/.env"
      [ -d "${BACKUP_TMP}/data" ] && mkdir -p "${APP_DIR}/server" && cp -a "${BACKUP_TMP}/data" "${APP_DIR}/server/data"
      rm -rf "$BACKUP_TMP"
    fi
  fi
elif [ -d "${APP_DIR}/.git" ]; then
  echo "    Memperbarui repo existing di ${APP_DIR}..."
  git -C "$APP_DIR" pull --ff-only
elif [ "$PREBUILT" -eq 1 ] && [ -f "${APP_DIR}/server/dist/index.js" ]; then
  echo "    Menggunakan file prebuilt di ${APP_DIR}."
else
  echo "    Meng-clone ${REPO_URL} ke ${APP_DIR}..."
  if [ -d "$APP_DIR" ] && [ "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]; then
    echo "[!] Folder ${APP_DIR} sudah ada dan tidak kosong (bukan repo git)." >&2
    echo "    Pindahkan/hapus dulu atau set MYLIGHT_APP_DIR ke folder lain." >&2
    exit 1
  fi
  git clone --depth=1 "$REPO_URL" "$APP_DIR"
fi

# 6. Install dependensi & build
echo ">>> [4/6] Memasang dependensi & mem-build aplikasi..."
cd "$APP_DIR"

TOTAL_RAM_MB=0
if [ -r /proc/meminfo ]; then
  TOTAL_RAM_MB="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
fi

if [ "$PREBUILT" -eq 1 ] && [ -f "${APP_DIR}/server/dist/index.js" ] && [ -d "${APP_DIR}/client/dist" ]; then
  echo "    Mode prebuilt aktif: hanya memasang paket produksi server..."
  npm --prefix "${APP_DIR}/server" install --omit=dev --no-audit --no-fund
else
  echo "    Memasang paket root, server, dan client (mohon tunggu 1-3 menit)..."
  npm install --no-audit --no-fund
  npm --prefix server install --no-audit --no-fund
  npm --prefix client install --no-audit --no-fund

  echo "    Mem-build server & tampilan web..."
  if [ "$TOTAL_RAM_MB" -gt 0 ] && [ "$TOTAL_RAM_MB" -lt 1800 ]; then
    echo "    [Info] RAM terdeteksi ${TOTAL_RAM_MB} MB — memakai batas memori aman saat build."
    echo "           Jika build gagal kehabisan RAM, aktifkan swap atau gunakan deploy/install-prebuilt.sh."
    NODE_OPTIONS="--max-old-space-size=768" npm run build
  else
    npm run build
  fi
fi

# 7. Wizard konfigurasi .env (hanya jika belum ada atau ingin diatur ulang)
echo ">>> [5/6] Konfigurasi MyLight Panel..."
PANEL_PORT="4100"
PANEL_HOST="0.0.0.0"
PANEL_USER="admin"
PANEL_PASS=""
CREATED_ENV=0

if [ -f "${APP_DIR}/.env" ]; then
  echo "    File ${APP_DIR}/.env sudah ada — mempertahankan konfigurasi lama."
  PANEL_PORT="$(grep -E '^PORT=' "${APP_DIR}/.env" | tail -n1 | cut -d'=' -f2- | tr -d '[:space:]"'"'" || echo "4100")"
  PANEL_HOST="$(grep -E '^HOST=' "${APP_DIR}/.env" | tail -n1 | cut -d'=' -f2- | tr -d '[:space:]"'"'" || echo "0.0.0.0")"
  PANEL_USER="$(grep -E '^MYLIGHT_USER=' "${APP_DIR}/.env" | tail -n1 | cut -d'=' -f2- | tr -d '[:space:]"'"'" || echo "admin")"
else
  CREATED_ENV=1
  echo ""
  echo "  --- Pengaturan Awal (tekan Enter untuk memakai nilai default) ---"
  PANEL_PORT="$(ask "  1) Port dashboard [4100]: " "4100")"
  echo ""
  echo "  2) Mode akses:"
  echo "     [1] Langsung via IP LAN / IP Publik / Tailscale (http://IP:${PANEL_PORT})"
  echo "     [2] Hanya lokal / di belakang Nginx Reverse Proxy / Tailscale Serve (lebih aman)"
  ACCESS_MODE="$(ask "     Pilih (1/2) [1]: " "1")"
  if [ "$ACCESS_MODE" = "2" ]; then
    PANEL_HOST="127.0.0.1"
  else
    PANEL_HOST="0.0.0.0"
  fi
  echo ""
  PANEL_USER="$(ask "  3) Username login dashboard [admin]: " "admin")"
  DEFAULT_PASS="$(gen_password)"
  PANEL_PASS="$(ask "  4) Password login (kosongkan untuk acak otomatis): " "$DEFAULT_PASS")"
  echo ""
  LOW_RAM_DEFAULT="n"
  if [ "$TOTAL_RAM_MB" -gt 0 ] && [ "$TOTAL_RAM_MB" -lt 2048 ]; then
    LOW_RAM_DEFAULT="y"
  fi
  LOW_RAM="$(ask "  5) Aktifkan mode hemat RAM STB? (y/n) [${LOW_RAM_DEFAULT}]: " "$LOW_RAM_DEFAULT")"
  METRICS_MS="2500"
  if [ "$LOW_RAM" = "y" ] || [ "$LOW_RAM" = "Y" ]; then
    METRICS_MS="5000"
  fi

  cat > "${APP_DIR}/.env" <<EOF
PORT=${PANEL_PORT}
HOST=${PANEL_HOST}
MYLIGHT_USER=${PANEL_USER}
MYLIGHT_PASSWORD=${PANEL_PASS}
METRICS_INTERVAL_MS=${METRICS_MS}
DISABLE_DEPLOY_POLLER=0
DISABLE_BACKUP_SCHEDULER=0
DISABLE_WATCHDOG=0
EOF
  chmod 600 "${APP_DIR}/.env"
  echo "    [OK] Konfigurasi disimpan di ${APP_DIR}/.env"
fi

# Amankan folder data
mkdir -p "${APP_DIR}/server/data"
chmod 700 "${APP_DIR}/server/data"

# 8. Pasang & jalankan systemd service
echo ">>> [6/6] Memasang layanan otomatis (systemd)..."
cat > "/etc/systemd/system/${SERVICE_NAME}" <<EOF
[Unit]
Description=MyLight Panel - Multi-Server SSH/SFTP Dashboard
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}/server
EnvironmentFile=-${APP_DIR}/.env
ExecStart=${NODE_BIN} ${APP_DIR}/server/dist/index.js
Restart=always
RestartSec=5
MemoryMax=256M
NoNewPrivileges=true
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}"
systemctl restart "${SERVICE_NAME}"

# Buka port firewall UFW jika aktif & mode akses langsung
if [ "$PANEL_HOST" = "0.0.0.0" ] && command -v ufw >/dev/null 2>&1; then
  if ufw status 2>/dev/null | grep -qi "Status: active"; then
    echo ">>> Membuka port ${PANEL_PORT}/tcp di firewall UFW..."
    ufw allow "${PANEL_PORT}/tcp" >/dev/null 2>&1 || true
  fi
fi

# Deteksi IP untuk ringkasan
LOCAL_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
TS_IP=""
if command -v tailscale >/dev/null 2>&1; then
  TS_IP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
fi

echo ""
echo "================================================================"
echo "   INSTALASI MYLIGHT PANEL SELESAI!"
echo "================================================================"
echo ""
if [ "$PANEL_HOST" = "0.0.0.0" ]; then
  if [ -n "$LOCAL_IP" ]; then
    echo "  Buka di browser : http://${LOCAL_IP}:${PANEL_PORT}"
  fi
  if [ -n "$TS_IP" ]; then
    echo "  Via Tailscale   : http://${TS_IP}:${PANEL_PORT}"
  fi
else
  echo "  Berjalan lokal  : http://127.0.0.1:${PANEL_PORT}"
  echo "  (Hubungkan dengan Nginx Reverse Proxy / Tailscale Serve)"
  echo "  Contoh Nginx    : ${APP_DIR}/deploy/nginx-reverse-proxy.conf.example"
fi
echo "  Username        : ${PANEL_USER}"
if [ "$CREATED_ENV" -eq 1 ]; then
  echo "  Password        : ${PANEL_PASS}"
else
  echo "  Password        : (lihat di ${APP_DIR}/.env)"
fi
echo ""
echo "  Perintah berguna:"
echo "    Cek status    : sudo systemctl status mylight-panel"
echo "    Lihat log     : sudo journalctl -u mylight-panel -f"
echo "    Restart       : sudo systemctl restart mylight-panel"
echo "    Update        : sudo bash ${APP_DIR}/update.sh"
echo "    Uninstall     : sudo bash ${APP_DIR}/deploy/uninstall-server.sh"
echo "================================================================"
echo ""
