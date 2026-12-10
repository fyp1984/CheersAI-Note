# Better Notes · 归档提示词

> 输入变量：`{{title}}`、`{{summary_json}}`（清单体结构）、`{{media}}`（加密录音附件引用）。

## 任务

将清单体结果渲染为可归档的 Markdown，并给出命名建议。

## 命名规则（见 skill.yaml `naming`）

- 主规则：`NN. 短词：说明`（**全角冒号**，`NN` 为阅读顺序，项目内平铺）。
- 备选：`YYMMDD-主题`（无项目上下文时）。
- 置信度 < `0.9` → 输出 `needs_review: true`，交由人工确认，**不自动落盘**。

## 渲染约束

- 媒体附件以**相对链接**引用（媒体入 `assets/`），保证 Obsidian / 纯文本编辑器可点开。
- 保留每条决定/行动项的 `source_block_ids`，渲染为可点击的时间锚点。
- 规范冲突处理：本 Skill 为「会议笔记库」主规范；PARA 库改用 lint 规范（见 PRD 附录 A），
  归档到不同库时按目标库转换，不混用两套。

## 输出格式

```json
{ "filename": "12. 增长复盘：复购归因", "needs_review": false, "markdown": "…" }
```
