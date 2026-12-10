# 参与贡献 CheersAI Note

感谢参与！本项目是**中等优先级开源项目**（见 `03_研发/01. 开源项目研发推进方案.md`）。
请先读仓库根 `README.md` 与「权威文档」列表，再动代码。

## 铁律（PR 一票否决）

1. **内核零不可绕过**：任何调用大模型的路径必须经 `cheersai_note_core::kernel_zero::OutboundGate`。
   禁止新增绕过 `OutboundGate` 的直接出域调用；禁止让 `LlmRequest` 携带音频。
2. **不新增脱敏实现**：文本脱敏复用 `../CheersAI-Vault`，本项目只做 `RedactionProvider` 适配。
3. **双音源不混流**：麦克风必须是用户显式启用。
4. **引用硬约束**：提问/摘要条目必须能回指原话或资料，指不回即丢弃，不落库。
5. **品牌合规**：未取得联名授权前，代码、注释、README、Skill 模板一律**不得**出现联名品牌
   表述（即「native」品牌名与联名标识）；内容型 Skill 一律用中性名。CI 有守卫任务自动拦截。
6. **学员免费**：不得引入付费墙或按功能分层。

## 分支与提交

- 分支：`main`（稳定）/ `develop`（开发）/ `feature/*` / `release/*`。
- 提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/)。
- 提交前本地跑：`./scripts/check.sh`（fmt + clippy + test + 前端 typecheck）。

## PR 门槛

- CI 通过：fmt / clippy / test / typecheck / build。
- 至少一项**行为契约测试**：桌面与移动端跑同一份 `tests/fixtures/*`，防止平台实现漂移。
- 涉及内核零的改动必须附抓包或审计日志断言。

## 议题模板

区分 `bug` / `内核缺陷` / `Skill 贡献`。**内核零相关问题最高优先级**。
