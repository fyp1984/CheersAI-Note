// 文件树（对标 Obsidian）：多级树、拖拽移动文件与目录、内联新建/重命名、完整右键菜单、清理失效。
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./i18n";

export type TreeNode = { name: string; rel: string; is_dir: boolean; children: TreeNode[]; modified_ms: number; size: number };
type Props = {
  tree: TreeNode[];
  activeRel: string | null;
  onOpen: (rel: string) => void;
  onChanged: () => void;
  flash: (m: string) => void;
  onClose?: () => void;
  onSettings?: () => void;
  onLogin?: () => void;
  loggedIn?: boolean;
};

export default function FileTree({ tree, activeRel, onOpen, onChanged, flash, onClose, onSettings, onLogin, loggedIn }: Props) {
  const { tr } = useI18n();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ x: number; y: number; node: TreeNode | null } | null>(null);
  // 内联编辑：新建（在 parent 下）或重命名
  const [editing, setEditing] = useState<null | { kind: "new-file" | "new-folder" | "rename"; parent: string; target?: TreeNode }>(null);
  const [draft, setDraft] = useState("");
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
        case "name-asc": return a.name.localeCompare(b.name, "zh");
        case "name-desc": return b.name.localeCompare(a.name, "zh");
        case "mtime-desc": return b.modified_ms - a.modified_ms;
        case "mtime-asc": return a.modified_ms - b.modified_ms;
        default: return a.name.localeCompare(b.name, "zh");
      }
    });
    return arr.map((n) => ({ ...n, children: sortNodes(n.children) }));
  }
  function toggle(rel: string) { setExpanded((p) => { const n = new Set(p); n.has(rel) ? n.delete(rel) : n.add(rel); return n; }); }
  function expandAll() { const all = new Set<string>(); const walk = (ns: TreeNode[]) => ns.forEach((n) => { if (n.is_dir) { all.add(n.rel); walk(n.children); } }); walk(tree); setExpanded(all); }

  async function act(node: TreeNode, action: string) {
    setMenu(null);
    try {
      if (action === "delete") setConfirmDel(node);
      else if (action === "rename") { setEditing({ kind: "rename", parent: "", target: node }); setDraft(node.name); }
      else if (action === "duplicate") { await invoke("note_duplicate", { rel: node.rel }); flash(tr("已创建副本")); onChanged(); }
      else if (action === "copy-abs") { const p = await invoke<{ path: string }>("note_props", { rel: node.rel }); await navigator.clipboard.writeText(p.path); flash(tr("已复制绝对路径")); }
      else if (action === "copy-rel") { await navigator.clipboard.writeText(node.rel); flash(tr("已复制相对路径")); }
      else if (action === "props") { const p = await invoke<{ path: string; size: number; modified_ms: number; is_dir: boolean }>("note_props", { rel: node.rel }); alert(`${tr("路径：")}${p.path}\n${tr("大小：")}${p.size} ${tr("字节")}\n${tr("修改：")}${new Date(p.modified_ms).toLocaleString()}`); }
      else if (action === "obsidian") await invoke("obsidian_open", { vault: null, file: node.name.replace(/\.md$/, "") });
      else if (action === "reveal") await invoke("note_reveal", { rel: node.rel });
      else if (action === "open-default") await invoke("note_open_default", { rel: node.rel });
      else if (action === "new-file") { setExpanded((p) => new Set(p).add(node.rel)); setEditing({ kind: "new-file", parent: node.rel }); setDraft(""); }
      else if (action === "new-folder") { setExpanded((p) => new Set(p).add(node.rel)); setEditing({ kind: "new-folder", parent: node.rel }); setDraft(""); }
    } catch (e) { flash(String(e)); }
  }
  async function confirmDelete() { if (!confirmDel) return; try { await invoke("note_delete", { rel: confirmDel.rel }); flash(tr("已移入废纸篓")); onChanged(); } catch (e) { flash(String(e)); } setConfirmDel(null); }

  async function commitEdit() {
    if (!editing) return;
    const v = draft.trim();
    if (!v) { setEditing(null); return; }
    try {
      if (editing.kind === "rename" && editing.target) { const rel = await invoke<string>("note_rename", { rel: editing.target.rel, newName: v }); if (activeRel === editing.target.rel) onOpen(rel); flash(tr("已重命名")); }
      else if (editing.kind === "new-folder") { await invoke("note_mkdir", { dir: editing.parent ? `${editing.parent}/${v}` : v }); flash(tr("已新建文件夹")); }
      else { const meta = await invoke<{ rel: string }>("note_new", { title: v, dir: editing.parent || null }); flash(tr("已新建笔记")); onChanged(); onOpen(meta.rel); }
      onChanged();
    } catch (e) { flash(String(e)); }
    setEditing(null);
  }
  async function onDrop(targetDirRel: string, e: React.DragEvent) {
    e.preventDefault(); e.stopPropagation(); setDragOver(null);
    const src = e.dataTransfer.getData("text/cheersai-rel");
    if (!src || src === targetDirRel) return;
    try { await invoke("note_move", { rel: src, targetDir: targetDirRel }); flash(tr("已移动")); onChanged(); } catch (er) { flash(String(er)); }
  }
  async function prune() { try { await invoke("note_prune"); flash(tr("已清理空目录")); onChanged(); } catch (e) { flash(String(e)); } }

  const editRow = (parent: string) => editing && editing.parent === parent && editing.kind !== "rename" && (
    <div className="tree-row editing" style={{ paddingLeft: 8 }}>
      <span className="tree-icon">{editing.kind === "new-folder" ? "📁" : "📄"}</span>
      <input ref={inputRef} className="tree-rename" value={draft} placeholder={editing.kind === "new-folder" ? tr("文件夹名") : tr("笔记标题")}
        onChange={(e) => setDraft(e.target.value)} onBlur={() => void commitEdit()}
        onKeyDown={(e) => { if (e.key === "Enter") void commitEdit(); if (e.key === "Escape") setEditing(null); }} />
    </div>
  );

  const rows = (nodes: TreeNode[], depth: number) => nodes.map((n) => (
    <div key={n.rel}>
      <div className={"tree-row" + (activeRel === n.rel ? " active" : "") + (dragOver === n.rel ? " drop-target" : "")}
        style={{ paddingLeft: 8 + depth * 14 }}
        draggable={editing?.target?.rel !== n.rel}
        onDragStart={(e) => e.dataTransfer.setData("text/cheersai-rel", n.rel)}
        onDragOver={(e) => { if (n.is_dir) { e.preventDefault(); e.stopPropagation(); setDragOver(n.rel); } }}
        onDragLeave={() => setDragOver((d) => d === n.rel ? null : d)}
        onDrop={(e) => n.is_dir && onDrop(n.rel, e)}
        onClick={() => (n.is_dir ? toggle(n.rel) : onOpen(n.rel))}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, node: n }); }}>
        <span className="tree-icon">{n.is_dir ? (expanded.has(n.rel) ? "📂" : "📁") : "📄"}</span>
        {editing?.kind === "rename" && editing.target?.rel === n.rel
          ? <input ref={inputRef} className="tree-rename" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => void commitEdit()} onKeyDown={(e) => { if (e.key === "Enter") void commitEdit(); if (e.key === "Escape") setEditing(null); }} />
          : <span className="tree-name">{n.name}</span>}
      </div>
      {n.is_dir && expanded.has(n.rel) && <>{rows(n.children, depth + 1)}{editRow(n.rel)}</>}
    </div>
  ));

  return (
    <div className="filetree">
      <div className="filetree-actions">
        <button className="ft-icon" title={tr("新建笔记")} onClick={() => { setEditing({ kind: "new-file", parent: "" }); setDraft(""); }}>＋</button>
        <button className="ft-icon" title={tr("新建文件夹")} onClick={() => { setEditing({ kind: "new-folder", parent: "" }); setDraft(""); }}>📁+</button>
        <button className="ft-icon" title={tr("全部展开")} onClick={expandAll}>⊞</button>
        <button className="ft-icon" title={tr("全部折叠")} onClick={() => setExpanded(new Set())}>⊟</button>
        <button className="ft-icon" title={tr("清理失效条目（空目录）")} onClick={() => void prune()}>🧹</button>
        <span className="ft-spacer" />
        {onClose && <button className="ft-icon" title={tr("关闭文件树")} onClick={onClose}>✕</button>}
      </div>
      <div className="filetree-body" onDragOver={(e) => e.preventDefault()} onDrop={(e) => onDrop("", e)}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, node: null }); }}>
        {tree.length === 0 && !editing && <div className="empty">{tr("还没有笔记，点「＋」新建")}</div>}
        {editRow("")}
        {rows(sortNodes(tree), 0)}
      </div>

      {/* 底部工具条：登录 / 设置 / 排序（避免与浮动按钮重叠） */}
      <div className="filetree-bottom">
        {onLogin && (
          <button className="ft-icon" title={tr("登录")} onClick={onLogin}>{loggedIn ? "👤" : "→"}</button>
        )}
        {onSettings && (
          <button className="ft-icon" title={tr("设置")} onClick={onSettings}>⚙</button>
        )}
        <select className="ft-sort" value={sort} onChange={(e) => setSort(e.target.value)} title={tr("排序")}>
          <option value="name-asc">{tr("文件名 (A-Z)")}</option>
          <option value="name-desc">{tr("文件名 (Z-A)")}</option>
          <option value="mtime-desc">{tr("编辑时间 (新→旧)")}</option>
          <option value="mtime-asc">{tr("编辑时间 (旧→新)")}</option>
        </select>
      </div>

      {menu && (
        <div className="context-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          {menu.node ? (<>
            {!menu.node.is_dir && <button onClick={() => onOpen(menu.node!.rel)}>{tr("在新标签页中打开")}</button>}
            {menu.node.is_dir && <button onClick={() => void act(menu.node!, "new-file")}>{tr("新建笔记")}</button>}
            {menu.node.is_dir && <button onClick={() => void act(menu.node!, "new-folder")}>{tr("新建文件夹")}</button>}
            {!menu.node.is_dir && <button onClick={() => void act(menu.node!, "duplicate")}>{tr("创建副本")}</button>}
            <button onClick={() => void act(menu.node!, "rename")}>{tr("重命名")}</button>
            <button onClick={() => void act(menu.node!, "copy-rel")}>{tr("复制相对路径")}</button>
            <button onClick={() => void act(menu.node!, "copy-abs")}>{tr("复制绝对路径")}</button>
            {!menu.node.is_dir && <button onClick={() => void act(menu.node!, "obsidian")}>{tr("在 Obsidian 中打开")}</button>}
            {!menu.node.is_dir && <button onClick={() => void act(menu.node!, "open-default")}>{tr("使用默认应用打开")}</button>}
            <button onClick={() => void act(menu.node!, "reveal")}>{tr("在访达中显示")}</button>
            <button onClick={() => void act(menu.node!, "props")}>{tr("属性")}</button>
            <button className="danger" onClick={() => void act(menu.node!, "delete")}>{tr("删除")}</button>
          </>) : (<>
            <button onClick={() => { setEditing({ kind: "new-file", parent: "" }); setDraft(""); }}>{tr("新建笔记")}</button>
            <button onClick={() => { setEditing({ kind: "new-folder", parent: "" }); setDraft(""); }}>{tr("新建文件夹")}</button>
          </>)}
        </div>
      )}
      {confirmDel && (
        <div className="modal" onClick={() => setConfirmDel(null)}>
          <div className="modal-box prompt-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>{tr("删除")}</h2></div>
            <p>{tr("删除「")}{confirmDel.name}{tr("」？将移入废纸篓（可恢复）。")}</p>
            <div className="prompt-actions"><button onClick={() => setConfirmDel(null)}>{tr("取消")}</button><button className="primary" onClick={() => void confirmDelete()}>{tr("删除")}</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
