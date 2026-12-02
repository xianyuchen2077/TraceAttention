#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
# Build for this Mac using the Electron version already installed from the lockfile.
dir=dist/mac
if [ "$(node -p 'process.arch')" = arm64 ]; then dir=dist/mac-arm64; fi
node_modules/.bin/electron-builder --mac dir --config.electronDist=node_modules/electron/dist
if ! codesign --verify --deep --strict "$dir/TraceAttention.app" 2>/dev/null; then
  codesign --force --deep --sign - "$dir/TraceAttention.app"
fi
codesign --verify --deep --strict "$dir/TraceAttention.app"
