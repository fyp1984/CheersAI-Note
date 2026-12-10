#!/usr/bin/env bash
# 确保应用图标存在——Tauri 的 generate_context! 在编译期就需要 icons/。
#
# 仓库不提交二进制图标（占位图由本脚本生成；正式发布用品牌图标替换）：
#   pnpm -C packages/platform/desktop run tauri icon /path/to/brand-icon.png
#
# 前置：已安装 pnpm 依赖（tauri CLI）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DESKTOP="packages/platform/desktop"
ICON_DIR="$DESKTOP/src-tauri/icons"

if [ -f "$ICON_DIR/icon.png" ] && [ -f "$ICON_DIR/32x32.png" ] && [ -f "$ICON_DIR/icon.icns" ]; then
  exit 0
fi

command -v python3 >/dev/null 2>&1 || {
  echo "[icons] 需要 python3 生成占位图标；或手动运行 tauri icon 提供品牌图标。" >&2
  exit 1
}

SOURCE="$ROOT/$DESKTOP/src-tauri/app-icon.png"
echo "[icons] 生成占位图标（正式发布请替换为品牌图标）"
python3 "$ROOT/scripts/gen_icons.py" "$SOURCE"
# 注意：pnpm -C 会切换 cwd，故这里必须传绝对路径。
pnpm -C "$DESKTOP" run tauri icon "$SOURCE"
