import test from "node:test";
import assert from "node:assert/strict";
import { message } from "../src/messages.ts";

for (const [zh, en] of [
  ["非法路径", "Invalid path"],
  ["录音已锁定，请先解锁", "Recording locked. Unlock it first."],
  ["Error: 没有可停止的录音", "Error: No active recording to stop"],
  ["未检测到说话人", "No speakers detected"],
  ["已启用", "Enabled"],
  ["已加载 1 个模型", "Loaded 1 model"],
  ["已加载 12 个模型", "Loaded 12 models"],
  ["可达（HTTP 200）", "Reachable (HTTP 200)"],
  ["可达（HTTP 401，鉴权/路径可能需调整）", "Reachable (HTTP 401, check authentication or path)"],
  ["已导入 已保存", "Imported 已保存"],
  ["已切换 vault：/笔记/非法路径", "Switched vault: /笔记/非法路径"],
  ["不可达：错误 42\n/tmp/a", "Unreachable: 错误 42\n/tmp/a"],
  ["mic 音轨保存失败：EIO", "mic track save failed: EIO"],
  ["system 音轨写入失败，请重试保存：EIO", "system track write failed, retry saving: EIO"],
  ["已生成 2 条「AI推荐提问」（在线模型·已脱敏）", "Generated 2 · AI questions (online model, redacted)"],
  ["本地模型 模型-A（可选安装）", "Local model 模型-A (optional)"],
  ["导出 PDF", "Export PDF"],
  ["SHA-256 校验失败：期望 abc，实际 def", "SHA-256 mismatch: expected abc, got def"],
]) {
  test(zh, () => {
    for (const input of [zh, en]) {
      assert.equal(message(input, "en"), en);
      assert.equal(message(input, "zh-CN"), zh);
    }
  });
}

test("unknown diagnostics and embedded phrases stay intact", () => {
  for (const input of ["", "__proto__", "constructor", "Error: EIO 42\n  文件不存在", "  已保存 ", "# 已保存\n正文", "/tmp/录音已锁定.md"]) {
    for (const locale of ["zh-CN", "en"]) assert.equal(message(input, locale), input);
  }
});
