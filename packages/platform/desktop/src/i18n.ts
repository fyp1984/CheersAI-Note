// 轻量多语言（反馈：语言切换未生效）。覆盖主要可见文案；组件通过 useI18n 订阅。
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
  editor: { "zh-CN": "编辑器", en: "Editor" },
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
  exportPdf: { "zh-CN": "导出 PDF…", en: "Export PDF…" },
  exportWord: { "zh-CN": "导出 Word…", en: "Export Word…" },
  exportHtml: { "zh-CN": "导出 HTML…", en: "Export HTML…" },
  notSaved: { "zh-CN": "未保存", en: "Unsaved" },
  unsavedNote: { "zh-CN": "未打开笔记", en: "No note open" },
  localPrivacy: { "zh-CN": "本地存储 · 脱敏后调用模型", en: "Local · redacted before model" },
  words: { "zh-CN": "字", en: "chars" },
  version: { "zh-CN": "版本", en: "Version" },
  autoUpdate: { "zh-CN": "自动更新", en: "Auto update" },
  account: { "zh-CN": "你的账户", en: "Your account" },
  getHelp: { "zh-CN": "获取帮助", en: "Get help" },
  clearCache: { "zh-CN": "清空缓存", en: "Clear cache" },
  checkUpdate: { "zh-CN": "检查更新", en: "Check for updates" },
  basicColor: { "zh-CN": "基础色", en: "Base color" },
  accentColor: { "zh-CN": "强调色", en: "Accent color" },
  buttonStyle: { "zh-CN": "按钮样式", en: "Button style" },
  fontSize: { "zh-CN": "正文字号", en: "Font size" },
  lineHeight: { "zh-CN": "行距", en: "Line height" },
  contentWidth: { "zh-CN": "内容宽度", en: "Content width" },
  defaultView: { "zh-CN": "默认视图", en: "Default view" },
  showLineNumbers: { "zh-CN": "显示行号", en: "Show line numbers" },
  vaultPath: { "zh-CN": "vault 路径", en: "Vault path" },
  audioDir: { "zh-CN": "录音目录", en: "Audio folder" },
  openInObsidian: { "zh-CN": "在 Obsidian 中打开", en: "Open in Obsidian" },
  modelSource: { "zh-CN": "模型来源", en: "Model source" },
  endpoint: { "zh-CN": "服务端点", en: "Endpoint" },
  modelName: { "zh-CN": "模型名", en: "Model name" },
  saveConfig: { "zh-CN": "保存配置", en: "Save config" },
  testConn: { "zh-CN": "测试连通性", en: "Test connection" },

  saved: { "zh-CN": "已保存", en: "Saved" },
};

export type I18n = { locale: Locale; t: (key: keyof typeof dict | string) => string };

export const I18nContext = createContext<I18n>({ locale: "zh-CN", t: (k) => dict[k]?.["zh-CN"] ?? String(k) });

export function makeI18n(locale: Locale): I18n {
  return { locale, t: (k) => (typeof k === "string" && dict[k] ? dict[k][locale] : String(k)) };
}

export function useI18n(): I18n {
  return useContext(I18nContext);
}
