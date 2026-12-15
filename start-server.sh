#!/bin/zsh
# launchd wrapper: start the main server from this directory.
cd "$(dirname "$0")" || exit 1

export NO_PROXY="${NO_PROXY:-localhost,127.0.0.1,::1,.local}"

exec node server.js
