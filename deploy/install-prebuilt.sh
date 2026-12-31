#!/usr/bin/env bash
set -euo pipefail

# Shortcut installer untuk STB / VPS RAM kecil (build dilakukan di PC, lalu upload server/dist & client/dist)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "${SCRIPT_DIR}/install-server.sh" --prebuilt "$@"
