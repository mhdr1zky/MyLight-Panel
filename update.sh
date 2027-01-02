#!/usr/bin/env bash
set -euo pipefail

# Updater otomatis MyLight Panel (Desktop Linux/macOS maupun Server/STB systemd)
# Dilengkapi proteksi anti-OOM untuk STB RAM kecil (1-2 GB):
#   - Batas memori git pull & npm install
#   - Skip npm install jika package-lock.json tidak berubah
#   - Stop sementara mylight-panel.service agar RAM lega (otomatis start kembali via trap)
#   - Otomatis memakai rilis prebuilt GitHub jika RAM < 2200 MB (hemat RAM & cepat)
#   - Fallback build lokal memakai swap sementara otomatis + build bertahap dengan batas heap
#
# Opsi:
#   --prebuilt   Utamakan unduh paket prebuilt dari GitHub Releases (walau RAM besar)
#   --source     Paksa build ulang dari source code lokal (abaikan paket prebuilt)

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

MODE="auto"
for arg in "$@"; do
  case "$arg" in
    --prebuilt) MODE="prebuilt" ;;
    --source) MODE="source" ;;
    *) ;;
  esac
done

SERVICE_NAME="mylight-panel.service"
REPO_SLUG="${MYLIGHT_GITHUB_REPO:-mhdr1zky/MyLight-Panel}"
ASSET_NAME="mylight-panel-prebuilt.tar.gz"
CHECKSUM_NAME="mylight-panel-prebuilt.tar.gz.sha256"

HAS_SYSTEMD=0
if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q "^${SERVICE_NAME}"; then
  HAS_SYSTEMD=1
fi

TOTAL_RAM_MB=0
AVAIL_RAM_MB=0
SWAP_MB=0
if [ -r /proc/meminfo ]; then
  TOTAL_RAM_MB="$(awk '/^MemTotal:/ {print int($2/1024)}' /proc/meminfo)"
  AVAIL_RAM_MB="$(awk '/^MemAvailable:/ {print int($2/1024)}' /proc/meminfo)"
  SWAP_MB="$(awk '/^SwapTotal:/ {print int($2/1024)}' /proc/meminfo)"
fi

LOW_RAM=0
if [ "$TOTAL_RAM_MB" -gt 0 ] && [ "$TOTAL_RAM_MB" -lt 2200 ]; then
  LOW_RAM=1
fi

SERVICE_STOPPED=0
TEMP_SWAP_FILE=""
TMP_DIR=""

svc_cmd() {
  if [ "$(id -u)" -eq 0 ]; then
    systemctl "$@"
  else
    sudo systemctl "$@"
  fi
}

cleanup() {
  local exit_code=$?
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR" 2>/dev/null || true
  fi
  if [ -n "$TEMP_SWAP_FILE" ]; then
    if [ "$(id -u)" -eq 0 ]; then
      swapoff "$TEMP_SWAP_FILE" 2>/dev/null || true
      rm -f "$TEMP_SWAP_FILE" 2>/dev/null || true
    fi
    TEMP_SWAP_FILE=""
  fi
  if [ "$SERVICE_STOPPED" -eq 1 ] && [ "$HAS_SYSTEMD" -eq 1 ]; then
    echo ">>> Menyalakan kembali ${SERVICE_NAME}..."
    svc_cmd start "$SERVICE_NAME" 2>/dev/null || true
    SERVICE_STOPPED=0
  fi
  exit "$exit_code"
}
trap cleanup EXIT

hash_file() {
  local f="$1"
  if [ ! -f "$f" ]; then
    echo "missing"
    return
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$f" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$f" | awk '{print $1}'
  else
    cksum "$f" | awk '{print $1":"$2}'
  fi
}

free_page_cache_if_needed() {
  if [ "$(id -u)" -eq 0 ] && [ -w /proc/sys/vm/drop_caches ]; then
    local avail=0
    if [ -r /proc/meminfo ]; then
      avail="$(awk '/^MemAvailable:/ {print int($2/1024)}' /proc/meminfo)"
    fi
    if [ "$avail" -gt 0 ] && [ "$avail" -lt 600 ]; then
      sync || true
      echo 3 > /proc/sys/vm/drop_caches 2>/dev/null || true
    fi
  fi
}

