#!/usr/bin/env bash
# One-time per session: installs three.js + playwright-core into a scratch render dir
# (outside the repo). Usage: bash setup.sh [render_dir]   (default /tmp/glb-render)
set -e
D="${1:-${GLB_RENDER_DIR:-/tmp/glb-render}}"
mkdir -p "$D"
cp "$(dirname "$0")/preview.html" "$D/"
cd "$D"
[ -f package.json ] || npm init -y >/dev/null
{ [ -d node_modules/three ] && [ -d node_modules/playwright-core ]; } || npm i --no-audit --no-fund three@0.170.0 playwright-core@1.64.1 >/dev/null
echo "render dir ready: $D"
