#!/usr/bin/env bash
# CheersAI Note 一键启动：环境检查 → 安装依赖 → 下载并校验模型 → 准备图标 → 启动桌面应用。
#
# 用法：
#   ./scripts/dev.sh            # 或：bash scripts/dev.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

info() { printf '\033[1;34m[dev]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[dev]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[dev]\033[0m %s\n' "$*" >&2; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "缺少依赖：$1（$2）"; }

info "环境检查"
need cargo "安装 Rust：https://rustup.rs"
need node  "安装 Node.js 20+：https://nodejs.org"
need pnpm  "安装 pnpm：npm i -g pnpm"

info "1/4 安装前端依赖（pnpm install）"
pnpm install

info "2/4 下载并校验模型（未固定哈希的条目会跳过并告警，绝不静默下载未校验权重）"
python3 scripts/fetch_models.py
python3 scripts/setup_alignment.py

info "3/4 准备应用图标"
bash scripts/ensure_icons.sh

info "4/4 启动桌面应用（tauri dev）"
pnpm -C packages/platform/desktop run tauri dev
