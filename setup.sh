#!/bin/bash
set -e

echo "=== Tender Night Radio setup ==="

npm install
(cd ncm-server && npm install)

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created .env — fill in your API keys."
else
  echo ".env already exists, skipping."
fi

mkdir -p cache/tts data

cat <<'TXT'

=== Next ===
1. Edit .env and fill in DEEPSEEK_API_KEY / FISH_AUDIO_* / OPENWEATHER_*.
2. Terminal 1: npm run start:ncm
3. Open http://localhost:3001/qr-login and scan the NetEase QR code.
4. Terminal 2: npm start
5. Open http://localhost:3002

Tip: add the URL to your phone home screen to use it as a PWA.
TXT
