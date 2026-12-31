#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRIDGE_DIR="$SCRIPT_DIR/tsnet-bridge"
OUT_DIR="$SCRIPT_DIR/app/libs"
OUT_AAR="$OUT_DIR/tsnetbridge.aar"

mkdir -p "$OUT_DIR"

echo "==> Checking Go & gomobile..."
if ! command -v go >/dev/null 2>&1; then
  echo "ERROR: Go belum terpasang. Install Go 1.24+ terlebih dahulu." >&2
  exit 1
fi

if ! command -v gomobile >/dev/null 2>&1; then
  echo "==> Installing gomobile..."
  go install golang.org/x/mobile/cmd/gomobile@latest
  export PATH="$(go env GOPATH)/bin:$PATH"
fi

echo "==> Tidying Go module dependencies..."
cd "$BRIDGE_DIR"
go get -tool golang.org/x/mobile/cmd/gobind@latest
go mod tidy
gomobile init

echo "==> Building $OUT_AAR (arm64, arm, androidapi=26)..."
gomobile bind \
  -v \
  -target=android/arm64,android/arm \
  -androidapi 26 \
  -javapkg=com.mylightpanel \
  -o "$OUT_AAR" \
  .

ls -lh "$OUT_AAR"
echo "==> Selesai! $OUT_AAR siap dipakai oleh Gradle."
