#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p dist
target="dist/TraceAttention Native.app"
stage=$(mktemp -d 'dist/.native-build.XXXXXX')
app="$stage/TraceAttention Native.app"
# Build in an empty bundle so removed resources never survive a rebuild.
cleanup() {
  if [ -d "$stage/previous.app" ] && [ ! -e "$target" ]; then
    mv "$stage/previous.app" "$target" || return 1
  fi
  rm -rf "$stage"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
contents="$app/Contents"
resources="$contents/Resources"
mkdir -p "$contents/MacOS" "$resources/frontend/pages" "$resources/plugins/traceattention" "$resources/scripts" .cache/swift
sdk=$(xcrun --sdk macosx --show-sdk-path)
compile() {
  xcrun swiftc -sdk "$1" -target "$(uname -m)-apple-macos12.0" -module-cache-path "$PWD/.cache/swift" backend/hosts/macos/main.swift backend/services/focus/api/MacActivity.swift -o "$contents/MacOS/traceattention"
}
if [ -d /Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk ] && xcrun swiftc --version | grep -q 'Swift version 6.3.3'; then
  sdk=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk
fi
compile "$sdk"
cp backend/hosts/macos/Info.plist "$contents/"
cp plugins/traceattention/plugin.json "$resources/plugins/traceattention/"
cp -R frontend/pages/attention frontend/pages/attention-pet "$resources/frontend/pages/"
cp scripts/traceattention-flow.js "$resources/scripts/"
cp frontend/pages/attention-pet/icon.icns "$resources/traceattention.icns"
codesign --force --sign - --identifier local.traceattention.desktop "$app"
codesign --verify "$app"
if [ -e "$target" ]; then mv "$target" "$stage/previous.app"; fi
mv "$app" "$target"
