# syntax=docker/dockerfile:1

# better-sqlite3 ships prebuilt binaries for these; the slim variant still needs
# build tools when no prebuilt matches, so keep them until npm install finishes.
FROM node:22-bookworm-slim AS build

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# main service deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# NCM proxy deps
COPY ncm-server/package.json ncm-server/package-lock.json ./ncm-server/
RUN cd ncm-server && npm install --omit=dev

FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates tzdata python3 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 10001 radio && useradd -u 10001 -g radio -m radio \
    && mkdir -p /app/cache/tts /app/data && chown -R 10001:10001 /app

WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/ncm-server/node_modules ./ncm-server/node_modules
COPY --chown=10001:10001 . .

# Runtime dirs must be writable by the non-root user.
RUN chown -R 10001:10001 /app

USER 10001:10001

# 3002 = radio (Web/PWA + API + WS), 3001 = NeteaseCloudMusicApi proxy
EXPOSE 3002 3001

ENV TZ=Asia/Shanghai \
    PORT=3002 \
    NCM_PORT=3001 \
    NCM_API_BASE=http://127.0.0.1:3001

# start.sh launches the NCM proxy on 3001 and the radio server on 3002.
CMD ["./start.sh"]
