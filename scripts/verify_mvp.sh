#!/usr/bin/env bash
# CheersAI Note MVP（M1.5–M1.8）一键验证脚本 — 引用 PRD v0.3.0 / SDD 判据基线。
# 用法：
#   bash '应用与验证 M1.5-M1.8.sh'            # 全量验收（不含 GUI UAT）
#   bash '应用与验证 M1.5-M1.8.sh' --native-uat  # 追加真机回听延迟测试
set -euo pipefail
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != "--native-uat" ) ]]; then
  echo "用法：bash '应用与验证 M1.5-M1.8.sh' [--native-uat]" >&2
  exit 2
fi

note="/Users/FYP/Documents/WorkSpace/CheersAI/subproducts/CheersAI-Note"
cd "$note"

echo "[1/8] 内核零隐私测试（K0-1..K0-5）"
python3 scripts/test_privacy.py
cargo test --locked -p cheersai-note-core privacy

echo "[2/8] 内核一中文对齐 + 真机回听夹具（K1-1..K1-3）"
python3 scripts/test_alignment.py
cargo test --locked --release -p cheersai-note-desktop reads_only_the_selected_clip -- --nocapture
cargo test --locked -p cheersai-note-desktop real_worker_preserves -- --ignored

echo "[3/8] 内核二/三/预置/Session 单元测试（K2-*,K3-*,K4-1,K4-2）"
cargo test --locked -p cheersai-note-core

echo "[4/8] M1.8 逐条验收用例（U-K2-*,U-K3-*,U-K4-*）"
cargo test --locked -p cheersai-note-core --test mvp_acceptance

echo "[5/8] 前端类型检查与构建"
pnpm typecheck
pnpm build:ui

echo "[6/8] 图标资产核对（品牌 Logo 已替换）"
test -f packages/platform/desktop/src/assets/cheersai-logo.png
test -f packages/platform/desktop/src-tauri/icons/icon.icns
test -f packages/platform/desktop/src-tauri/icons/32x32.png
test -f packages/platform/desktop/src/assets/cheersai-master.png
echo "图标资产齐全"

echo "[7/8] 隐私审计导出能力核对"
cargo test --locked -p cheersai-note-core u_k4_5_no_silent_plaintext_submission_without_vault

if [[ "${1:-}" == "--native-uat" ]]; then
  echo "[8/8] 真机回听延迟 UAT（K1-1）"
  cargo run --locked --release -p cheersai-note-desktop \
    --features tauri/custom-protocol,replay-uat -- --replay-uat
else
  echo "[8/8] 跳过真机 UAT（加 --native-uat 开启）"
fi

echo "MVP 验证全部通过。"
