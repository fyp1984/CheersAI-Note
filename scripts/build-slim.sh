#!/usr/bin/env bash
# CR-007 瘦包构建：只打包应用壳 + UI + 引擎代码，模型/运行时由用户手动下载安装。
#
# 用户资产约定：本脚本不删除本地 models/ 与 alignment-runtime/，
# 只是不把它们写入 bundle（tauri 配置指向 models.slim.bundle.json）。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
DESKTOP="packages/platform/desktop"
info() { printf '\033[1;34m[slim]\033[0m %s\n' "$*"; }

command -v pnpm >/dev/null 2>&1 || { echo "缺少 pnpm" >&2; exit 1; }
command -v cargo >/dev/null 2>&1 || { echo "缺少 cargo" >&2; exit 1; }

info "1/3 前端依赖 + 图标"
pnpm install
bash scripts/ensure_icons.sh

info "2/3 构建瘦包（不含 models/ 与 alignment-runtime/，本地保留）"
pnpm -C "$DESKTOP" run tauri build --config src-tauri/models.slim.bundle.json --bundles app

info "3/3 打包 DMG"
bundle_dir="$(cargo metadata --format-version=1 --no-deps | python3 -c 'import json,sys;print(json.load(sys.stdin)["target_directory"])')/release/bundle"
app="$bundle_dir/macos/CheersAI Note.app"
if ! codesign --verify --deep --strict "$app" 2>/dev/null; then
  codesign --force --sign - "$app"
fi
codesign --verify --deep --strict "$app"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/volume" "$bundle_dir/dmg-slim"
ditto "$app" "$stage/volume/CheersAI Note.app"
ln -s /Applications "$stage/volume/Applications"
hdiutil makehybrid -hfs -hfs-volume-name "CheersAI Note Slim" -o "$stage/volume.dmg" "$stage/volume"
hdiutil convert "$stage/volume.dmg" -format UDZO -o "$stage/release.dmg"
hdiutil verify "$stage/release.dmg"
mv "$stage/release.dmg" "$bundle_dir/dmg-slim/CheersAI Note-Slim-$(uname -m).dmg"
info "瘦包已生成：$bundle_dir/dmg-slim/"
