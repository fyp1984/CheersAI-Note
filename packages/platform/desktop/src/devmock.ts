import topicPrompt from "../../../../skills/topic-notes/prompts/meeting.md?raw";
import checklistPrompt from "../../../../skills/yitang-checklist-notes/prompts/extractive.md?raw";
import socraticPrompt from "../../../../skills/socratic-question/prompts/socratic.md?raw";
import interviewPrompt from "../../../../skills/socratic-question/prompts/interview.md?raw";
import decisionPrompt from "../../../../skills/socratic-question/prompts/decision.md?raw";
import riskPrompt from "../../../../skills/socratic-question/prompts/risk.md?raw";
import type { TreeNode } from "./FileTree";
import notesYaml from "../../../../skills/better-notes/skill.yaml?raw";
import checklistYaml from "../../../../skills/yitang-checklist-notes/skill.yaml?raw";
import questionsYaml from "../../../../skills/socratic-question/skill.yaml?raw";
// 浏览器联调 mock（仅当非 Tauri 环境时启用）：让 UI 在 vite dev 可直接跑，便于看真实报错。
// 打包后（Tauri）不走此处。
export function installDevMock(): void {
  if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) return; // 真机不 mock
  const w = window as unknown as Record<string, unknown>;

  const sampleTree:TreeNode[] = [
    { name: "产品会议", rel: "产品会议", is_dir: true, children: [
      { name: "2026-12-10 晨会.md", rel: "产品会议/2026-12-10 晨会.md", is_dir: false, children: [], modified_ms: Date.now(), size: 320 },
    ], modified_ms: Date.now(), size: 0 },
    { name: "2026-12-09 周会.md", rel: "2026-12-09 周会.md", is_dir: false, children: [], modified_ms: Date.now(), size: 280 },
  ];
  const content = "# 2026-12-10 晨会\n\n## 原文转写\n今天决定把压测提前，张三负责跟进。\n\n## 清单体格式化\n\n## AI推荐提问\n\n## 全文内容摘要\n";

  const theme = { mode: "system", accent: "brand", fontUI: "", fontBody: "", fontMono: "", fontSize: 16, lineHeight: 1.75, maxWidth: 760 };

  let security = {locked:false,autoUnlock:true};
  let model={mode:"rules",endpoint:"",model_id:""};
  let host="127.0.0.1";
  let port:number|null=null;
  let runningPort:number|null=null;
  const ready=()=>host==="127.0.0.1" && port!==null && port===runningPort;
  function requireVault(){
    if(!ready())throw Error("Vault unavailable");
  }
  const terms=new Set<string>(),pushed=new Set<string>();
  const referenceStore=new Map<string,unknown>();
  // Browser preview owns an isolated, in-memory library. Never fake OS launches.
  const docs=new WeakMap<TreeNode,string>();
  const base="/Users/me/Documents/CheersAI Note/";
  const parent=(rel:string)=>rel.split("/").slice(0,-1).join("/");
  function siblings(dir:string): TreeNode[]{return dir?lookup(dir).children:sampleTree;}
  function lookup(rel:string):TreeNode{
    const node=siblings(parent(rel)).find(n=>n.rel===rel);
    if(!node)throw Error("文件不存在");
    return node;
  }
  function create(rel:string,is_dir:boolean,text=""){
    const entries=siblings(parent(rel));
    if(entries.some(e=>e.rel===rel))throw Error("同名文件已存在");
    const n:TreeNode={rel,name:rel.split("/").at(-1)!,is_dir,children:[],modified_ms:Date.now(),size:new Blob([text]).size};
    entries.push(n);docs.set(n,text);
    return {rel,path:base+rel};
  }
  function detach(node:TreeNode){
    const list=siblings(parent(node.rel));
    list.splice(list.indexOf(node),1);
  }
  function relocate(node:TreeNode,dir:string,name:string){
    if(dir===node.rel||dir.startsWith(node.rel+"/"))throw Error("不能移动目录到其自身内部");
    const list=siblings(dir);
    if(list.some(n=>n.name===name))throw Error("同名文件已存在");
    detach(node);list.push(node);node.name=name;
    function update(n:TreeNode,folder:string){
      const old=base+n.rel;
      n.rel=[folder,n.name].filter(Boolean).join("/");
      if(referenceStore.has(old)){referenceStore.set(base+n.rel,referenceStore.get(old));referenceStore.delete(old);}
      n.children.forEach(c=>update(c,n.rel));
    }
    update(node,dir);return node.rel;
  }
  function prune(nodes:TreeNode[]){
    for(let i=nodes.length-1;i>=0;i--){
      const n=nodes[i];if(!n.is_dir)continue;
      prune(n.children);if(!n.children.length)nodes.splice(i,1);
    }
  }
  const desktopOnly=()=>Promise.reject(new Error(localStorage.getItem("cheersai.preview.locale")==="en"?"Open the desktop app to use this action.":"请在桌面客户端使用此功能。"));
  const questionCatalog={active:"socratic",builtins:[{id:"socratic",name:"苏格拉底式提问",prompt:socraticPrompt},{id:"interview",name:"深度访谈",prompt:interviewPrompt},{id:"decision",name:"决策澄清",prompt:decisionPrompt},{id:"risk",name:"风险预判",prompt:riskPrompt}],custom:[] as {id:string,name:string,prompt:string}[]};
  const originals = [
    ...questionCatalog.builtins.map(skill => ({ ...skill, task: "questions" })),
    { task: "checklist", id: "yitang-checklist-notes", name: "清单体笔记", prompt: checklistPrompt },
    { task: "notes", id: "topic-notes", name: "主题笔记", prompt: topicPrompt },
    { task: "summary", id: "summary", name: "全文摘要", prompt: "根据全文概括核心观点、关键事实、结论与待办，保留不确定性，不补充原文未提及的信息。" },
  ].map(skill => ({ ...skill, builtin: true, modified: false }));
  const skills = [...originals];
  const active: Record<string, string> = {};
  for (const skill of originals) active[skill.task] ??= skill.id;

  const handlers: Record<string, (a: Record<string, unknown>) => unknown> = {
    recording_security_status:()=>security,
    recording_security_set:a=>(security={locked:Boolean(a.locked),autoUnlock:Boolean(a.autoUnlock)}),
    reference_config:a=>{
      const key=String(a.note??"shared");
      if(a.value!==undefined)referenceStore.set(key,a.value);
      return referenceStore.get(key)??null;
    },
    reference_preview:a=>({warnings:[],hits:String(a.background||"").split("\n").filter(Boolean).slice(0,12).map((text,i)=>({source:"Background",line:i+1,path:"",text:text.slice(0,320)}))}),
    theme_load: () => theme,
    theme_save: () => undefined,
    note_tree: () => structuredClone(sampleTree),
    note_open: a=>{const n=lookup(String(a.path));return docs.get(n)??content;},
    note_open_tab:a=>lookup(String(a.rel)).rel,
    note_new:a=>create([a.dir,String(a.title)+".md"].filter(Boolean).join("/"),false,"# "+a.title+"\n\n## 原文转写\n\n## 清单体格式化\n\n## AI推荐提问\n\n## 全文内容摘要\n"),
    note_save:a=>{const n=lookup(String(a.path));docs.set(n,String(a.content));n.size=new Blob([String(a.content)]).size;n.modified_ms=Date.now();},
    note_delete:a=>{const n=lookup(String(a.rel));detach(n);},
    note_rename:a=>{const n=lookup(String(a.rel));const name=String(a.newName);const plan=a.archive as {target:string;modified_ms:number;size:number}|undefined;
      if(plan && (plan.modified_ms!==n.modified_ms || plan.size!==n.size))throw Error("笔记已变化，请刷新后重新预览");
      return relocate(n,parent(plan?.target??n.rel),name+(n.is_dir||name.endsWith(".md")?"":".md"));},
    note_props:a=>{const n=lookup(String(a.rel));return {...n,path:base+n.rel};},
    note_copy_path:a=>navigator.clipboard.writeText((a.absolute?base:"")+lookup(String(a.rel)).rel),
    note_mkdir:a=>create(String(a.dir),true),
    note_move:a=>{const n=lookup(String(a.rel));relocate(n,String(a.targetDir),n.name);},
    note_prune:()=>{prune(sampleTree);return structuredClone(sampleTree);},
    note_duplicate:a=>{
      const n=lookup(String(a.rel));const stem=n.rel.slice(0,-3);
      const names=siblings(parent(n.rel));let rel=stem+"-副本.md",index=1;
      while(names.some(item=>item.rel===rel))rel=stem+"-副本-"+index+++".md";
      return create(rel,false,docs.get(n)??content).rel;
    },
    note_reveal:desktopOnly,
    note_open_default:desktopOnly,
    note_open_obsidian:desktopOnly,
    check_storage: () => ["/Users/me/Documents/CheersAI Note", "/Users/me/Audio/CheersAI-Note"],
    vault_path: () => "/Users/me/Documents/CheersAI Note",
    vault_set: (a) => a.dir,
    component_list: () => [
      { id: "asr_pack", label: "本机转写组件", installed: true, reason: null },
      { id: "align_pack", label: "词级对齐增强包", installed: false, reason: "未安装" },
    ],
    component_local_root: () => null,
    component_set_local_root: () => [],
    config_load: () => ({model}),
    config_save: a=>{model=(a.cfg as {model:typeof model}).model;},
    privacy_status:()=>({host,port,ready:ready(),unlocked:true}),
    configure_vault:a=>{host=String(a.host);port=Number(a.port);},
    start_local_vault:()=>{
      if(host!=="127.0.0.1"||!port)throw Error("Vault local address required");
      runningPort=port;
    },
    model_key_has: () => false,
    model_key_set: () => undefined,
    question_skill_list:()=>({...questionCatalog}),
    question_skill_select:a=>({...questionCatalog,active:questionCatalog.active=String(a.id)}),
    question_skill_save:a=>{
      const id=String(a.id||crypto.randomUUID());
      questionCatalog.custom=[...questionCatalog.custom.filter(s=>s.id!==id),{id,name:String(a.name),prompt:String(a.prompt)}];
      questionCatalog.active=id;
      return {...questionCatalog};
    },
    question_skill_delete:a=>{
      questionCatalog.custom=questionCatalog.custom.filter(s=>s.id!==a.id);
      questionCatalog.active="socratic";
      return {...questionCatalog};
    },
    agent_skills: ({ action, task, id, name, prompt }) => {
      const snapshot = () => structuredClone({ active, skills });
      if (action === "list") return snapshot();
      const fallback = originals.find(s => s.task === task);
      if (typeof task !== "string" || !fallback) throw Error("未知任务");
      const index = skills.findIndex(s => s.task === task && s.id === id);
      const current = skills[index];
      const original = originals.find(s => s.task === task && s.id === id);
      if (!current && !(action === "save" && id == null)) throw Error("技能不存在");
      if (action === "save") {
        if (typeof name !== "string" || !name.trim() || typeof prompt !== "string" || !prompt.trim())
          throw Error("名称和提示词不能为空");
        if (current) {
          const modified = !!original && (original.name !== name || original.prompt !== prompt);
          skills[index] = { ...current, name, prompt, modified };active[task]=current.id;
        } else {
          const newId = crypto.randomUUID();
          skills.push({ task, id: newId, name, prompt, builtin: false, modified: false });
          active[task] = newId;
        }
      } else if (action === "select") active[task] = current.id;
      else if (action === "reset" && original) skills[index] = original;
      else if (action === "delete" && !current.builtin) {
        skills.splice(index, 1);
        if (active[task] === id) active[task] = fallback.id;
      } else throw Error("不支持的操作");
      return snapshot();
    },
    ai_generate_notes: () => ({ section: "智能笔记", content: "1. 压测提前，张三负责跟进。", count: 1, engine: model.mode }),
    ai_ledger:()=>[],
    ai_generate_questions: () => ({ section: "AI推荐提问", content: "1. [澄清] 「压测提前」具体提前到什么时候？", count: 1, engine: model.mode }),
    ai_generate_checklist: () => ({ section: "清单体格式化", content: "### 决定\n- 压测提前", count: 1, engine: model.mode }),
    ai_generate_summary: () => ({ section: "全文内容摘要", content: "本次会议决定压测提前。", count: 1, engine: model.mode }),
    login_state: () => ({ kind: "anonymous" }),
    login_start:desktopOnly,login_cancel:()=>undefined,

    obsidian_open: () => "obsidian",
    start_capture: () => { throw new Error("浏览器预览不采集声音，请使用桌面应用录音"); },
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
    locale_get: () => localStorage.getItem("cheersai.preview.locale")??"zh-CN",
    locale_set: a => localStorage.setItem("cheersai.preview.locale",String(a.locale)),
    replay_master_rate: () => 48000,
    replay_export_wav: () => undefined,
    replay_master: () => new ArrayBuffer(32000),
    replay_all: () => new ArrayBuffer(32000),
    ai_precheck: () => ({mode:model.mode,model_configured:true,message:""}),
    vault_add_sensitive_term:a=>{terms.add(String(a.term))},
    local_terms:()=>[Array.from(terms),Array.from(terms).every(t=>pushed.has(t))],
    remove_term:a=>terms.delete(String(a.term)),
    vault_terms:a=>{requireVault();const hits=Array.from(pushed).filter(t=>t.includes(String(a.query)));return [hits.length,hits.map(term=>({term,category:"note-global",enabled:true}))]},
    push_terms:()=>{requireVault();const n=pushed.size;terms.forEach(t=>pushed.add(t));return pushed.size-n},
    resource_link:desktopOnly,

    model_list: () => ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"],

    model_test: () => "可达（HTTP 200）",
    skill_list: () => [
      { id: "better-notes", name: "Better Notes", version: "1.0.1", format: "markdown", content: notesYaml, source: "builtin" },
      { id: "yitang-checklist-notes", name: "清单体笔记", version: "1.0.0", format: "checklist", content: checklistYaml, source: "builtin" },
      { id: "socratic-question", name: "苏格拉底提问", version: "1.0.0", format: "question-list", content: questionsYaml, source: "builtin" },
    ],
    skill_read: (a) => ({ id: a.id, name: "x", version: "1.0.0", format: "markdown", content: "", source: "builtin" }),
    skill_save: () => undefined,
    skill_import: () => ({ id: "imported", name: "导入的技能", version: "1.0.0", format: "markdown", content: "", source: "user" }),
    component_probe_url: () => 200,
  };

  w.__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
      if(cmd.startsWith("ai_generate_")&&model.mode==="online")requireVault();
      const h = handlers[cmd];
      if (h) return Promise.resolve(h(args));
      return Promise.resolve(undefined);
    },
    transformCallback: () => 0,
  };
}
