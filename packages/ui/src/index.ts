//! 桌面与移动端共用的界面契约。
//!
//! 这些类型与 `cheersai_note_core::capability` 的序列化形式**一一对应**；
//! 文案与 Slogan 在此单一来源，避免各处手写漂移。改动须同步 Rust 侧并跑契约测试。

/** 主 Slogan（PRD 00.6 已敲定）。 */
export const SLOGAN = "不止安心地记录，更能智慧地提问。" as const;
/** 品牌副标（PRD v0.4.0 / CR-006）。 */
export const SLOGAN_SUB = "CheersAI Note · 对话现场的提问副驾 —— 记得下，问得深。" as const;

/** 三大核心场景（PRD 01.2）。 */
export const SCENARIOS = [
  { id: "meeting", label: "会议交流", hint: "问得准" },
  { id: "training", label: "培训学习", hint: "问得深" },
  { id: "interview", label: "采访会谈", hint: "问得透" },
] as const;

export type ScenarioId = (typeof SCENARIOS)[number]["id"];

export type Platform =
  | "macos"
  | "windows"
  | "linux"
  | "android"
  | "ios"
  | "unknown";

export type Availability = "full" | "partial" | "none";
export type BackgroundCapture = "allowed" | "restricted" | "none";
export type CapabilityLevel = "l0_full" | "l1_offline" | "l2_unsupported";

/** 与 Rust `CapabilityProfile` 序列化对齐。 */
export interface CapabilityProfile {
  platform: Platform;
  microphone: boolean;
  system_audio: Availability;
  can_record_call: boolean;
  background_capture: BackgroundCapture;
  screen_share_invisible: boolean;
  word_level_alignment: boolean;
  local_rag: boolean;
  biometric_unlock: boolean;
}

export interface KernelInfo {
  version: string;
  slogan: string;
}

/** 内核二：结构化清单条目（与 Rust `SummaryItem` 契约对齐）。 */
export type ItemKind = "decision" | "action" | "open" | "follow_up";
export interface SourceRef {
  block_index: number;
  anchor: { start_ms: number; end_ms: number };
  quote: string;
}
export interface SummaryItem {
  id: string;
  kind: ItemKind;
  text: string;
  owner: string | null;
  deadline: string | null;
  source_refs: SourceRef[];
}
export interface StructuredSummary {
  session_id: string;
  updated_at_ms: number;
  block_count: number;
  items: SummaryItem[];
}
export const ITEM_KIND_LABELS: Record<ItemKind, string> = {
  decision: "决定",
  action: "行动项",
  open: "待定",
  follow_up: "追问",
};

/** 内核三：提问条目（与 Rust `CopilotQuestion` 契约对齐）。 */
export type QuestionCategory =
  | "clarify" | "assumption" | "evidence"
  | "perspective" | "consequence" | "metacognition";
export type Perspective = "host" | "contrarian" | "novice" | "expert" | "stakeholder";
export interface CopilotQuestion {
  id: string;
  category: QuestionCategory;
  perspective: Perspective;
  text: string;
  source_refs: SourceRef[];
}
export const QUESTION_CATEGORY_LABELS: Record<QuestionCategory, string> = {
  clarify: "澄清",
  assumption: "假设",
  evidence: "证据",
  perspective: "视角",
  consequence: "后果",
  metacognition: "元认知",
};
export const PERSPECTIVE_LABELS: Record<Perspective, string> = {
  host: "主持人",
  contrarian: "反方",
  novice: "新手",
  expert: "领域专家",
  stakeholder: "利益相关方",
};

/** 会话列表（与 Rust `SessionMeta` 契约对齐）。 */
export interface SessionMeta {
  id: string;
  title: string;
  scenario: string;
  created_ms: number;
  block_count: number;
}

/** 与 Rust `CapabilityProfile::level` 同逻辑。 */
export function capabilityLevel(p: CapabilityProfile): CapabilityLevel {
  if (p.system_audio === "full") return "l0_full";
  return p.microphone ? "l1_offline" : "l2_unsupported";
}

/** 与 Rust `CapabilityLevel::message` 同文案（三端适配方案 §04.1）。 */
export function capabilityStatusMessage(level: CapabilityLevel): string {
  switch (level) {
    case "l0_full":
      return "正在采集双方声音";
    case "l1_offline":
      return "当前只能采集现场声音；线上会议请使用电脑端";
    case "l2_unsupported":
      return "系统限制，无法录制通话";
  }
}

/** 平台展示名。 */
export const PLATFORM_LABELS: Record<Platform, string> = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  android: "Android",
  ios: "iOS",
  unknown: "未知平台",
};

/** CR-004/005/007 配置与组件契约。 */
export type ModelMode = "rules" | "local" | "online";
export interface ModelConfig {
  mode: ModelMode;
  provider: string;
  model_id: string;
  endpoint: string;
  api_key_ref: string | null;
  local_install_path: string | null;
}
export interface AppConfig {
  model: ModelConfig;
  session_files_path: string;
  enable_graph: boolean;
  session_scoped_export: boolean;
  active_sensitive_terms_ref: string;
}
export interface ComponentView {
  id: "asr_pack" | "align_pack";
  label: string;
  installed: boolean;
  path: string | null;
  reason: string | null;
}
export interface ModelInstallCapability {
  can_install: boolean;
  ram_gb: number;
  free_disk_gb: number;
  supported_chip: boolean;
  reasons: string[];
}
export const MODEL_MODE_LABELS: Record<ModelMode, string> = {
  rules: "本地规则（默认）",
  local: "本地大模型（可选安装）",
  online: "在线大模型服务",
};