ensure_temp_swap_for_build() {
  if [ "$LOW_RAM" -ne 1 ] || [ "$(id -u)" -ne 0 ]; then
    return 0
  fi
  local cur_swap=0
  if [ -r /proc/meminfo ]; then
    cur_swap="$(awk '/^SwapTotal:/ {print int($2/1024)}' /proc/meminfo)"
  fi
  if [ "$cur_swap" -ge 512 ]; then
    return 0
  fi
  local free_disk_mb=0
  free_disk_mb="$(df -Pm /var/tmp 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
  if [ "${free_disk_mb:-0}" -lt 2048 ]; then
    echo "      [Info] Ruang disk /var/tmp (${free_disk_mb} MB) kurang dari 2 GB — melewati swap sementara."
    return 0
  fi
  local swap_mb=768
  if [ "$cur_swap" -gt 0 ]; then
    swap_mb=512
  fi
  local candidate="/var/tmp/.mylight-update-swap"
  echo "      [Anti-OOM] Membuat swap sementara ${swap_mb} MB agar build tidak kehabisan RAM..."
  if fallocate -l "${swap_mb}M" "$candidate" 2>/dev/null || dd if=/dev/zero of="$candidate" bs=1M count="$swap_mb" status=none 2>/dev/null; then
    chmod 600 "$candidate"
    if mkswap "$candidate" >/dev/null 2>&1 && swapon "$candidate" 2>/dev/null; then
      TEMP_SWAP_FILE="$candidate"
      echo "      [OK] Swap sementara aktif (akan dihapus otomatis setelah selesai)."
    else
      rm -f "$candidate" 2>/dev/null || true
      echo "      [Info] Gagal mengaktifkan swap sementara (kemungkinan filesystem tidak mendukung swapfile)."
    fi
  else
    rm -f "$candidate" 2>/dev/null || true
  fi
}

swap_dir_atomic() {
  local src="$1"
  local dst="$2"
  local bak="${dst}.bak-upd"
  rm -rf "$bak"
  if [ -d "$dst" ]; then
    mv "$dst" "$bak"
  fi
  if cp -a "$src" "$dst"; then
    rm -rf "$bak"
  else
    rm -rf "$dst"
    if [ -d "$bak" ]; then
      mv "$bak" "$dst"
    fi
    return 1
  fi
}

get_pkg_version() {
  if command -v node >/dev/null 2>&1; then
    node -e "console.log(require('./package.json').version || '')" 2>/dev/null || true
  else
    awk -F'"' '/"version"[[:space:]]*:/ {print $4; exit}' package.json 2>/dev/null || true
  fi
}

