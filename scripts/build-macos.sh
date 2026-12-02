#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
app="dist/TraceAttention Native.app"
contents="$app/Contents"
resources="$contents/Resources"
mkdir -p "$contents/MacOS" "$resources/frontend/pages" "$resources/plugins/traceattention" "$resources/verification" .cache/swift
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
cp docs/verification/traceattention-flow.js "$resources/verification/"
cp frontend/pages/attention-pet/icon.icns "$resources/traceattention.icns"
codesign --force --sign - --identifier local.traceattention.desktop "$app"
codesign --verify "$app"
