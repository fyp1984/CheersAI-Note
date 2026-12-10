# CheersAI Note

> **不止安心地记录，更能智慧地提问。**
> CheersAI Note · 对话现场的提问副驾 —— 记得下，问得深。

会议交流 · 培训学习 · 采访会谈 —— 一款**面向现场对话的本地优先笔记工具**。

不是又一个笔记库：把「记」的负担交给工具，把「问与想」的能力还给人。现场同步完成转写、清单体整理与启发式提问，让记录者从「忙于记」转为「专注于问与想」。

- 技术栈：Tauri 2（Rust 内核 + React/TS UI）· CodeMirror 6（编辑器）· sherpa-onnx（流式中文 ASR）· WhisperX（词级对齐）· AES-GCM + OS Keychain（加密）。
- 开源协议：Apache-2.0（见 [LICENSE](./LICENSE)）。

---

## 核心特性

**笔记主体**
- 本地 Markdown（`.md`）+ `assets/` 附件，默认 vault `~/Documents/CheersAI Note/`，**兼容 Obsidian**。
- 三栏布局：文件树 / 编辑器 / 可折叠副驾；源码 · 分栏 · 预览三态，分栏可拖动中间分隔线调整比例。
- 文件树对标 Obsidian：多级目录、拖拽移动（文件/目录互移、多级嵌套）、内联新建与重命名、右键菜单（副本/重命名/复制相对·绝对路径/在访达显示/在 Obsidian 打开/默认应用打开/属性/删除到废纸篓）、排序（文件名/编辑时间，升降序）、一键清理失效目录、拖到最小自动收起。
- 外观：浅色/深色/跟随系统；品牌强调色；界面/正文/等宽三类字体（从**系统已安装字体**下拉选择）；字号、行距（1–3，防预览错版）、内容宽度。
- 编辑器：行号开关、英文引号/括号自动补全（均即时生效）。
- 自动保存草稿（防抖）+ 异常关闭后重开恢复未保存内容。
- 导出：一键 PDF / Word / HTML。
- 快捷键：新建 `⌘N` · 打开 `⌘O` · 保存 `⌘S` · 录音 `⌘R` · 命令面板 `⌘K`。
- 多语言：简体中文 / English（菜单、工具栏、视图、设置、状态栏）。

**AI 副驾（以 Skill / Plugin 形态注入）**
- 语音转写：双音源（系统音 + 可选麦克风）→ VAD → sherpa-onnx 流式中文 ASR；**连续主音轨**整段保存，回放/回听；录音在已有内容上**追加**而非覆盖。
- 自动提问：苏格拉底六类 × 五视角 + **引用硬约束**（每条问题必须回指原话）。
- 清单体格式化、全文内容摘要。
- 文件命名归档：Better Notes（`NN. 短词：说明` / `YYMMDD-主题`）。
- **在线大模型**（OpenAI 兼容）：端点校验、模型名从 `/models` 动态加载、API Key 存系统钥匙串；**调用前必经 Vault 脱敏**。未配置模型或无 Vault 时给出准确引导。
- Skill 管理：内置 Better Notes / 清单体笔记 / 苏格拉底提问，可查看、编辑、导入、还原。

**隐私与安全**
- 音频不出本机；文本经 CheersAI Vault 脱敏后才出域；音频与笔记加密落盘。
- 状态栏隐私徽标；点击「提问/清单/摘要」前校验大模型配置 + 脱敏就绪。
- 预览选中文字弹浮窗：复制 / 加入敏感词库（写 Vault）。
- PIPL 结构化隐私协议（关于页内）。

---

## 快速开始