try_apply_prebuilt() {
  local ver="$1"
  if [ -z "$ver" ] || ! command -v curl >/dev/null 2>&1 || ! command -v tar >/dev/null 2>&1; then
    return 1
  fi
  local tag="v${ver#v}"
  local base_url="https://github.com/${REPO_SLUG}/releases/download/${tag}"
  TMP_DIR="$(mktemp -d)"
  local tar_path="${TMP_DIR}/${ASSET_NAME}"
  local sum_path="${TMP_DIR}/${CHECKSUM_NAME}"

  echo "      [Anti-OOM] Mencoba mengunduh paket prebuilt ${tag} dari GitHub Releases..."
  if ! curl -fsSL --connect-timeout 10 --max-time 120 "${base_url}/${ASSET_NAME}" -o "$tar_path"; then
    echo "      [Info] Paket prebuilt ${tag} belum tersedia — beralih ke build lokal."
    rm -rf "$TMP_DIR"
    TMP_DIR=""
    return 1
  fi

  if curl -fsSL --connect-timeout 10 --max-time 30 "${base_url}/${CHECKSUM_NAME}" -o "$sum_path" 2>/dev/null; then
    local expected actual
    expected="$(awk '{print tolower($1)}' "$sum_path" | head -n1)"
    actual="$(hash_file "$tar_path" | tr '[:upper:]' '[:lower:]')"
    if [ -n "$expected" ] && [ "$expected" != "$actual" ]; then
      echo "      [!] Verifikasi SHA-256 paket prebuilt gagal — beralih ke build lokal."
      rm -rf "$TMP_DIR"
      TMP_DIR=""
      return 1
    fi
  fi

  local stage_dir="${TMP_DIR}/stage"
  mkdir -p "$stage_dir"
  if ! tar -xzf "$tar_path" -C "$stage_dir"; then
    echo "      [!] Gagal mengekstrak paket prebuilt — beralih ke build lokal."
    rm -rf "$TMP_DIR"
    TMP_DIR=""
    return 1
  fi

  if [ ! -f "${stage_dir}/server/dist/index.js" ] || [ ! -f "${stage_dir}/client/dist/index.html" ]; then
    echo "      [!] Isi paket prebuilt tidak lengkap — beralih ke build lokal."
    rm -rf "$TMP_DIR"
    TMP_DIR=""
    return 1
  fi

  swap_dir_atomic "${stage_dir}/server/dist" "${APP_DIR}/server/dist"
  swap_dir_atomic "${stage_dir}/client/dist" "${APP_DIR}/client/dist"
  rm -rf "$TMP_DIR"
  TMP_DIR=""
  echo "      [OK] Paket prebuilt ${tag} terpasang (hemat RAM, tanpa compile di STB)!"
  return 0
}

npm_low_mem() {
  if [ "$LOW_RAM" -eq 1 ]; then
    UV_THREADPOOL_SIZE=1 \
    npm_config_progress=false \
    npm_config_maxsockets=1 \
    NODE_OPTIONS="--max-old-space-size=256" \
    npm "$@" --no-audit --no-fund --prefer-offline
  else
    npm "$@" --no-audit --no-fund
  fi
}

echo "========================================================"
echo "  Memperbarui MyLight Panel..."
if [ "$TOTAL_RAM_MB" -gt 0 ]; then
  echo "  RAM: ${AVAIL_RAM_MB} MB tersedia / ${TOTAL_RAM_MB} MB total | Swap: ${SWAP_MB} MB"
fi
echo "========================================================"

if [ ! -d ".git" ]; then
  echo "[!] Folder ini bukan clone Git. Silakan unduh ulang rilis terbaru dari GitHub."
  exit 1
fi

OLD_ROOT_LOCK="$(hash_file package-lock.json)"
OLD_SERVER_LOCK="$(hash_file server/package-lock.json)"
OLD_CLIENT_LOCK="$(hash_file client/package-lock.json)"

echo "[1/4] Mengambil pembaruan terbaru dari GitHub (mode hemat RAM)..."
free_page_cache_if_needed
git -c pack.threads=1 \
    -c pack.windowMemory=16m \
    -c pack.deltaCacheSize=16m \
    -c core.preloadindex=false \
    pull --ff-only

NEW_ROOT_LOCK="$(hash_file package-lock.json)"
NEW_SERVER_LOCK="$(hash_file server/package-lock.json)"
NEW_CLIENT_LOCK="$(hash_file client/package-lock.json)"

# Pada STB RAM kecil, hentikan sementara layanan saat install/build agar RAM lega
if [ "$LOW_RAM" -eq 1 ] && [ "$HAS_SYSTEMD" -eq 1 ]; then
  if systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
    echo ">>> [Anti-OOM] Menghentikan sementara ${SERVICE_NAME} agar RAM lega saat update..."
    svc_cmd stop "$SERVICE_NAME" || true
    SERVICE_STOPPED=1
    sleep 1
  fi
fi

free_page_cache_if_needed

TARGET_VERSION="$(get_pkg_version)"
USED_PREBUILT=0
if [ "$MODE" = "prebuilt" ] || { [ "$MODE" = "auto" ] && [ "$LOW_RAM" -eq 1 ]; }; then
  echo "[2/4] Memasang paket prebuilt hemat RAM..."
  if try_apply_prebuilt "$TARGET_VERSION"; then
    USED_PREBUILT=1
  fi
fi

