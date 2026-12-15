#!/bin/bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
SRC="$HERE"
DIST="$HERE/dist"
APP="$DIST/Tender Night Radio.app"
STAGE="$DIST/dmg-stage"

case "$APP" in
  "$DIST"/*) ;;
  *) echo "refusing to touch $APP"; exit 1 ;;
esac

mkdir -p "$DIST"
rm -rf "$APP" "$STAGE"

echo "▸ icon"
python3 "$SRC/make-icon.py"

echo "▸ compile"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
BUILD="$SRC/.build"
rm -rf "$BUILD"
mkdir -p "$BUILD"
for arch in arm64 x86_64; do
  echo "  - $arch"
  export CLANG_MODULE_CACHE_PATH="$BUILD/clang-$arch"
  export SWIFT_MODULE_CACHE_PATH="$BUILD/swift-$arch"
  mkdir -p "$CLANG_MODULE_CACHE_PATH" "$SWIFT_MODULE_CACHE_PATH"
  swiftc -O -swift-version 5 -target "$arch-apple-macos12.0" \
    -module-cache-path "$SWIFT_MODULE_CACHE_PATH" \
    -framework Cocoa -framework WebKit \
    -o "$BUILD/TenderNightRadio-$arch" "$SRC/main.swift"
done
lipo -create "$BUILD/TenderNightRadio-arm64" "$BUILD/TenderNightRadio-x86_64" \
  -output "$APP/Contents/MacOS/TenderNightRadio"
lipo -info "$APP/Contents/MacOS/TenderNightRadio"

echo "▸ bundle"
cp "$SRC/Info.plist" "$APP/Contents/Info.plist"
cp "$SRC/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
printf 'APPL????' > "$APP/Contents/PkgInfo"
plutil -lint "$APP/Contents/Info.plist"
chmod +x "$APP/Contents/MacOS/TenderNightRadio"
xattr -cr "$APP" || true

echo "▸ sign"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

echo "▸ zip"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$DIST/Tender-Night-Radio-2.0.zip"

echo "▸ dmg"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
rm -f "$DIST/Tender-Night-Radio-2.0.dmg"
if hdiutil create -volname "Tender Night Radio 2.0" -srcfolder "$STAGE" -ov -format UDZO \
  "$DIST/Tender-Night-Radio-2.0.dmg" >/dev/null 2>&1; then
  hdiutil verify "$DIST/Tender-Night-Radio-2.0.dmg" >/dev/null
else
  echo "⚠ DMG 创建失败（可能是沙盒不允许磁盘镜像），zip 仍可用"
fi
rm -rf "$STAGE"

echo "▸ done"
du -sh "$APP" "$DIST/Tender-Night-Radio-2.0.zip" 2>/dev/null; [ -f "$DIST/Tender-Night-Radio-2.0.dmg" ] && du -sh "$DIST/Tender-Night-Radio-2.0.dmg"
