#!/usr/bin/env bash
set -euo pipefail

# Updater otomatis MyLight Panel (Desktop Linux/macOS maupun Server systemd)
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

echo "========================================================"
echo "  Memperbarui MyLight Panel..."
echo "========================================================"

if [ ! -d ".git" ]; then
  echo "[!] Folder ini bukan clone Git. Silakan unduh ulang rilis terbaru dari GitHub."
  exit 1
fi

echo "[1/4] Mengambil pembaruan terbaru dari GitHub..."
git pull --ff-only

echo "[2/4] Memperbarui dependensi..."
npm install --no-audit --no-fund
npm --prefix server install --no-audit --no-fund
npm --prefix client install --no-audit --no-fund

echo "[3/4] Mem-build ulang server & tampilan..."
TOTAL_RAM_MB=0
if [ -r /proc/meminfo ]; then
  TOTAL_RAM_MB="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
fi
if [ "$TOTAL_RAM_MB" -gt 0 ] && [ "$TOTAL_RAM_MB" -lt 1800 ]; then
  echo "      (RAM terdeteksi ${TOTAL_RAM_MB} MB — memakai batas memori aman saat build)"
  NODE_OPTIONS="--max-old-space-size=768" npm run build
else
  npm run build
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
  elif command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files | grep -q '^mylight-panel\.service'; then
    printf '%s\n' "$LAUNCHER_CONTENT" | sudo tee /usr/local/bin/mylight >/dev/null
    sudo chmod 755 /usr/local/bin/mylight
    echo "[OK] Perintah singkat 'mylight' siap dipakai (contoh: sudo mylight reset)."
  fi
fi

if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files | grep -q '^mylight-panel\.service'; then
  if [ "$(id -u)" -eq 0 ]; then
    systemctl restart mylight-panel.service
  else
    sudo systemctl restart mylight-panel.service
  fi
  echo "[OK] Layanan mylight-panel.service berhasil di-restart!"
else
  echo "[OK] Pembaruan selesai! Silakan restart MyLight Panel Anda."
fi
