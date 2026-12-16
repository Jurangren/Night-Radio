# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY ncm-server/package.json ncm-server/package-lock.json ./ncm-server/
RUN npm ci --prefix ncm-server --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim
ENV NODE_ENV=production TZ=Asia/Shanghai PORT=3002 NCM_PORT=3001 \
    NCM_API_BASE=http://127.0.0.1:3001 RADIO_DATA_DIR=/var/lib/tim-radio
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates ffmpeg tzdata && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0750 /var/lib/tim-radio
WORKDIR /app
COPY --from=deps /app/ ./
COPY server.js ./
COPY src/ ./src/
COPY ncm-server/*.js ./ncm-server/
COPY scripts/start-local.js scripts/sync-library.js ./scripts/
COPY pwa/ ./pwa/
COPY prompts/ ./prompts/
COPY user/routines.md user/mood-rules.md ./user/
USER node
EXPOSE 3002 3001
HEALTHCHECK --interval=30s --timeout=6s --start-period=25s --retries=3 \
    CMD ["node", "-e", "Promise.all(['http://127.0.0.1:3002/api/radio/now','http://127.0.0.1:3001/quality'].map(async url=>{const r=await fetch(url,{signal:AbortSignal.timeout(4000)});if(!r.ok)throw Error(r.status)})).catch(()=>process.exit(1))"]
CMD ["node", "scripts/start-local.js"]
