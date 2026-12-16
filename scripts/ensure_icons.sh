#!/usr/bin/env bash
# Never trust cached icons. Generate from the versioned CheersAI artwork.
set -euo pipefail
cd "$(dirname "$0")/.."
desktop=packages/platform/desktop
python3 scripts/gen_icons.py
pnpm -C "$desktop" exec tauri icon src/assets/cheersai-master.png --output src-tauri/icons
python3 scripts/gen_icons.py --check