if [ "$USED_PREBUILT" -eq 1 ]; then
  echo "[3/4] Memeriksa dependensi produksi server..."
  if [ "$OLD_SERVER_LOCK" != "$NEW_SERVER_LOCK" ] || [ ! -d "server/node_modules" ]; then
    echo "      server/package-lock.json berubah — memperbarui dependensi server..."
    npm_low_mem --prefix server install --omit=dev
  else
    echo "      [OK] Dependensi server tidak berubah (dilewati agar hemat RAM)."
  fi
else
  echo "[2/4] Memperbarui dependensi (hanya yang berubah)..."
  if [ "$OLD_ROOT_LOCK" != "$NEW_ROOT_LOCK" ] || [ ! -d "node_modules" ]; then
    npm_low_mem install
  else
    echo "      [OK] Dependensi root tidak berubah (dilewati)."
  fi
  if [ "$OLD_SERVER_LOCK" != "$NEW_SERVER_LOCK" ] || [ ! -d "server/node_modules" ]; then
    npm_low_mem --prefix server install
  else
    echo "      [OK] Dependensi server tidak berubah (dilewati)."
  fi
  if [ "$OLD_CLIENT_LOCK" != "$NEW_CLIENT_LOCK" ] || [ ! -d "client/node_modules" ]; then
    npm_low_mem --prefix client install
  else
    echo "      [OK] Dependensi client tidak berubah (dilewati)."
  fi

  echo "[3/4] Mem-build ulang server & tampilan secara bertahap..."
  free_page_cache_if_needed
  ensure_temp_swap_for_build

  if [ "$LOW_RAM" -eq 1 ]; then
    HEAP_MB=512
    if [ "$TOTAL_RAM_MB" -lt 1200 ]; then
      HEAP_MB=384
    elif [ "$TOTAL_RAM_MB" -ge 1800 ]; then
      HEAP_MB=640
    fi
    echo "      [Anti-OOM] RAM ${TOTAL_RAM_MB} MB — batas heap Node.js ${HEAP_MB} MB & build bertahap."
    UV_THREADPOOL_SIZE=1 NODE_OPTIONS="--max-old-space-size=${HEAP_MB}" npm --prefix server run build
    free_page_cache_if_needed
    UV_THREADPOOL_SIZE=1 NODE_OPTIONS="--max-old-space-size=${HEAP_MB}" npm --prefix client run build
  else
    npm run build
  fi
fi

echo "[4/4] Memeriksa layanan systemd & CLI..."
if [ -f "${APP_DIR}/deploy/mylight-cli.sh" ]; then
  chmod +x "${APP_DIR}/deploy/mylight-cli.sh" 2>/dev/null || true
  LAUNCHER_CONTENT="$(cat <<EOF
#!/usr/bin/env bash
exec bash "${APP_DIR}/deploy/mylight-cli.sh" "\$@"
EOF
)"
  if [ "$(id -u)" -eq 0 ]; then
    printf '%s\n' "$LAUNCHER_CONTENT" > /usr/local/bin/mylight
    chmod 755 /usr/local/bin/mylight
    echo "[OK] Perintah singkat 'mylight' siap dipakai (contoh: sudo mylight reset)."
  elif [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
    printf '%s\n' "$LAUNCHER_CONTENT" > /usr/local/bin/mylight
    chmod 755 /usr/local/bin/mylight
    echo "[OK] Perintah singkat 'mylight' siap dipakai (contoh: mylight reset)."
  elif [ "$HAS_SYSTEMD" -eq 1 ]; then
    printf '%s\n' "$LAUNCHER_CONTENT" | sudo tee /usr/local/bin/mylight >/dev/null
    sudo chmod 755 /usr/local/bin/mylight
    echo "[OK] Perintah singkat 'mylight' siap dipakai (contoh: sudo mylight reset)."
  fi
fi

if [ "$HAS_SYSTEMD" -eq 1 ]; then
  svc_cmd restart "$SERVICE_NAME"
  SERVICE_STOPPED=0
  echo "[OK] Layanan ${SERVICE_NAME} berhasil di-restart!"
else
  echo "[OK] Pembaruan selesai! Silakan restart MyLight Panel Anda."
fi
