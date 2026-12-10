---
title: CheersAI Note 界面设计规范（DESIGN）
version: v1.0.0
status: Frozen
created: 2026-12-10
updated: 2026-12-10
source: 00. 顶层：产品定位与PRD.md v0.5.0
tags: [设计规范, Apple HIG, cheersai-ui, frontend-design]
---

# 界面设计规范

> 三规范合一，主次明确：
> - **Apple HIG（macOS）= 行为主规范**：菜单栏、侧栏/分栏、键盘优先、内容退后。
> - **cheersai-ui = 品牌 token 规范**：色彩/字体/间距/圆角/动效/无障碍取自品牌 Logo 提取值。
> - **frontend-design = 实现质量规范**：中英混排、容器 word-break、min-width:0、细节抛光。
> 冲突时：**HIG 行为 > cheersai-ui 视觉 > frontend-design 排版细节**（行为不能被视觉牺牲）。

## 01 布局（HIG）
- 三栏：侧栏（220–260）｜内容（弹性，max 760，居中）｜副驾（300，可折叠）。
- 标题栏 + 菜单栏（文件/编辑/视图/插入/工具/帮助）+ 工具栏 + 状态栏。
- 键盘优先：⌘N/⌘O/⌘S/⌘R/⌘K；Tab 焦点可达；Esc 关闭弹层。
- 内容为主角：工具栏与状态栏低存在感，正文区充足留白。
- 弹层：modal 居中、遮罩、Esc/点遮罩关闭；命令面板顶部对齐、即时筛选。

## 02 色彩（cheersai-ui，CSS 变量）
- 品牌蓝：`--brand-500 #2B62F0`、`--brand-600 #1B4FE4`（主按钮/链接）。
- 高亮黄：`--highlight-500 #FFD24A`（洞察/提示点）。
- 中性：900 #0B1220 … 50 #F9FAFB；白 #FFFFFF。
- 语义：success #16A34A / warning #D97706 / danger #DC2626 / info #2563EB。
- 明暗两套：Light 用 neutral-50/white 背景 + neutral-900 文字；Dark 用 neutral-900/800 背景 + neutral-100 文字。
- 强调色可选品牌蓝/紫/绿/黄/红，深浅各映射。

## 03 字体（cheersai-ui + frontend-design 中英混排）
- 中文优先：PingFang SC（macOS）/ Microsoft YaHei（Win）/ Noto Sans CJK。
- 英文数字：SF Pro / Inter。
- 三档独立可配：界面字体 / 正文字体 / 等宽字体（编辑器可选衬线，长文更耐读）。
- 字号阶梯：xs12/16、sm14/20、md16/24、lg18/28、xl20/30、display-sm24/32、display-md30/40。
- 正文行高 ≥1.7；标题字重 600–700。

## 04 间距与圆角（cheersai-ui 8pt）
- 刻度：0/4/8/12/16/20/24/32/40/48。
- 组件内边距：16 默认 / 24 宽松；表单项间距 12–16。
- 圆角：xs4 / sm8 / md12（默认）/ lg16（卡片/弹层）/ xl24 / pill999。
- 列表行高：44 触控友好 / 36 紧凑。

## 05 动效（cheersai-ui）
- fast 120ms（hover/press）、md 160ms（tab/下拉）、slow 240ms（弹层）。
- 曲线 `cubic-bezier(0.2,0,0,1)`；Emphasized 慎用。
- 尊重 `prefers-reduced-motion`。

## 06 组件状态（cheersai-ui，统一）
- 每个可交互组件：Default/Hover/Active/Disabled/Loading/Focus。
- Focus Ring：2px `brand-300`，与背景清晰对比。
- 主按钮 brand-600 底 + 白字；二级 white 底 + neutral-700 字 + neutral-300 边。

## 07 无障碍（cheersai-ui + HIG）
- 普通文本对比 ≥4.5:1；大号 ≥3:1。
- 不靠颜色单独传达（错误/成功必带图标+文案）。
- 可点区域 ≥44×44（触控）/ 桌面 ≥28 高。

## 08 中英混排与容器（frontend-design 强制）
- **禁止**全站统一 `word-break`。
- 标题（Hero，短）：`word-break: keep-all`。
- 卡片/列表标题（可能长）：`word-break: normal; overflow-wrap: break-word; text-wrap: pretty; line-height≥1.4`。
- 按钮/标签：短用 `nowrap`+省略；可能超 14 字则允许换行。
- **所有 flex/grid 子项 + 内层 wrapper 加 `min-width:0`**（CJK 文本溢出第一因）。
- 表格 `table-layout:fixed` + 单元格 `min-width:0`。

## 09 落地映射
- `packages/platform/desktop/src/theme.ts`：token 表（色彩/字体/字号/行距/宽度/圆角/间距），驱动 CSS 变量。
- `styles.css`：仅消费变量，不硬编码颜色。
- 验收：明暗等价、对比达标、CJK 长标题不溢出、focus 可见、动效合规。
