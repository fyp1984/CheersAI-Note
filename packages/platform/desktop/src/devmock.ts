// 浏览器联调 mock（仅当非 Tauri 环境时启用）：让 UI 在 vite dev 可直接跑，便于看真实报错。
// 打包后（Tauri）不走此处。
export function installDevMock(): void {
  if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) return; // 真机不 mock
  const w = window as unknown as Record<string, unknown>;

  const sampleTree = [
    { name: "产品会议", rel: "产品会议", is_dir: true, children: [
      { name: "2026-12-10 晨会.md", rel: "产品会议/2026-12-10 晨会.md", is_dir: false, children: [], modified_ms: Date.now(), size: 320 },
    ], modified_ms: Date.now(), size: 0 },
    { name: "2026-12-09 周会.md", rel: "2026-12-09 周会.md", is_dir: false, children: [], modified_ms: Date.now(), size: 280 },
  ];
  const content = "# 2026-12-10 晨会\n\n## 原文转写\n今天决定把压测提前，张三负责跟进。\n\n## 清单体格式化\n\n## AI推荐提问\n\n## 全文内容摘要\n";

  const theme = { mode: "system", accent: "brand", fontUI: "", fontBody: "", fontMono: "", fontSize: 16, lineHeight: 1.75, maxWidth: 760 };

  const handlers: Record<string, (a: Record<string, unknown>) => unknown> = {
    theme_load: () => theme,
    theme_save: () => undefined,
    note_tree: () => sampleTree,
    note_open: () => content,
    note_new: (a) => ({ path: `新会议 ${a.title}.md`, rel: `新会议 ${a.title}.md` }),
    note_save: () => undefined,
    note_delete: () => undefined,
    note_rename: (a) => a.newName,
    note_props: () => ({ path: "/Users/me/Documents/CheersAI Note/示例.md", rel: "示例.md", size: 100, modified_ms: Date.now(), is_dir: false }),
    vault_path: () => "/Users/me/Documents/CheersAI Note",
    vault_set: (a) => a.dir,
    component_list: () => [
      { id: "asr_pack", label: "本机转写组件", installed: true, reason: null },
      { id: "align_pack", label: "词级对齐增强包", installed: false, reason: "未安装" },
    ],
    component_local_root: () => null,
    component_set_local_root: () => [],
    config_load: () => ({ model: { mode: "online", endpoint: "https://api.example.com", model_id: "gpt-4o-mini" } }),
    config_save: () => undefined,
    model_key_has: () => false,
    model_key_set: () => undefined,
    ai_generate_questions: () => ({ section: "AI推荐提问", content: "1. [澄清] 压测提前到什么时候？", count: 1, engine: "rules" }),
    ai_generate_checklist: () => ({ section: "清单体格式化", content: "### 决定\n- 压测提前", count: 1, engine: "rules" }),
    ai_generate_summary: () => ({ section: "全文内容摘要", content: "本次会议决定压测提前。", count: 1, engine: "rules" }),
    login_state: () => ({ kind: "anonymous" }),
    login_server_get: () => null,
    login_server_set: () => undefined,
    obsidian_open: () => "obsidian",
    start_capture: () => 0,
    stop_capture: () => undefined,
    list_fonts: () => ["PingFang SC", "Songti SC", "Heiti SC", "SF Pro", "Helvetica Neue", "Georgia", "Times New Roman", "JetBrains Mono", "Menlo"],
    export_html: () => undefined,
    export_word: () => undefined,
    export_pdf: () => undefined,
    draft_save: () => undefined,
    draft_take: () => null,
    draft_clear: () => undefined,
    draft_clear_all: () => undefined,
    pause_capture: () => undefined,
    audio_dir_get: () => "/Users/me/Audio/CheersAI-Note",
    audio_dir_set: () => undefined,
    locale_get: () => "zh-CN",
    locale_set: () => undefined,
    replay_master_rate: () => 48000,
    replay_export_wav: () => undefined,
    replay_master: () => new ArrayBuffer(32000),
    replay_all: () => new ArrayBuffer(32000),
    note_mkdir: () => undefined,
    note_move: () => undefined,
    ai_precheck: () => ({ model_configured: true, vault_ready: true, message: "ready" }),
    vault_add_sensitive_term: () => undefined,
    note_prune: () => sampleTree,

    note_duplicate: () => "副本.md",
    note_reveal: () => undefined,
    note_open_default: () => undefined,
    model_list: () => ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"],

    model_test: () => "可达（HTTP 200）",
    skill_list: () => [
      { id: "better-notes", name: "Better Notes", version: "1.0.0", format: "markdown", content: "id: better-notes\nname: Better Notes\nversion: 1.0.0\n", source: "builtin" },
      { id: "yitang-checklist-notes", name: "清单体笔记", version: "1.0.0", format: "checklist", content: "id: yitang-checklist-notes\nname: 清单体笔记\n", source: "builtin" },
      { id: "socratic-question", name: "苏格拉底提问", version: "1.0.0", format: "question-list", content: "id: socratic-question\nname: 苏格拉底提问\n", source: "builtin" },
    ],
    skill_read: (a) => ({ id: a.id, name: "x", version: "1.0.0", format: "markdown", content: "", source: "builtin" }),
    skill_save: () => undefined,
    skill_import: () => ({ id: "imported", name: "导入的技能", version: "1.0.0", format: "markdown", content: "", source: "user" }),
    component_probe_url: () => 200,
  };

  w.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args: Record<string, unknown> = {}) => {
      const h = handlers[cmd];
      if (h) return Promise.resolve(h(args));
      return Promise.resolve(undefined);
    },
    transformCallback: () => 0,
  };
}
