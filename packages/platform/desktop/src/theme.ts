// 主题系统（DESIGN.md）：cheersai-ui 品牌 token + Apple HIG 桌面形态 + CSS 变量。
import { invoke } from "@tauri-apps/api/core";

export type ThemeMode = "light" | "dark" | "system";

export interface ThemeConfig {
  mode: ThemeMode;
  accent: "brand" | "purple" | "green" | "amber" | "red";
  fontUI: string;
  fontBody: string;
  fontMono: string;
  fontSize: number;
  lineHeight: number;
  maxWidth: number;
  showLineNumbers: boolean;
  autoPunctuation: boolean;
}

export const DEFAULT_THEME: ThemeConfig = {
  mode: "system",
  accent: "brand",
  fontUI: '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", -apple-system, sans-serif',
  fontBody: '"PingFang SC", "Songti SC", "Noto Serif CJK SC", Georgia, serif',
  fontMono: '"SF Mono", "JetBrains Mono", "Cascadia Code", Menlo, monospace',
  fontSize: 16,
  lineHeight: 1.75,
  maxWidth: 760,
  showLineNumbers: true,
  autoPunctuation: true,
};

// cheersai-ui 品牌蓝，明暗各一档
const ACCENTS: Record<ThemeConfig["accent"], { light: string; dark: string }> = {
  brand: { light: "#1B4FE4", dark: "#4A7CFF" }, // brand-600 / brand-400
  purple: { light: "#6D3BE4", dark: "#A78BFA" },
  green: { light: "#15803D", dark: "#4ADE80" },
  amber: { light: "#B45309", dark: "#FBBF24" },
  red: { light: "#DC2626", dark: "#F87171" },
};

function systemIsDark(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

/** 应用主题（DESIGN.md §01/§02）：CSS 变量，不使用 !important。 */
export function applyTheme(cfg: ThemeConfig): void {
  const dark = cfg.mode === "dark" || (cfg.mode === "system" && systemIsDark());
  const root = document.documentElement;
  root.dataset.theme = dark ? "dark" : "light";
  // cheersai-ui neutral 阶：Dark 用 900/800，Light 用 50/white。
  const p = dark
    ? { bg: "#0B1220", surface: "#111A2C", raised: "#16233A", text: "#EAECF0", muted: "#98A2B3", faint: "#667085", border: "#2A3447" }
    : { bg: "#FFFFFF", surface: "#F9FAFB", raised: "#FFFFFF", text: "#0B1220", muted: "#667085", faint: "#98A2B3", border: "#D0D5DD" };
  const accent = ACCENTS[cfg.accent]?.[dark ? "dark" : "light"] ?? ACCENTS.brand.light;
  const vars: Record<string, string> = {
    "--bg": p.bg, "--surface": p.surface, "--raised": p.raised,
    "--text": p.text, "--muted": p.muted, "--faint": p.faint, "--border": p.border,
    "--accent": accent, "--accent-soft": dark ? "#16233A" : "#EFF4FF",
    "--highlight": "#FFD24A",
    "--danger": "#DC2626", "--success": "#16A34A", "--warning": "#D97706", "--info": "#2563EB",
    "--font-ui": cfg.fontUI, "--font-body": cfg.fontBody, "--font-mono": cfg.fontMono,
    "--font-size": `${cfg.fontSize}px`, "--line-height": String(cfg.lineHeight),
    "--max-width": `${cfg.maxWidth}px`,
    "--radius-xs": "4px", "--radius-sm": "8px", "--radius-md": "12px", "--radius-lg": "16px", "--radius-xl": "24px",
    "--space-1": "4px", "--space-2": "8px", "--space-3": "12px", "--space-4": "16px",
    "--space-5": "24px", "--space-6": "32px", "--space-7": "40px", "--space-8": "48px",
    "--dur-fast": "120ms", "--dur-md": "160ms", "--dur-slow": "240ms",
    "--ease": "cubic-bezier(0.2,0,0,1)",
  };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
}

export async function loadTheme(): Promise<ThemeConfig> {
  try {
    const saved = await invoke<Partial<ThemeConfig>>("theme_load");
    if (!saved) return DEFAULT_THEME;
    return { ...DEFAULT_THEME, ...saved } as ThemeConfig;
  } catch {
    return DEFAULT_THEME;
  }
}

export async function saveTheme(cfg: ThemeConfig): Promise<void> {
  try { await invoke("theme_save", { cfg }); } catch { /* 浏览器预览忽略 */ }
}
