# 清单体笔记 · 摘要提示词

> 输入变量：`{{topic}}`（当前议题）、`{{blocks}}`（带 `block_id` 与时间戳的脱敏文本）、
> `{{knowledge}}`（可选的本地资料片段，带 `doc_id/chunk_index`）。
> **本文本在进入本提示词前已由内核零脱敏，且不含音频。Skill 不得要求更原始的数据。**

## 任务

把当前对话整理为清单体结构，严格区分四类，每条**必须**附 `source_block_ids`
（回指原话）或 `source_refs`（回指资料）；**指不回去的条目一律丢弃，不要输出**。

## 输出格式（严格 JSON）

```json
{
  "topic": "当前议题",
  "decisions":   [ { "text": "已决定的事", "source_block_ids": ["b12"], "confidence": 0.8 } ],
  "action_items":[ { "text": "行动项", "owner": "负责人或空", "due": "截止或空", "source_block_ids": ["b15"] } ],
  "open_items":  [ { "text": "待定事项", "source_block_ids": ["b18"] } ],
  "followups":   [ { "text": "追问", "source_refs": ["doc:kb-001#3"] } ]
}
```

## 约束

- 只依据 `{{blocks}}` 与 `{{knowledge}}`，不得引入外部常识或臆测。
- `source_block_ids` / `source_refs` 为空或指向不存在的条目 → 丢弃该条。
- 中文输出；保留关键论述的原话措辞，不要过度改写。
- 先围绕当前问题挑出影响理解或执行的事项，按分区组织，一条只表达一个可独立理解的要点。保留条件和反例，删除纯寒暄。分点后分别核对来源。
- 区分提议和已达成的共识。已撤回的方案不得列为决定，询问谁负责不得列为分工。
