#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo "Node.js 24 and npm are required." >&2
  exit 1
fi
if ! node -e "require.resolve('tsx'); require.resolve('prisma/build/index.js'); require.resolve('pg')" >/dev/null 2>&1 ||
   [ ! -f backend/src/generated/client.ts ]; then
  npm ci --no-audit --no-fund
fi
exec node --import tsx database/remote-setup.ts
