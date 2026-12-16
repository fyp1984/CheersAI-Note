import BetterNotes from "./BetterNotes";
// 文件树（对标 Obsidian）：多级树、拖拽移动文件与目录、内联新建/重命名、完整右键菜单、清理失效。
import { FilePlus, FolderPlus, ListTree, FoldVertical, Brush, X, FileText, Folder, FolderOpen, LogIn, CircleUserRound, Settings, Search } from "lucide-react";
import "./navigation.css";
import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";

export type TreeNode = { name: string; rel: string; is_dir: boolean; children: TreeNode[]; modified_ms: number; size: number };
type Props = {
  tree: TreeNode[];
  archiveBusy?: boolean;
  activeRel: string | null;
  onOpen: (rel: string) => void;
  onChanged: () => void;
  onPathChange?: (from:string,to:string|null)=>void;
  blocked?: string;
  dirty?: boolean;
  flash: (m: string) => void;
  onClose?: () => void;
  onSettings?: () => void;
  onLogin?: () => void;
  loggedIn?: boolean;
  accountName?: string;
};

const fileErrors: Record<string, string> = {
  "无法创建 vault": "Could not create the vault",
  "非法路径": "Invalid path",
  "无法创建目录": "Could not create the folder",
  "创建目录失败": "Could not create the folder",
  "同名笔记已存在": "A note with this name already exists",
  "无法写入": "Could not write the file",
  "文件不存在": "File not found",
  "无法创建废纸篓": "Could not create the Trash folder",
  "移动失败": "Move failed",
  "名称不能为空": "Enter a name",
  "同名文件已存在": "A file with this name already exists",
  "重命名失败": "Rename failed",
  "无法读取属性": "Could not read file properties",
  "源文件不存在": "Source file not found",
  "目标目录不存在": "Destination folder not found",
  "不能移动目录到其自身内部": "Cannot move a folder into itself",
  "目标已存在同名项": "An item with this name already exists at the destination",
  "仅支持文件副本": "Only files can be duplicated",
  "创建副本失败": "Could not duplicate the file",
  "无法打开访达": "Could not open Finder",
  "先解锁本地存储再移动资料": "Unlock local storage before moving linked references",
  "无法保存关联资料，移动已撤销": "Could not save linked references. Move rolled back.",
  "无法写入剪贴板": "Could not copy the path",
  "请先安装 Obsidian": "Install Obsidian first",
  "无效文件名": "Invalid name",
  "无法打开": "Could not open the file",
};

