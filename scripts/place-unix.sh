#!/usr/bin/env bash
# Place or remove canary decoys on macOS or Linux. Requires Node.js 22.18+.
set -euo pipefail
exec node "$(dirname "$0")/place-unix.ts" "$@"
