#!/usr/bin/env bash
# CheersAI Note 安装包构建：安装依赖 → 校验模型 → 准备图标 → 构建安装包。
#
# 用法：
#   ./scripts/build.sh                                   # 当前平台（macOS: .dmg/.app）
#   ./scripts/build.sh --target x86_64-pc-windows-msvc   # 交叉目标（需目标工具链）
#
# 说明（三端适配方案 §03）：
#   - macOS：产出 .dmg / .app，支持 Apple Silicon 与 Intel。
#   - Windows：产出 NSIS 安装包；建议在 Windows 主机构建，或安装对应交叉工具链。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DESKTOP="packages/platform/desktop"

info() { printf '\033[1;34m[build]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[build]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[build]\033[0m %s\n' "$*" >&2; exit 1; }

command -v pnpm >/dev/null 2>&1 || die "缺少 pnpm：npm i -g pnpm"
command -v cargo >/dev/null 2>&1 || die "缺少 cargo：https://rustup.rs"

info "1/4 安装前端依赖"
pnpm install

info "2/4 下载并校验模型"
python3 scripts/fetch_models.py
python3 scripts/setup_alignment.py

info "3/4 准备应用图标"
bash scripts/ensure_icons.sh

info "4/4 构建安装包（tauri build）"
build_bundle() {
  pnpm -C "$DESKTOP" run tauri build --config src-tauri/models.bundle.json "$@"
}

if [[ "$(uname -s)" == Darwin && $# == 0 ]]; then
  build_bundle --bundles app
  bundle_dir="$(cargo metadata --format-version=1 --no-deps | python3 -c 'import json,sys;print(json.load(sys.stdin)["target_directory"])')/release/bundle"
  app="$bundle_dir/macos/CheersAI Note.app"
  # Local development identity; release notarization uses the distributor's identity.
  if ! codesign --verify --deep --strict "$app" 2>/dev/null; then
    codesign --force --sign - "$app"
  fi
  codesign --verify --deep --strict "$app"
  stage="$(mktemp -d)"
  trap 'rm -rf "$stage"' EXIT
  mkdir -p "$stage/volume" "$bundle_dir/dmg"
  ditto "$app" "$stage/volume/CheersAI Note.app"
  ln -s /Applications "$stage/volume/Applications"
  hdiutil makehybrid -hfs -hfs-volume-name "CheersAI Note" -o "$stage/volume.dmg" "$stage/volume"
  hdiutil convert "$stage/volume.dmg" -format UDZO -o "$stage/release.dmg"
  hdiutil verify "$stage/release.dmg"
  mv "$stage/release.dmg" "$bundle_dir/dmg/CheersAI Note-$(uname -m).dmg"
elif [[ $# == 0 ]]; then
  build_bundle --bundles nsis
else
  build_bundle "$@"
fi