export default function FileTree({ archiveBusy, tree, activeRel, onOpen, onChanged, onPathChange, blocked, dirty, flash, onClose, onSettings, onLogin, loggedIn, accountName }: Props) {
  const [query,setQuery]=useState("");
  const { tr, locale } = useI18n();
  const en = locale === "en";
  function reportError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (Object.hasOwn(fileErrors, message)) flash(en ? fileErrors[message] : message);
    else flash((en ? "File operation failed: " : "文件操作失败：") + tr(message));
  }
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [tool, setTool] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ x: number; y: number; node: TreeNode | null } | null>(null);
  // 内联编辑：新建（在 parent 下）或重命名
  const [editing, setEditing] = useState<null | { kind: "new-file" | "new-folder" | "rename"; parent: string; target?: TreeNode }>(null);
  const [draft, setDraft] = useState("");
  const [props,setProps]=useState<{ path:string; size:number; modified_ms:number; is_dir:boolean }|null>(null);
  const [setup,setSetup]=useState<{root:string;node:TreeNode}|null>(null);
  const [tabs,setTabs]=useState<string[]>([]);
  const busyEdit=useRef(false);
  const [archive,setArchive]=useState<TreeNode|null>(null);
  const [confirmDel, setConfirmDel] = useState<TreeNode | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [sort, setSort] = useState("name-asc");

  useEffect(() => { const close = () => setMenu(null); window.addEventListener("click", close); return () => window.removeEventListener("click", close); }, []);
  useEffect(() => { if (editing) { inputRef.current?.focus(); inputRef.current?.select(); } }, [editing]);

  function sortNodes(ns: TreeNode[]): TreeNode[] {
    const arr = [...ns];
    const dirFirst = (a: TreeNode, b: TreeNode) => Number(b.is_dir) - Number(a.is_dir);
    arr.sort((a, b) => {
      const d = dirFirst(a, b); if (d !== 0) return d;
      switch (sort) {
        case "name-asc": return a.name.localeCompare(b.name, locale);
        case "name-desc": return b.name.localeCompare(a.name, locale);
        case "mtime-desc": return b.modified_ms - a.modified_ms;
        case "mtime-asc": return a.modified_ms - b.modified_ms;
        default: return a.name.localeCompare(b.name, locale);
      }
    });
    return arr.map((n) => ({ ...n, children: sortNodes(n.children) }));
  }
  function toggle(rel: string) { setExpanded((p) => { const n = new Set(p); n.has(rel) ? n.delete(rel) : n.add(rel); return n; }); }
  function expandAll() { const all = new Set<string>(); const walk = (ns: TreeNode[]) => ns.forEach((n) => { if (n.is_dir) { all.add(n.rel); walk(n.children); } }); walk(tree); setExpanded(all); }

  function blockedChange() {
    if(blocked || dirty) {
      flash(blocked || (en?"Save the current note before switching.":"请先保存当前笔记。"));
      return true;
    }
    return false;
  }
  function changed(from:string,to:string|null) {
    const update=(path:string)=>path===from||path.startsWith(from+"/") ? to===null?null:to+path.slice(from.length):path;
    setTabs(t=>t.map(update).filter((s):s is string=>s!==null));
    setExpanded(t=>new Set(Array.from(t).map(update).filter((s):s is string=>s!==null)));
    setCursor(to);
    onPathChange?.(from,to);
    onChanged();
  }
  async function act(node: TreeNode, action: string) {
    setMenu(null);
    try {
      if (["delete","rename","duplicate","new-file","new-folder"].includes(action) && blockedChange()) return;
      if (action === "tab") {
        const next = await invoke<string>("note_open_tab",{rel:node.rel}) || node.rel;
        setTabs(old=>Array.from(new Set([...old,...(activeRel?[activeRel]:[]),next])));
        if (activeRel!==next && !blocked && !dirty) onOpen(next);
        else if(activeRel!==next) flash(en?"Opened in background. Current work is preserved.":"已在后台标签页打开，当前工作已保留。");
        else flash(en?"Current note pinned in the tab list.":"当前笔记已固定到标签栏。");
      }
      else if (action === "delete") setConfirmDel(node);
      else if (action === "rename") { setEditing({ kind: "rename", parent: "", target: node }); setDraft(node.name); }
      else if (action === "duplicate") { await invoke("note_duplicate", { rel: node.rel }); flash(tr("已创建副本")); onChanged(); }
      else if (action === "copy-abs" || action === "copy-rel") {
        const absolute=action==="copy-abs";
        await invoke("note_copy_path",{rel:node.rel,absolute});
        flash(tr(absolute?"已复制绝对路径":"已复制相对路径"));
      }
      else if (action === "props") setProps(await invoke("note_props", { rel: node.rel }));
      else if (action === "obsidian") {
        const root=await invoke<string|null>("note_open_obsidian",{rel:node.rel});
        if(typeof root==="string"&&root)setSetup({root,node});
      }
      else if (action === "reveal") await invoke("note_reveal", { rel: node.rel });
      else if (action === "open-default") await invoke("note_open_default", { rel: node.rel });
      else if (action === "new-file" || action==="new-folder") {
        setExpanded((p) => new Set(p).add(node.rel)); setEditing({ kind: action, parent: node.rel }); setDraft("");
      }
    } catch (e) { reportError(e); }
  }
  async function confirmDelete() {
    if (!confirmDel || blockedChange()) return;
    setConfirmDel(null);
    try {
      await invoke("note_delete", { rel: confirmDel.rel });
      flash(tr("已移入废纸篓"));changed(confirmDel.rel,null);
    } catch (e) { reportError(e); }
  }
  async function commitEdit() {
    if (!editing || busyEdit.current) return;
    busyEdit.current=true;
    setEditing(null);
    try {
      const v = draft.trim();
      if (!v || blockedChange()) return;
      if (/[/\\]/.test(v) || v.startsWith(".") || v==="assets") {reportError("无效文件名");return;}
      if (editing.kind === "rename" && editing.target) {
        if (v===editing.target.name) return;
        const rel = await invoke<string>("note_rename", { rel: editing.target.rel, newName: v });
        changed(editing.target.rel,rel); flash(tr("已重命名"));
      } else if (editing.kind === "new-folder") {
        await invoke("note_mkdir", { dir: editing.parent ? editing.parent+"/"+v : v });
        flash(tr("已新建文件夹")); onChanged();
      } else {
        const meta = await invoke<{ rel: string }>("note_new", { title: v, dir: editing.parent || null });
        flash(tr("已新建笔记")); onChanged(); onOpen(meta.rel);
      }
    } catch (e) { reportError(e); }
    finally {busyEdit.current=false;}
  }
  async function onDrop(targetDirRel: string, e: React.DragEvent) {
    e.preventDefault(); e.stopPropagation(); setDragOver(null);
    const src = e.dataTransfer.getData("text/cheersai-rel");
    if (!src || src === targetDirRel || blockedChange()) return;
    const dst=(targetDirRel?targetDirRel+"/":"")+src.split("/").at(-1);
    if(dst===src)return;
    try { await invoke("note_move", { rel: src, targetDir: targetDirRel });
      if(targetDirRel)setExpanded(old=>new Set(old).add(targetDirRel));
      changed(src,dst);flash(tr("已移动"));
    } catch (er) { reportError(er); }
  }
  async function prune() { try { await invoke("note_prune"); flash(tr("已清理空目录")); onChanged(); } catch (e) { reportError(e); } }

  const matches=(items:TreeNode[]):TreeNode[]=>items.flatMap(n=>n.is_dir?matches(n.children):
    n.rel.toLowerCase().includes(query.trim().toLowerCase())?[n]:[]);
  const shown=query.trim()?matches(tree):tree;
  const sorted = sortNodes(shown);
  const visible: TreeNode[] = [];
  const parents = new Map<string, TreeNode>();
  function visit(nodes: TreeNode[], parent?: TreeNode) {
    for (const node of nodes) {
      visible.push(node);
      if (parent) parents.set(node.rel, parent);
      if (expanded.has(node.rel)) visit(node.children, node);
    }
  }
  visit(sorted);
  const current = visible.find(n => n.rel === cursor) ?? visible.find(n => n.rel === activeRel) ?? visible[0];
  function focusNode(node?: TreeNode) {
    if (!node) return;
    setCursor(node.rel);
    body.current?.querySelector<HTMLElement>(`[data-rel="${CSS.escape(node.rel)}"]`)?.focus();
  }
  function navigate(e: React.KeyboardEvent<HTMLDivElement>, node: TreeNode) {
    if (e.target !== e.currentTarget || e.nativeEvent.isComposing) return;
    const i = visible.indexOf(node);
    const open = expanded.has(node.rel);
    switch (e.key) {
      case "ArrowDown": focusNode(visible[i+1]); break;
      case "ArrowUp": focusNode(visible[i-1]); break;
      case "Home": focusNode(visible[0]); break;
      case "End": focusNode(visible.at(-1)); break;
      case "ArrowRight":
        if (node.is_dir) open ? focusNode(node.children[0]) : toggle(node.rel);
        break;
      case "ArrowLeft":
        if (open && node.is_dir) toggle(node.rel);
        else focusNode(parents.get(node.rel));
        break;
      case "Enter": case " ": if (!e.repeat) e.currentTarget.click(); break;
      case "F2": void act(node, "rename"); break;
      case "F10": case "ContextMenu": {
        if (e.key === "F10" && !e.shiftKey) return;
        const r = e.currentTarget.getBoundingClientRect();
        setMenu({ x:r.left+12, y:r.bottom, node });
        break;
      }
      case "Escape": search.current?.focus(); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
  useLayoutEffect(() => {
    const el = popup.current;
    if (!el || !menu) return;
    el.style.top = Math.max(4, Math.min(menu.y, innerHeight-el.offsetHeight-4))+"px";
    el.style.left = Math.max(4, Math.min(menu.x, innerWidth-el.offsetWidth-4))+"px";
    el.querySelector("button")?.focus();
  }, [menu]);

  function editKey(e: React.KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation();
    if (e.nativeEvent.isComposing || !["Enter","Escape"].includes(e.key)) return;
    e.preventDefault();
    if (e.key === "Escape") { busyEdit.current=true; setEditing(null); requestAnimationFrame(()=>{busyEdit.current=false;}); }
    else void commitEdit();
    requestAnimationFrame(() => (body.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ?? search.current)?.focus());
  }

  const editRow = (parent: string) => editing && editing.parent === parent && editing.kind !== "rename" && (
    <div className="tree-row editing" style={{ paddingLeft: 8 }}>
      <span className="tree-icon" aria-hidden="true">{editing.kind === "new-folder" ? <Folder/> : <FileText/>}</span>
      <input ref={inputRef} className="tree-rename" value={draft} aria-label={editing.kind === "new-folder" ? tr("文件夹名") : tr("笔记标题")} placeholder={editing.kind === "new-folder" ? tr("文件夹名") : tr("笔记标题")}
        onChange={(e) => setDraft(e.target.value)} onBlur={() => void commitEdit()}
        onKeyDown={editKey} onClick={e=>e.stopPropagation()} />
    </div>
  );

  const rows = (nodes: TreeNode[], depth: number) => nodes.map((n) => (
    <div key={n.rel} role="none">
      <div className={"tree-row" + (activeRel === n.rel ? " active" : "") + (dragOver === n.rel ? " drop-target" : "")}
        role="treeitem" data-rel={n.rel} title={n.rel} aria-label={query.trim() ? n.rel : n.name}
        aria-level={depth+1} aria-selected={activeRel===n.rel}
        aria-expanded={n.is_dir ? expanded.has(n.rel) : undefined}
        tabIndex={current?.rel===n.rel ? 0 : -1}
        onFocus={()=>setCursor(n.rel)} onKeyDown={e=>navigate(e,n)}
        style={{ paddingLeft: Math.min(8 + depth * 14, 96) }}
        draggable={editing?.target?.rel !== n.rel}
        onDragStart={(e) => e.dataTransfer.setData("text/cheersai-rel", n.rel)}
        onDragOver={(e) => { if (n.is_dir) { e.preventDefault(); e.stopPropagation(); setDragOver(n.rel); } }}
        onDragLeave={() => setDragOver((d) => d === n.rel ? null : d)}
        onDrop={(e) => n.is_dir && onDrop(n.rel, e)}
        onClick={e => { e.currentTarget.focus(); if(n.is_dir)toggle(n.rel);else if(activeRel!==n.rel && !blockedChange())onOpen(n.rel); }}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.focus(); setMenu({ x: e.clientX, y: e.clientY, node: n }); }}>
        <span className="tree-icon" aria-hidden="true">{n.is_dir ? (expanded.has(n.rel) ? <FolderOpen/> : <Folder/>) : <FileText/>}</span>
        {editing?.kind === "rename" && editing.target?.rel === n.rel
          ? <input ref={inputRef} className="tree-rename" aria-label={tr("重命名")} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => void commitEdit()} onKeyDown={editKey} onClick={e=>e.stopPropagation()} />
          : <span className="tree-name">{n.name}</span>}
      </div>
      {n.is_dir && expanded.has(n.rel) && <div role="group">{rows(n.children, depth + 1)}{editRow(n.rel)}</div>}
    </div>
  ));

  return (
    <div className="filetree">
      <div className="filetree-actions" role="toolbar" aria-label={en?"File actions":"文件操作"}
        onFocus={e=>setTool(Array.from<Element>(e.currentTarget.querySelectorAll("button")).indexOf(e.target))}
        onKeyDown={e=>{
          const buttons=e.currentTarget.querySelectorAll("button");
          const count=buttons.length;
          const next=({ArrowLeft:(tool+count-1)%count,ArrowRight:(tool+1)%count,Home:0,End:count-1} as Record<string,number>)[e.key];
          if(next!==undefined){e.preventDefault();buttons[next].focus();}
        }}>
        <button className="ft-icon" title={tr("新建笔记")} aria-label={tr("新建笔记")} onClick={() => { setQuery(""); setEditing({ kind: "new-file", parent: "" }); setDraft(""); }} tabIndex={tool===0?0:-1}><FilePlus aria-hidden="true"/></button>
        <button className="ft-icon" title={tr("新建文件夹")} aria-label={tr("新建文件夹")} onClick={() => { setQuery(""); setEditing({ kind: "new-folder", parent: "" }); setDraft(""); }} tabIndex={tool===1?0:-1}><FolderPlus aria-hidden="true"/></button>
        <button className="ft-icon" title={tr("全部展开")} aria-label={tr("全部展开")} onClick={expandAll} tabIndex={tool===2?0:-1}><ListTree aria-hidden="true"/></button>
        <button className="ft-icon" title={tr("全部折叠")} aria-label={tr("全部折叠")} onClick={() => setExpanded(new Set())} tabIndex={tool===3?0:-1}><FoldVertical aria-hidden="true"/></button>
        <button className="ft-icon" title={tr("清理失效条目（空目录）")} aria-label={tr("清理失效条目（空目录）")} onClick={() => void prune()} tabIndex={tool===4?0:-1}><Brush aria-hidden="true"/></button>
        <span className="ft-spacer" />
        {onClose && <button className="ft-icon" title={tr("关闭文件树")} aria-label={tr("关闭文件树")} onClick={onClose} tabIndex={tool===5?0:-1}><X aria-hidden="true"/></button>}
      </div>
      {tabs.length>0 && <div className="note-tabs" aria-label={en?"Open tabs":"已打开的标签页"}>
        {tabs.map(rel=><div key={rel}>
          <button aria-current={activeRel===rel?"page":undefined} title={rel}
            onClick={()=>{if(activeRel!==rel&&!blockedChange())onOpen(rel);}}>{rel.split("/").at(-1)}</button>
          <button aria-label={(en?"Close tab ":"关闭标签 ")+rel} onClick={()=>{
            const others=tabs.filter(t=>t!==rel);
            if(activeRel===rel && blockedChange())return;
            setTabs(others);
            if(activeRel===rel){if(others.length)onOpen(others[0]);else onPathChange?.(rel,null);}
          }}><X aria-hidden="true"/></button>
        </div>)}
      </div>}
      <div className="note-search-wrap">
        <Search aria-hidden="true"/>
        <input ref={search} className="note-search" type="search" aria-label={en?"Search notes":"搜索笔记"}
          placeholder={en?"Name or path":"搜索文件名或路径"} aria-controls="note-tree" value={query}
          onChange={e=>{setQuery(e.target.value);setCursor(null);}}
          onKeyDown={e=>{
            if(e.nativeEvent.isComposing)return;
            if(e.key==="Escape"){setQuery("");setCursor(null);}
            else if(e.key==="ArrowDown")focusNode(visible[0]);
            else if(e.key==="Enter" && current){focusNode(current);if(!current.is_dir&&activeRel!==current.rel&&!blockedChange())onOpen(current.rel);}
            else return;
            e.preventDefault();e.stopPropagation();
          }}/>
        {query && <button title={en?"Clear search":"清除搜索"} aria-label={en?"Clear search":"清除搜索"} onClick={()=>{setQuery("");setCursor(null);search.current?.focus();}}><X aria-hidden="true"/></button>}
      </div>
      <div className="filetree-body" ref={body} id="note-tree" role="tree" aria-label={en?"Notes":"笔记文件树"} onDragOver={(e) => e.preventDefault()} onDrop={(e) => onDrop("", e)}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, node: null }); }}>
        {!query.trim() && tree.length === 0 && !editing && <div className="empty">{en?"No notes yet. Choose New note.":"暂无笔记，点击新建笔记"}</div>}
        {editRow("")}
        {query.trim() && !shown.length && <div className="empty">{en?"No matching notes":"无匹配笔记"}</div>}
        {rows(sorted, 0)}
      </div>

      {/* 底部工具条：登录 / 设置 / 排序（避免与浮动按钮重叠） */}
      <div className="filetree-bottom">
        {onLogin && (
          <button className="ft-icon" title={loggedIn?accountName||tr("你的账户"):tr("登录")} aria-label={tr(loggedIn?"你的账户":"登录")} onClick={onLogin}>{loggedIn?(accountName?.trim()?<span className="account-monogram" aria-hidden="true">{Array.from(accountName.trim())[0].toUpperCase()}</span>:<CircleUserRound aria-hidden="true"/>):<LogIn aria-hidden="true"/>}</button>
        )}
        {onSettings && (
          <button className="ft-icon" title={tr("设置")} aria-label={tr("设置")} onClick={onSettings}><Settings aria-hidden="true"/></button>
        )}
        <select aria-label={tr("排序")} className="ft-sort" value={sort} onChange={(e) => setSort(e.target.value)} title={tr("排序")}>
          <option value="name-asc">{tr("文件名 (A-Z)")}</option>
          <option value="name-desc">{tr("文件名 (Z-A)")}</option>
          <option value="mtime-desc">{tr("编辑时间 (新→旧)")}</option>
          <option value="mtime-asc">{tr("编辑时间 (旧→新)")}</option>
        </select>
      </div>

      {menu && (
        <div ref={popup} role="group" aria-label={en?"File actions":"文件操作"} className="context-menu"
          onKeyDown={e=>{
            if(e.key==="Escape" || e.key==="Tab"){
              setMenu(null);
              if(menu.node)focusNode(menu.node);else search.current?.focus();
            }else if(e.key==="ArrowDown" || e.key==="ArrowUp"){
              const items=Array.from(e.currentTarget.querySelectorAll("button"));
              const i=items.indexOf(e.target as HTMLButtonElement);
              items[(i+items.length+(e.key==="ArrowDown"?1:-1))%items.length].focus();
            }else return;
            e.preventDefault();e.stopPropagation();
          }} style={{ left: menu.x, top: menu.y }} onClick={(e) => {
            // Close in the bubble phase. Unmounting in capture detaches the target before onClick.
            e.stopPropagation();
            setMenu(null);
          }}>
          {menu.node ? (<>
            {!menu.node.is_dir && <button onClick={() => void act(menu.node!, "tab")}>{tr("在新标签页中打开")}</button>}
            {menu.node.is_dir && <button onClick={() => void act(menu.node!, "new-file")}>{tr("新建笔记")}</button>}
            {menu.node.is_dir && <button onClick={() => void act(menu.node!, "new-folder")}>{tr("新建文件夹")}</button>}
            {!menu.node.is_dir && <button onClick={() => void act(menu.node!, "duplicate")}>{tr("创建副本")}</button>}
            {!menu.node.is_dir && <button onClick={()=>{setArchive(menu.node);setMenu(null);}}>
              {en?"Better Notes · Archive…":"Better Notes · 命名与归档…"}
            </button>}
            <button onClick={() => void act(menu.node!, "rename")}>{tr("重命名")}</button>
            <button onClick={() => void act(menu.node!, "copy-rel")}>{tr("复制相对路径")}</button>
            <button onClick={() => void act(menu.node!, "copy-abs")}>{tr("复制绝对路径")}</button>
            {!menu.node.is_dir && <button onClick={() => void act(menu.node!, "obsidian")}>{tr("在 Obsidian 中打开")}</button>}
            {!menu.node.is_dir && <button onClick={() => void act(menu.node!, "open-default")}>{tr("使用默认应用打开")}</button>}
            <button onClick={() => void act(menu.node!, "reveal")}>{tr("在访达中显示")}</button>
            <button onClick={() => void act(menu.node!, "props")}>{tr("属性")}</button>
            <button className="danger" onClick={() => void act(menu.node!, "delete")}>{tr("删除")}</button>
          </>) : (<>
            <button onClick={() => { setQuery(""); setEditing({ kind: "new-file", parent: "" }); setDraft(""); }}>{tr("新建笔记")}</button>
            <button onClick={() => { setQuery(""); setEditing({ kind: "new-folder", parent: "" }); setDraft(""); }}>{tr("新建文件夹")}</button>
          </>)}
        </div>
      )}
      {setup && <div className="modal" onClick={()=>setSetup(null)}>
        <div role="dialog" aria-label="Obsidian" className="modal-box tree-properties" onClick={e=>e.stopPropagation()} onKeyDown={e=>{if(e.key==="Escape")setSetup(null);}}>
          <h3>Obsidian</h3>
          <p>{en?"In Obsidian, choose Open folder as vault, select this folder, then retry.":"请在 Obsidian 中选择「打开本地仓库」，选中下方文件夹后重试。"}</p>
          <p style={{overflowWrap:"anywhere",userSelect:"text"}}>{setup.root}</p>
          <button autoFocus onClick={()=>setSetup(null)}>{en?"Close":"关闭"}</button>
          <button onClick={()=>void invoke("obsidian_open",{vault:null,file:null}).catch(reportError)}>{en?"Launch Obsidian":"启动 Obsidian"}</button>
          <button onClick={()=>{setSetup(null);void act(setup.node,"obsidian");}}>{en?"Retry":"重试"}</button>
        </div>
      </div>}
      {props && <div className="modal" onClick={()=>setProps(null)}>
        <div role="dialog" aria-label={tr("属性")} className="modal-box tree-properties" onClick={e=>e.stopPropagation()}>
          <div className="modal-head"><h2>{tr("属性")}</h2><button autoFocus aria-label={tr("关闭")} onClick={()=>setProps(null)}><X aria-hidden="true"/></button></div>
          <dl>
            <dt>{en?"Path":"路径"}</dt><dd>{props.path}</dd>
            <dt>{en?"Type":"类型"}</dt><dd>{props.is_dir?(en?"Folder":"文件夹"):"Markdown"}</dd>
            {!props.is_dir&&<><dt>{en?"Size":"大小"}</dt><dd>{props.size.toLocaleString(locale)} {en&&props.size===1?"byte":tr("字节")}</dd></>}
            <dt>{en?"Modified":"修改时间"}</dt><dd>{new Date(props.modified_ms).toLocaleString(locale)}</dd>
          </dl>
        </div>
      </div>}
      {archive && <BetterNotes node={archive} tree={tree} en={en} blocked={()=>{
        if (!archiveBusy) return blockedChange();
        flash(en?"Wait for audio operations to finish.":"请先结束播放或等待音频操作完成。");
        return true;
      }}
        changed={changed} close={()=>setArchive(null)}/>}
      {confirmDel && (
        <div className="modal" onClick={() => setConfirmDel(null)}>
          <div className="modal-box prompt-box" role="dialog" aria-describedby="delete-description" aria-label={tr("删除")} onKeyDown={e=>{if(e.key==="Escape"){setConfirmDel(null);focusNode(current);}}} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>{tr("删除")}</h2></div>
            <p id="delete-description">{en ? `Move “${confirmDel.name}” to the vault’s Trash (.trash)?` : `将「${confirmDel.name}」移入笔记库废纸篓（.trash）？`}</p>
            <div className="prompt-actions"><button autoFocus onClick={() => {setConfirmDel(null);focusNode(current);}}>{tr("取消")}</button><button className="primary" onClick={() => void confirmDelete()}>{tr("删除")}</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
