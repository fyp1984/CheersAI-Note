#!/usr/bin/env bash
# 本地 CI：安装依赖 → 准备图标 → fmt + clippy + test + 前端 typecheck + 品牌守卫。
# 用法：./scripts/check.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

info() { printf '\033[1;34m[check]\033[0m %s\n' "$*"; }

info "安装前端依赖并准备图标（编译期需要）"
pnpm install
bash scripts/ensure_icons.sh

info "Rust：fmt --check"
cargo fmt --all -- --check

info "Rust：clippy（workspace）"
cargo clippy --workspace --all-targets -- -D warnings

info "Rust：test"
cargo test --workspace

info "前端：typecheck"
pnpm -C packages/platform/desktop run typecheck

info "品牌守卫：禁止未授权联名品牌表述"
term="$(printf '%s' '一堂')$(printf ' %s' 'native')"
if git grep -nI -F "$term" -- . ':!.git'; then
  printf '\033[1;31m[check]\033[0m 检测到未授权联名品牌表述，见上。\n' >&2
  exit 1
fi
info "全部通过。"
