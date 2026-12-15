# Tender Night Radio — Signal 2.0

A private AI radio station: an AI DJ picks music from the local NetEase library based on taste, weather, time of day and listening history, tells short stories about tracks, and speaks them with TTS. The frontend is a broadcast-console PWA.

## Architecture

- **Main server**: Node.js + Express + WebSocket, `server.js` (default port 3000, usually run on 3002).
- **NCM proxy**: `ncm-server/app.js`, NeteaseCloudMusicApi wrapper + QR login + stream proxy (default 3001).
- **Frontend**: vanilla HTML/CSS/JS PWA, served from `pwa/` — no framework, no build step.
- **Storage**: SQLite via better-sqlite3 (`tim.db`), plus `cache/tts/` for synthesized voice.

```
server.js
  src/router.js      API routes
  src/claude.js      OpenAI chat DJ: think / recommend / briefing
  src/tts.js         OpenAI TTS (/v1/audio/speech) + disk cache
  src/openai.js      separate chat / TTS endpoints (OPENAI_CHAT_* / OPENAI_TTS_*)
  src/weather.js     OpenWeather
  src/ncm.js         NetEase client
  src/covers.js      batch cover/album/duration cache
  src/state.js       plays, messages, prefs, library
ncm-server/app.js    QR login, search, song url, stream
pwa/                 Signal 2.0 console
```

## Frontend map

```
pwa/index.html   five views: now / queue / library / log / settings + lyrics sheet
pwa/style.css    design tokens, console grid, breakpoints at 1399px and 900px
pwa/app.js       state, API, WebSocket, audio, VU, lyrics, queue, keyboard shortcuts
```

Views are hash-routed: `#/now`, `#/queue`, `#/library`, `#/log`, `#/settings`.
Desktop shortcuts: `Space` play/pause, `←`/`→` prev/next, `/` focus request input.

## Critical technical notes

### Proxy
External APIs (OpenAI, OpenWeather) may require an HTTP proxy. Use `HTTPS_PROXY` / `HTTP_PROXY`; keep `NO_PROXY=localhost,127.0.0.1,::1,.local`. `src/claude.js` and `src/weather.js` use `https-proxy-agent`; `src/tts.js` uses an undici `ProxyAgent`.

### Autoplay
Browsers require a user gesture for the first sound. The first DJ line is queued as pending TTS and starts when the user presses Play; after that, TTS and auto-advance work normally.

### Streaming
Browser → `/api/stream/:id` (main) → `/stream/:id` (NCM) → NetEase CDN.
Both hops forward `Range` and return 206 so seeking works. `/api/song-url/:id` tries the legacy `song_url` first, then `song_url_v1`; some accounts/songs only work with the legacy endpoint. VIP songs return a 30s trial (`X-NCM-Trial` header) — the UI shows a toast and recommends re-login.

### Recommendation / resolve
`/api/recommend` and `/api/chat` both run `resolveNames()` on the model's `"title - artist"` strings. Resolution searches the local library first, then NCM `cloudsearch`, and scores title (exact/partial) + artist matches; it returns playable items with duration in seconds. Dedupe by song id. If DeepSeek fails, the server falls back to a local random/library pick.

### Covers
`/api/covers?ids=...` fills cover URL, album, artist and duration up to 80 ids per request. The frontend caches results in memory and falls back to a coloured initial tile when a cover is missing.

### Lyrics
`/api/lyrics/:id` returns parsed LRC lines. The frontend opens a full-screen sheet and highlights the current line using an estimated 4.2s per line when timestamps are missing.

## Local run

```bash
npm install
(cd ncm-server && npm install)
cp .env.example .env     # fill keys
npm run start:ncm        # terminal 1
npm start                # terminal 2
```

Dev server used during the redesign: main `PORT=3200 NCM_API_BASE=http://localhost:3101`, NCM `PORT=3101`.

## Testing checklist

- `POST /api/recommend` returns 10 items with covers.
- Press Play → current time advances, VU bars animate, queue continues.
- `#/queue` shows NOW tag, remove button, “再排一批”, total duration.
- `#/library` search “王菲” returns local matches; clicking a row plays it.
- `#/log` shows aired history and conversation bubbles.
- Settings toggles persist in localStorage (`timradio.speak`, `timradio.auto`).
- Mobile 430×900: cover 300px, tabs + mini player, content scrolls to the footer.

## Style

Near-black `#07080a`, bone `#ede7db`, amber `#e8a13c` used only for “live” states. Display face: DIN Alternate / PingFang SC. Metadata: SF Mono / Menlo. Rack rail 70px, topbar 60px, tuner 44px, sleeve 440px, queue 340px, request deck 70px.
