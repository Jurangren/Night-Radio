# Tender Night Radio for macOS

A tiny native shell around the Signal 2.0 web console. It does not reimplement the UI: it opens the local station at `http://localhost:3002/` in a `WKWebView` with a proper macOS window, menu bar and keyboard shortcuts.

## Install

1. Double-click `Tender-Night-Radio-2.0.dmg` (or the standalone `.app`).
2. Drag **Tender Night Radio** to **Applications**.
3. Open it. The station server is already installed as a `launchd` service (`com.tim.radio.server`) and starts at login.

If macOS shows “Tender Night Radio cannot be opened because the developer cannot be verified”, right-click the app → **Open** once. The bundle is ad-hoc signed, not notarized.

## What it needs

- The local station on `http://localhost:3002/` (main server) and the NCM proxy on `3001`.
- If the station is not running, the app shows a dark “电台服务没有运行” page with a **启动电台服务** button; it calls `launchctl kickstart -k gui/<uid>/com.tim.radio.server` and reloads.
- Listening data, login cookies and the music library stay on the server; the app stores only WebKit state.

## Behaviour

- 1360–1440 × 860–900 window, dark titlebar, remembered position.
- Remembers the last page (`#/now`, `#/queue`, …).
- Reload `⌘R`, open in browser `⌘⇧O`, zoom `⌘+` / `⌘-` / `⌘0`, standard back/forward and edit menus.
- External links open in the default browser; the app stays on the local station.
- JavaScript `alert` / `confirm` are bridged to native dialogs.

## Build

```bash
xcrun --find swiftc   # Xcode Command Line Tools
./build.sh
```

Outputs:

```text
dist/Tender Night Radio.app          universal (arm64 + x86_64), ad-hoc signed
dist/Tender-Night-Radio-2.0.zip
dist/Tender-Night-Radio-2.0.dmg
```

`build.sh` regenerates the icon with `make-icon.py` (Pillow), compiles both slices with `swiftc`, `lipo`s them, signs ad-hoc, zips and creates the DMG. If the sandbox blocks `hdiutil`, the zip is still produced.

## Design

- Near-black `#07080a`, bone `#ede7db`, amber `#e8a13c`, broadcast red `#e2574b`.
- Icon: a dark rounded tile with an amber signal ring, a red “on air” dot and a tuner scale — the same visual language as the console.
