#!/bin/sh
# Rebuilds tools/dockyard-trash (universal arm64+x86_64, macOS 12+) from main.swift.
# Needs Xcode or Command Line Tools on the developer machine only; the checked-in
# binary is what gets packaged, so end users never need a compiler.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../dockyard-trash"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for arch in arm64 x86_64; do
  xcrun swiftc -O -target "$arch-apple-macos12" -o "$tmp/$arch" "$here/main.swift"
done
lipo -create -output "$out" "$tmp/arm64" "$tmp/x86_64"
codesign --force --sign - --identifier local.dockyard.trash-helper "$out"
lipo -info "$out"
