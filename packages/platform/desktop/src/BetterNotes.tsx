import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TreeNode } from "./FileTree";
import { folders, preview, suggest } from "./archivePlan";
import rules from "../../../../skills/better-notes/SKILL.md?raw";
import reference from "../../../../skills/better-notes/REFERENCE.md?raw";

type Props = {
  node: TreeNode; tree: TreeNode[]; en: boolean;
  close: ()=>void; blocked: ()=>boolean; changed: (from:string,to:string)=>void;
};

export default function BetterNotes({node,tree,en,close,blocked,changed}:Props) {
  const {rel,modified_ms,size}=node;
  const [dir,setDir]=useState(rel.slice(0,Math.max(0,rel.lastIndexOf("/"))));
  const [stem,setStem]=useState(()=>suggest(rel,modified_ms));
  const [saving,setSaving]=useState(false);
  const [failure,setFailure]=useState("");
  const {target,error}=preview(tree,rel,dir,stem,en);
  async function archive() {
    if (saving || error || blocked()) return;
    setSaving(true);
    try {
      const to=await invoke<string>("note_rename",{rel,newName:stem+".md",archive:{target,modified_ms,size}});
      changed(rel,to);
      close();
    } catch(e) {
      setFailure(String(e));
      setSaving(false);
    }
  }
  return <div className="modal" onKeyDown={e=>{e.stopPropagation();if(e.key==="Escape"&&!saving)close();}}>
    <div role="dialog" aria-modal="true" aria-label="Better Notes" className="modal-box"
      style={{width:"min(540px,92vw)",maxHeight:"85vh",overflow:"auto",padding:22,overflowWrap:"anywhere"}}>
      <h2>Better Notes · {en?"Archive preview":"归档预览"}</h2>
      <p>{en?"Original":"原路径"} · {rel}</p>
      <fieldset disabled={saving} style={{display:"grid",gap:10,border:0,padding:0,minWidth:0}}>
        <label htmlFor="bn-dir">{en?"Existing project folder":"已有项目目录（库内平铺）"}</label>
        <select id="bn-dir" value={dir} onChange={e=>{setDir(e.target.value);setFailure("");}}>
          <option value="">{en?"Vault root":"笔记库根目录"}</option>
          {folders(tree).map(n=><option key={n.rel} value={n.rel}>{n.rel}</option>)}
        </select>
        <label htmlFor="bn-name">{en?"Name without .md":"文件名（不含 .md）"}</label>
        <input autoFocus id="bn-name" value={stem} onChange={e=>{setStem(e.target.value);setFailure("");}}/>
      </fieldset>
      <p>{en?"Check the date suggested from the name or last edit. For projects, start with 00. 顶层 and check dependencies and numbering.":"平行件请核对文件名或修改日期推算的 YYMMDD。项目先建 00. 顶层：索引与导航，再按依赖编号，如 11. 清单：验收事项。请核对重号与版本。"}</p>
      <details><summary>{en?"Original rules and vocabulary (Chinese)":"查看技能原文和命名词表"}</summary>
        <pre style={{whiteSpace:"pre-wrap",maxHeight:200,overflow:"auto"}}>{rules+"\n"+reference}</pre></details>
      <p aria-live="polite">{en?"Destination":"目标路径"} · <strong>{target}</strong></p>
      <p>{en?"Moves this file without rewriting its contents. Check incoming links and relative asset paths after moving.":"仅移动或改名，不改正文。请确认归属，移动后需检查反向链接和附件相对路径。"}</p>
      {(error||failure)&&<p role="alert">{error||failure}</p>}
      <div className="prompt-actions">
        <button disabled={saving} onClick={close}>{en?"Cancel":"取消"}</button>
        <button className="primary" disabled={!!error||saving} onClick={()=>void archive()}>{en?"Confirm archive":"确认归档"}</button>
      </div>
    </div>
  </div>;
}
