#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
dir=dist/mac
if [ "$(node -p 'process.arch')" = arm64 ]; then dir=dist/mac-arm64; fi
app="$dir/TraceAttention.app"
if [ "${1:-}" = --open ]; then exec open "$app"; fi
# Build for this Mac using the Electron version already installed from the lockfile.
node_modules/.bin/electron-builder --mac dir --publish never --config.electronDist=node_modules/electron/dist
if ! codesign --verify --deep --strict "$app" 2>/dev/null; then
  codesign --force --deep --sign - "$app"
fi
codesign --verify --deep --strict "$app"