前置：Rust（[rustup](https://rustup.rs)）、Node 20+、pnpm、Python 3（模型校验）。

```bash
./scripts/dev.sh        # 安装依赖 → 下载并校验模型 → 启动桌面应用
```

若脚本没有执行权限：`chmod +x scripts/*.sh`，或 `bash scripts/dev.sh`。

### 浏览器联调（不打包即可调试）

```bash
cd packages/platform/desktop
pnpm vite               # 打开 http://localhost:5199（避开常规被占用端口）
```

非 Tauri 环境自动 mock IPC；任何渲染异常由 `ErrorBoundary` 显示堆栈，不再白屏。

### 构建安装包（瘦包，约 12 MB）

```bash
bash scripts/build-slim.sh        # 只打包应用壳 + UI + 引擎；模型/对齐包按需手动下载
./scripts/build.sh                # 全量包（含本地模型与对齐运行时）
```

产物位于 `target/release/bundle/`。模型/对齐运行时权重不入库，首次运行按引导下载并 SHA-256 校验。

---

## 目录结构

```
packages/core/src/          纯 Rust 业务内核（零平台依赖）
  capability.rs             平台能力探测
  audio_pipeline/           VAD / 缓冲 / 时间戳
  asr/                      sherpa-onnx 流式 ASR + 连续主音轨
  alignment/                WhisperX 词级对齐 / 段级降级
  kernel_zero/              隐私与出域管控：OutboundGate / Redaction / Crypto / Audit
  config/                   加密配置库（模型配置、vault/录音路径）
  components/               组件化：双层路径解析 + SHA-256 校验
  model/                    模型三态路由（本地规则 / 本地模型 / 在线）
  sensitivity/              Vault 脱敏委托
  knowledge/ summary/ question/ skill/   摘要、提问、RAG、Skill
packages/platform/desktop/  Tauri 2 桌面壳（Rust）+ React/TS 前端（CodeMirror 6）
packages/ui/                桌面与移动端共用的界面契约
skills/                     预置 Skill：清单体笔记 / 苏格拉底提问 / Better Notes
models/                     模型清单与哈希（权重不入库）
tests/fixtures/             桌面与移动端共用的行为契约
scripts/                    一键启动 / 构建 / 模型校验 / 联调冒烟 / 本地 CI
docs/                       设计规范、架构与研发文档
```

---

## 设计与不可违反的约束

界面设计规范见 [docs/DESIGN.md](./docs/DESIGN.md)：Apple HIG（桌面行为）+ CheersAI 品牌 token + 中英混排排版。

1. **内核零是唯一出域口**：音频绝不直接提交云端大模型；文本经 `cheersai vault` 脱敏后才允许出域；未配置 vault 时拦截或降级为纯本地规则，**不存在静默提交原文的路径**。
2. **脱敏复用**同级 `../CheersAI-Vault`，本项目只做 `RedactionProvider` 适配，不自行实现脱敏逻辑。
3. **双音源独立队列，绝不混流**；麦克风必须用户显式启用。
4. **逐条可回指**：每条问题/摘要必须回指原话或资料，指不回就不显示。
5. **品牌合规**：对外联名品牌表述须先取得正式授权；未授权前使用中性名。
6. **学员免费**：向全体学员免费开放全部功能，不设付费墙、不按功能分层。

---

## 开发与测试

```bash
./scripts/check.sh            # fmt + clippy + test + typecheck + 品牌守卫
cargo test --workspace        # 全量 Rust 回归
node scripts/ui-smoke.mjs     # 浏览器无头冒烟（需先 pnpm vite）
```

真机回听基准（注入测试音频，通过真实 Tauri IPC 读取并播放）：

```bash
cargo run --locked --release -p cheersai-note-desktop --features tauri/custom-protocol,replay-uat -- --replay-uat
```

贡献规范见 [CONTRIBUTING.md](./CONTRIBUTING.md)；安全说明见 [SECURITY.md](./SECURITY.md)。

---

## 已知边界

- 语音转写依赖用户手动安装扩展包（asr-pack / align-pack）；未装时明示降级并引导安装。
- 在线大模型需自备端点与 API Key；端到端脱敏依赖本机已启动 CheersAI Vault 服务。
- 知识本体 / Wiki / 图谱 / 跨设备同步**不内建**，请使用 Obsidian（应用内可一键调起）。
- Windows 安装包请在 Windows 上构建。
