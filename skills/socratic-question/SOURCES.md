# 苏格拉底式提问选型记录

2026-12-16 以 socratic 检索 [ClawHub 公开目录](https://clawhub.ai/api/v1/search?q=socratic)。本机缺少 clawhub CLI，使用公开 API 下载纯文本，未安装候选或运行其中的脚本。逐份对照版本清单的 SHA-256，检查 SKILL.md、技能卡和清单中提供的 LICENSE。

| 候选及固定版本 | 授权核对 | 与 Note 的适配 |
| --- | --- | --- |
| [tjboudreaux/thinking-socratic 1.0.0](https://clawhub.ai/api/v1/skills/thinking-socratic/versions/1.0.0) | 平台与技能卡均为 MIT-0 | 选用。六类按需选取，先查已有答案，追问能改变决策的缺口。保留 Note 引文格式，不引入外部工具或任务执行。 |
| [elephantjohn/socratic-questioner 0.1.0](https://clawhub.ai/api/v1/skills/socratic-questioner/versions/0.1.0) | 平台 MIT-0，技能卡与 LICENSE 为 MIT | 偏多轮引导，顺序追问不适合一次生成笔记问题。未复用。 |
| [monikazapisek/socratic-dialog 0.1.3](https://clawhub.ai/api/v1/skills/socratic-dialog/versions/0.1.3) | 平台和技能卡 MIT-0，正文 MIT | 依赖多轮立场核对，许可标注不一致。未复用。 |

中文提示词、Rust 规则和合成用例均独立编写。选中版 SKILL.md 的 SHA-256 为 `64a510f0b7ad190b2f346571f9fe36fb8b96b53d913cac97b2f7eb094af0b0b8`。

## 行为对照

| 合成原话 | 原离线追问重点 | 新离线追问重点 |
| --- | --- | --- |
| 改版导致注册率提升20% | 样本或时间段 | 能区分不同原因的证据 |
| 试点成功一次就一定能推广到10个城市 | 样本或时间段 | 会让判断改变的反例 |
| 据说客户都觉得流程太长 | 样本或时间段 | 判断来自哪次观察 |

模型提示要求先读后文再决定是否追问。离线引擎只按单段关键词判断，无法确认跨段疑点是否已解决。沿用原有触发器、引用校验和数量配置。

## 复测

从仓库根目录运行以下命令。

```sh
cargo test --locked --offline -p cheersai-note-core --lib question::
cargo test --locked --offline -p cheersai-note-core --test v05_acceptance g7_skills
cargo test --locked --offline -p cheersai-note-core --test v05_acceptance g6_question
```
