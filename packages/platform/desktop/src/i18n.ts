// 轻量多语言（简体中文 / English）。
// 两套查表：
//   t(key)  —— 键值表，用于结构稳定的短词；
//   tr(zh)  —— 以「中文原文」为键的整句表，用于覆盖代码中已有的中文文案。
// 组件通过 useI18n() 订阅；切语言时由 App 重新 provide 触发重渲染。
import { createContext, useContext } from "react";

export type Locale = "zh-CN" | "en";
export const LOCALES: { id: Locale; label: string }[] = [
  { id: "zh-CN", label: "简体中文" },
  { id: "en", label: "English" },
];

const dict: Record<string, { "zh-CN": string; en: string }> = {
  file: { "zh-CN": "文件", en: "File" },
  edit: { "zh-CN": "编辑", en: "Edit" },
  view: { "zh-CN": "视图", en: "View" },
  format: { "zh-CN": "格式", en: "Format" },
  insert: { "zh-CN": "插入", en: "Insert" },
  tools: { "zh-CN": "工具", en: "Tools" },
  help: { "zh-CN": "帮助", en: "Help" },
  newNote: { "zh-CN": "新建笔记", en: "New note" },
  open: { "zh-CN": "打开", en: "Open" },
  save: { "zh-CN": "保存", en: "Save" },
  ask: { "zh-CN": "提问", en: "Ask" },
  checklist: { "zh-CN": "清单", en: "Checklist" },
  summary: { "zh-CN": "摘要", en: "Summary" },
  source: { "zh-CN": "源码", en: "Source" },
  split: { "zh-CN": "分栏", en: "Split" },
  preview: { "zh-CN": "预览", en: "Preview" },
  settings: { "zh-CN": "设置", en: "Settings" },
  login: { "zh-CN": "登录", en: "Sign in" },
  privacy: { "zh-CN": "隐私", en: "Privacy" },
  about: { "zh-CN": "关于", en: "About" },
  appearance: { "zh-CN": "外观", en: "Appearance" },
  editorTab: { "zh-CN": "编辑器", en: "Editor" },
  filesLinks: { "zh-CN": "文件与链接", en: "Files & links" },
  hotkeys: { "zh-CN": "快捷键", en: "Hotkeys" },
  corePlugins: { "zh-CN": "核心插件", en: "Core plugins" },
  skills: { "zh-CN": "技能", en: "Skills" },
  aiModel: { "zh-CN": "AI 与模型", en: "AI & model" },
  language: { "zh-CN": "语言", en: "Language" },
  close: { "zh-CN": "关闭", en: "Close" },
  record: { "zh-CN": "录音", en: "Record" },
  stop: { "zh-CN": "停止", en: "Stop" },
  notes: { "zh-CN": "笔记", en: "Notes" },
  notSaved: { "zh-CN": "未保存", en: "Unsaved" },
  saved: { "zh-CN": "已保存", en: "Saved" },
  unsavedNote: { "zh-CN": "未打开笔记", en: "No note open" },
  localPrivacy: { "zh-CN": "正文与草稿为明文 · 注意共享风险", en: "Plaintext notes and drafts · check sharing" },
  words: { "zh-CN": "字", en: "chars" },
};

/** 键值表的反向索引：中文原文 → 各语言（供 tr 兜底，避免短词重复维护）。 */
const reverseZh: Record<string, { "zh-CN": string; en: string }> = {};
for (const v of Object.values(dict)) reverseZh[v["zh-CN"]] = v;

/**
 * 中文原文 → 英文。键就是界面上可见的中文句子（含标点）。
 * 找不到时原样返回中文，保证中文环境永远正常。
 */
