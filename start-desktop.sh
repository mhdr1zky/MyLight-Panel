#!/usr/bin/env bash
set -euo pipefail

# Launcher Desktop MyLight Panel untuk macOS & Linux
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

echo "========================================================"
echo "  MyLight Panel - Multi-Server SSH/SFTP Dashboard"
echo "========================================================"
echo ""

# 1. Cek Node.js
if ! command -v node >/dev/null 2>&1; then
  echo "[!] Node.js belum terpasang."
  if [ "$(uname -s)" = "Darwin" ]; then
    echo "    Install via Homebrew:  brew install node"
  else
    echo "    Install di Ubuntu/Debian:"
    echo "    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt-get install -y nodejs"
  fi
  echo "    Atau unduh dari: https://nodejs.org/"
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "[!] Versi Node.js terlalu lama ($(node -v)). Minimal Node.js 18+."
  exit 1
fi

# 2. Install dependensi otomatis jika belum ada
if [ ! -d "node_modules" ]; then
  echo "[1/4] Memasang paket root..."
  npm install --no-audit --no-fund
fi
if [ ! -d "server/node_modules" ]; then
  echo "[2/4] Memasang paket server..."
  npm --prefix server install --no-audit --no-fund
fi
if [ ! -d "client/node_modules" ]; then
  echo "[3/4] Memasang paket tampilan (client)..."
  npm --prefix client install --no-audit --no-fund
fi

# 3. Build otomatis jika belum ada
if [ ! -f "server/dist/index.js" ] || [ ! -f "client/dist/index.html" ]; then
  echo "[4/4] Mem-build server & tampilan untuk pertama kali..."
  npm run build
fi

# 4. Baca port dari .env bila ada
PANEL_PORT="4100"
if [ -f ".env" ]; then
  ENV_PORT="$(grep -E '^PORT=' .env | tail -n1 | cut -d'=' -f2 | tr -d '[:space:]"'"'" || true)"
  if [ -n "$ENV_PORT" ]; then
    PANEL_PORT="$ENV_PORT"
  fi
fi

URL="http://127.0.0.1:${PANEL_PORT}"
echo ""
echo "[OK] Menjalankan MyLight Panel di ${URL}"
echo "     Tekan Ctrl+C untuk berhenti."
echo ""

# Buka browser otomatis di background setelah 2 detik
(
  sleep 2
  if command -v open >/dev/null 2>&1; then
    open "$URL" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 || true
  fi
) &

exec npm run start
