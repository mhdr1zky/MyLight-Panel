#!/usr/bin/env bash
set -euo pipefail

# Wrapper CLI MyLight Panel (mirip perintah "bt" di aaPanel)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${MYLIGHT_APP_DIR:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
CLI_JS="${APP_DIR}/server/dist/cli.js"

if [ ! -f "$CLI_JS" ]; then
  echo "[!] File CLI belum tersedia di ${CLI_JS}." >&2
  echo "    Pastikan MyLight Panel sudah di-build atau di-update." >&2
  exit 1
fi

# Temukan binary node (tetap aman walau dijalankan via sudo / non-login shell)
NODE_BIN=""
if command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
elif [ -x /usr/bin/node ]; then
  NODE_BIN="/usr/bin/node"
elif [ -x /usr/local/bin/node ]; then
  NODE_BIN="/usr/local/bin/node"
elif [ -f /etc/systemd/system/mylight-panel.service ]; then
  CANDIDATE="$(grep -E '^ExecStart=' /etc/systemd/system/mylight-panel.service | head -n1 | sed 's/^ExecStart=//' | awk '{print $1}')"
  if [ -n "$CANDIDATE" ] && [ -x "$CANDIDATE" ]; then
    NODE_BIN="$CANDIDATE"
  fi
fi

if [ -z "$NODE_BIN" ]; then
  echo "[!] Node.js tidak ditemukan. Pastikan Node.js 18+ sudah terpasang." >&2
  exit 1
fi

exec "$NODE_BIN" "$CLI_JS" "$@"
