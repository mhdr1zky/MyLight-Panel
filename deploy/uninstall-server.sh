#!/usr/bin/env bash
set -euo pipefail

# Uninstaller aman MyLight Panel untuk Server / VPS / STB
APP_DIR="${MYLIGHT_APP_DIR:-/opt/mylight-panel}"
SERVICE_NAME="mylight-panel.service"

if [ "$(id -u)" -ne 0 ]; then
  echo "Jalankan sebagai root: sudo bash deploy/uninstall-server.sh" >&2
  exit 1
fi

echo ">>> Menghentikan dan menghapus layanan ${SERVICE_NAME}..."
systemctl stop "$SERVICE_NAME" 2>/dev/null || true
systemctl disable "$SERVICE_NAME" 2>/dev/null || true
rm -f "/etc/systemd/system/${SERVICE_NAME}"
rm -f /usr/local/bin/mylight
systemctl daemon-reload

echo ""
if [ -d "$APP_DIR" ]; then
  CONFIRM=""
  if [ -t 0 ]; then
    read -r -p "Hapus seluruh folder aplikasi ${APP_DIR} (termasuk data server & password)? (ketik YES): " CONFIRM || true
  fi
  if [ "$CONFIRM" = "YES" ]; then
    rm -rf "$APP_DIR"
    echo "[OK] Folder ${APP_DIR} telah dihapus."
  else
    echo "[INFO] Folder ${APP_DIR} dibiarkan utuh (data Anda aman)."
  fi
fi

echo "[OK] MyLight Panel berhasil dinonaktifkan dari systemd."