const zhToEn: Record<string, string> = {
  "加粗": "Bold",
  "斜体": "Italic",
  "行内代码": "Inline code",
  "搜索笔记": "Search notes",
  "搜索文件名或路径": "Search names and paths",
  "无匹配笔记": "No matching notes",
  "录音来源": "Recording source",
  "请先取得录音同意": "Obtain consent before recording",
  "音轨": "Track",
  "导出当前音轨为未加密的 WAV 文件": "Export current track as an unencrypted WAV",
  "系统声 + 麦克风": "System + mic",
  "仅麦克风": "Mic only",
  "仅系统声": "System only",
  "分段": "Segments",
  "在此切分": "Split here",
  "导出 WAV": "Export WAV",
  "重试保存": "Retry save",
  "处理中…": "Processing\u2026",
  "区分说话人": "Speakers",
  "保存中…": "Saving\u2026",
  "录音安全": "Recording security",
  "有权限的应用可读取或同步明文内容。录音与回听索引加密，导出 WAV 为明文。": "Other apps may read or sync plaintext. Recordings and indexes are encrypted. WAV exports are not.",
  "已导出 WAV": "WAV exported",
  "请先停止并保存当前录音": "Stop and save your recording first",
  "请先新建笔记，再开始录音": "Create a note before recording",
  "新会议": "New meeting",
  "清单体笔记": "Checklist notes",
  // 通用
  "载入中…": "Loading…",
  "不止安心地记录": "Record with peace of mind",
  "更能智慧地提问": "Ask with greater depth",
  "不止安心地记录，更能智慧地提问。": "Record with peace of mind, ask with greater depth.",
  "取消": "Cancel",
  "确定": "OK",
  "关闭": "Close",
  "保存": "Save",
  "删除": "Delete",
  "重命名": "Rename",
  "属性": "Properties",
  "复制": "Copy",
  "刷新": "Refresh",
  "应用": "Apply",
  "打开": "Open",
  "清理": "Clear",
  "管理": "Manage",
  "选择…": "Choose…",
  "还原": "Revert",
  "导入技能…": "Import skill…",
  "搜索": "Search",
  "设置": "Settings",
  "登录": "Sign in",
  "关于": "About",
  "录音": "Record",
  "笔记": "Notes",
  "隐私": "Privacy",
  "导出": "Export",
  "排序": "Sort",

  // 菜单 / 工具栏 / 播放条
  "新建笔记": "New note",
  "新笔记": "New note",
  "打开文件": "Open file",
  "导出 PDF…": "Export PDF…",
  "导出 Word…": "Export Word…",
  "导出 HTML…": "Export HTML…",
  "在 Obsidian 中打开": "Open in Obsidian",
  "撤销": "Undo",
  "重做": "Redo",
  "关闭文件树": "Close file tree",
  "显示文件树": "Show file tree",
  "命令面板": "Command palette",
  "清单体格式化": "Format as checklist",
  "AI推荐提问": "AI questions",
  "全文内容摘要": "Full summary",
  "暂停录音": "Pause recording",
  "继续录音": "Resume recording",
  "开始录音": "Start recording",
  "停止录音": "Stop recording",
  "关于 CheersAI Note": "About CheersAI Note",
  "隐私协议": "Privacy policy",
  "暂停": "Pause",
  "拖动调整左右宽度": "Drag to resize panes",
  "继续": "Resume",
  "暂停播放": "Pause playback",
  "播放": "Play",
  "速度": "Speed",
  "复制绝对路径": "Copy absolute path",
  "已复制绝对路径": "Absolute path copied",
  "已复制相对路径": "Relative path copied",
  "已复制": "Copied",
  "已加入敏感词库": "Added to sensitive terms",
  "加入敏感词库": "Add to sensitive terms",
  "输入命令…": "Type a command…",
  "录音/暂停": "Record / pause",
  "新建笔记  ⌘N": "New note  ⌘N",
  "打开文件  ⌘O": "Open file  ⌘O",
  "保存  ⌘S": "Save  ⌘S",
  "命令面板  ⌘K": "Command palette  ⌘K",
  "请先新建或打开笔记": "Create or open a note first",
  "请先打开一篇笔记": "Open a note first",
  "已是最新": "Already up to date",
  "已新建": "Note created",
  "已恢复未保存的草稿": "Recovered an unsaved draft",
  "录音已保存": "Recording saved",

  // 关于页
  "对话现场的提问副驾 —— 记得下，问得深。": "The in-conversation copilot — record it, then ask deeper.",
  "产品介绍": "About the product",
  "CheersAI Note 是一款面向现场对话的本地优先笔记工具。它把双通道采集、实时转写、词级回听、清单体笔记做扎实，同时在对话进行中基于现场内容推问题、给依据，把「问与想」的能力还给人。":
    "CheersAI Note is a local-first notebook for live conversations. It does dual-source capture, real-time transcription, sentence-level replay and checklist notes well — and while the conversation is still running it surfaces questions and evidence, giving the thinking back to the human.",
  "音频不出本机，文本经 CheersAI Vault 脱敏后才调用模型；笔记为本地 Markdown，兼容 Obsidian。":
    "Audio never leaves this machine. Text is redacted by CheersAI Vault before any model call. Notes are local Markdown, compatible with Obsidian.",
  "隐私承诺": "Privacy commitment",
  "详见文件底部「隐私政策」。": "See the privacy policy at the bottom of this document.",
  "隐私政策": "Privacy policy",

  // 设置：关于分区
  "版本": "Version",
  "检查更新": "Check for updates",
  "自动更新": "Auto update",
  "关闭后将不会自动更新。": "When off, updates will not be installed automatically.",
  "语言": "Language",
  "更改界面语言。": "Change the interface language.",
  "你的账户": "Your account",
  "已登录": "Signed in",
  "未登录（本地功能不受影响）": "Not signed in (local features unaffected)",
  "获取帮助": "Get help",
  "查看使用帮助与文档。": "View help and documentation.",
  "清空缓存": "Clear cache",
  "清理草稿与临时缓存（不影响笔记）。": "Clear drafts and temporary cache (notes are untouched).",
  "在左下角登录按钮处登录": "Sign in from the bottom-left button",
  "帮助文档：见项目 README": "Help: see the project README",
  "已清理缓存": "Cache cleared",
  "清理失败": "Failed to clear",

  // 设置：外观
  "基础色": "Base color",
  "跟随系统": "System",
  "浅色": "Light",
  "深色": "Dark",
  "强调色": "Accent color",
  "品牌蓝": "Brand blue",
  "紫": "Purple",
  "绿": "Green",
  "琥珀": "Amber",
  "红": "Red",
  "按钮样式": "Button style",
  "图标 + 文字": "Icon + text",
  "仅图标": "Icon only",
  "仅文字": "Text only",
  "界面字体": "UI font",
  "正文字体": "Body font",
  "等宽字体": "Mono font",
  "正文字号": "Font size",
  "行距": "Line height",
  "内容宽度": "Content width",

  // 设置：编辑器
  "默认视图": "Default view",
  "显示行号": "Show line numbers",
  "自动补全英文字符/括号": "Auto-close quotes & brackets",

  // 设置：文件与链接
  "笔记存储目录": "Note storage folder",
  "智能笔记":"Generated notes",
  "应用（不迁移旧文件）": "Apply (no migration)",
  "录音目录": "Audio folder",
  "默认：笔记存储目录/assets": "Default: Note folder/assets",
  "录音目录已保存": "Audio folder saved",
  "已切换笔记存储目录：": "Note folder changed: ",
  "已尝试调起 Obsidian": "Tried to open Obsidian",
  "本地资源目录": "Local assets folder",
  "已应用本地资源": "Local assets applied",
  "已安装": "Installed",
  "本机转写组件": "Local transcription pack",
  "词级对齐增强包": "Word-level alignment pack",
  "未安装": "Not installed",

  // 设置：快捷键
  "录音 / 暂停 / 继续": "Record / pause / resume",

  // 设置：核心插件 / 技能
  "内置": "Built-in",
  "用户": "User",
  "技能已保存": "Skill saved",
  "未选择目录（浏览器预览不支持）": "No folder selected (not supported in browser preview)",

  // 设置：AI 与模型
  "模型来源": "Model source",
  "在线大模型": "Online LLM",
  "本地规则": "Local rules",
  "本地大模型（可选安装）": "Local LLM (optional)",
  "服务端点": "Endpoint",
  "模型名": "Model name",
  "点右侧刷新从服务器加载": "Click refresh to load from server",
  "已保存（系统钥匙串）": "Saved (Keychain)",
  "存入系统钥匙串": "Store in Keychain",
  "保存配置": "Save config",
  "测试连通性": "Test connection",
  "加载中…": "Loading…",
  "刷新模型列表": "Refresh model list",
  "测试中…": "Testing…",
  "模型配置已保存": "Model config saved",
  "在线模型调用前必经 Vault 脱敏；未配置 Vault 会自动降级为本地规则引擎。":
    "Online calls are always redacted by Vault first; without Vault it falls back to the local rules engine.",
  "请填写服务端点（例如 https://api.openai.com/v1/chat/completions）":
    "Please fill in the endpoint (e.g. https://api.openai.com/v1/chat/completions)",
  "端点格式错误：需以 https:// 或 http:// 开头": "Invalid endpoint: must start with https:// or http://",
  "出于安全，远程端点须为 https": "For safety, remote endpoints must use https",
  "请选择或填写模型名称": "Please select or enter a model name",
  "未返回模型（请检查 Key/端点）": "No models returned (check key / endpoint)",

  // 登录
  "不登录也能使用全部本地功能。": "All local features work without signing in.",
  "服务端地址": "Server URL",
  "地址": "Address",
  "微信扫码登录": "Sign in with WeChat",
  "获取二维码": "Get QR code",
  "确认登录": "Confirm sign-in",
  "请用微信扫码": "Scan the QR code with WeChat",
  "等待确认": "Waiting for confirmation",
  "GitHub、手机号：后续支持": "GitHub / phone: coming later",

  // 文件树
  "新建文件夹": "New folder",
  "全部展开": "Expand all",
  "全部折叠": "Collapse all",
  "清理失效条目（空目录）": "Prune empty folders",
  "文件夹名": "Folder name",
  "笔记标题": "Note title",
  "还没有笔记，点「＋」新建": "No notes yet — click + to create one",
  "在新标签页中打开": "Open in new tab",
  "创建副本": "Duplicate",
  "复制相对路径": "Copy relative path",
  "使用默认应用打开": "Open with default app",
  "在访达中显示": "Reveal in Finder",
  "已创建副本": "Duplicate created",
  "已重命名": "Renamed",
  "已新建文件夹": "Folder created",
  "已新建笔记": "Note created",
  "已移入废纸篓": "Moved to Trash",
  "已移动": "Moved",
  "已清理空目录": "Empty folders pruned",
  "文件名 (A-Z)": "Name (A–Z)",
  "文件名 (Z-A)": "Name (Z–A)",
  "编辑时间 (新→旧)": "Modified (new→old)",
  "编辑时间 (旧→新)": "Modified (old→new)",
  "路径：": "Path: ",
  "大小：": "Size: ",
  "修改：": "Modified: ",
  "字节": "bytes",
  "删除「": "Delete \"",
  "」？将移入废纸篓（可恢复）。": "\"? It will be moved to Trash (recoverable).",
};

export type I18n = {
  locale: Locale;
  /** 键值表查询 */
  t: (key: string) => string;
  /** 中文原文 → 目标语言（找不到时原样返回） */
  tr: (zh: string) => string;
};

const fallback: I18n = {
  locale: "zh-CN",
  t: (k) => dict[k]?.["zh-CN"] ?? String(k),
  tr: (z) => z,
};

export const I18nContext = createContext<I18n>(fallback);

export function makeI18n(locale: Locale): I18n {
  return {
    locale,
    t: (k) => (dict[k] ? dict[k][locale] : String(k)),
    tr: (zh) => {
      if (locale === "zh-CN") return zh;
      return zhToEn[zh] ?? reverseZh[zh]?.en ?? zh;
    },
  };
}

export function useI18n(): I18n {
  return useContext(I18nContext);
}
