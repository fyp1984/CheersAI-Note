import {InlineMarkdown} from "./PolicyPreview";
import type {Hit} from "./QuestionSources";
import {useMemo, useState} from "react";
import rules from "../../../../skills/yitang-checklist-notes/rules.json";
import type {Block} from "./useReplay";

const labels=rules.map(r=>({...r,test:new RegExp(r.pattern)}));
const heading=/^## ([^\r\n]+)$/gm;

export function sections(doc:string) {
  const found=Array.from(doc.matchAll(heading));
  return found.map((m,i)=>{
    const from=m.index!+m[0].length;
    const to=found[i+1]?.index??doc.length;
    return {name:m[1].trim(),start:m.index!,from,to,body:doc.slice(from,to)};
  });
}
// For ordinary Markdown use only prose, never frontmatter, code or previous AI output.
export function questionText(doc:string){
  const parts=sections(doc);
  const transcript=parts.find(s=>s.name==="原文转写");
  if(transcript)return transcript.body;
  let prose=doc.replace(/^\uFEFF?---[ \t]*\r?\n(?=[^\n]*[\w-]+:)[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/,"");
  for(const s of sections(prose).reverse()){
    if(["智能笔记","清单体格式化","AI推荐提问","全文内容摘要"].includes(s.name))prose=prose.slice(0,s.start)+prose.slice(s.to);
  }
  let fence="";
  return prose.split(/\r?\n/).filter(line=>{
    const m=line.trimStart().match(/^(\x60{3,}|~{3,})/);
    if(m){if(!fence)fence=m[1];else if(m[1].startsWith(fence))fence="";return false;}
    return !fence&&!/^\s*(?:#|<|\[|!\[|\|)|^(?: {4}|\t)/.test(line)&&!!line.trim();
  }).join("\n");
}
export function withoutQuestions(doc:string) {
  return sections(doc).reverse().reduce((out,s)=>s.name==="AI推荐提问"?out.slice(0,s.start)+out.slice(s.to):out,doc);
}

export function groupRows(body:string,blocks:Block[],plain=false) {
  const rows=body.split("\n");
  const counts=new Map<string,number>(), ids=new Map<string,number[]>();
  rows.forEach(t=>counts.set(t.trim(),(counts.get(t.trim())??0)+1));
  blocks.forEach((b,i)=>{
    const t=b.text.trim();
    if(!ids.has(t)) ids.set(t,[]);
    ids.get(t)!.push(i);
  });
  const groups:{label:typeof labels[number];rows:{text:string;index:number;block?:Block;words?:Block["words"]}[]}[]=[];
  rows.forEach((text,index)=>{
    const key=text.trim();
    const list=ids.get(key);
    const block=key && list && list.length===counts.get(key) ? blocks[list.shift()!] : undefined;
    if(block) counts.set(key,counts.get(key)!-1);
    // Keep source row identity even when a line contains several points.
    const points=plain?[text]:text.split(/(?<=[。！？；])(?=[^。！？；”’」』\s]|[ \t]+\S)/u);
    const words=points.length===1?[block?.words]:pointWords(points,block);
    points.forEach((point,i)=>{
      const last=groups.at(-1);
      const match=labels.find(l=>l.test.test(point.trim()))!;
      const label=point.trim()?match:last?.label??labels.at(-1)!;
      if(!last||last.label.label!==label.label) groups.push({label,rows:[]});
      groups.at(-1)!.rows.push({text:point,index,block,words:words[i]});
    });
  });
  if(groups.length>1 && groups[0].rows.every(r=>!r.text.trim())){
    const first=groups.shift()!;
    groups[0].rows.unshift(...first.rows);
  }
  return groups;
}

// Align once across the whole row so repeated words keep their own times.
// A word spanning a split cannot safely be assigned to either point.
function pointWords(points:string[],block?:Block){
  if(!block?.words?.length)return [];
  const result=points.map(()=>[] as NonNullable<Block["words"]>);
  const line=points.join("");
  let i=0, boundary=points[0].length, cursor=0, last=block.anchor.start_ms;
  for(const word of block.words){
    if(!word.text || !Number.isFinite(word.start_ms) || !Number.isFinite(word.end_ms) ||
      word.start_ms<last || word.end_ms<=word.start_ms || word.end_ms>block.anchor.end_ms)return [];
    last=word.end_ms;
    const at=line.indexOf(word.text,cursor);
    if(at<0)return [];
    while(at>=boundary)boundary+=points[++i].length;
    if(at+word.text.length>boundary)return [];
    result[i].push(word);
    cursor=at+word.text.length;
  }
  return result;
}

function original(text:string,b:Block|undefined,words:Block["words"],position:number,seek?:(s:number,b:Block)=>void){
  if(!b || !seek) return text;
  const button=(t:string,ms:number,i:number,end=b.anchor.end_ms)=><button type="button" className="voice-link" key={i}
    aria-current={position>=ms&&position<end?"time":undefined}
    title={new Date(ms).toISOString().slice(11,19)} onClick={()=>seek(ms/1000,b)}>{t}</button>;
  const parts=[]; let cursor=0;
  let last=b.anchor.start_ms;
  for(const w of words??[]){
    if(!Number.isFinite(w.start_ms)||w.start_ms<last||w.start_ms>=b.anchor.end_ms||
      (w.end_ms!==undefined && (w.end_ms<=w.start_ms||w.end_ms>b.anchor.end_ms)))return button(text,b.anchor.start_ms,0);
    last=w.end_ms??w.start_ms;
    const at=text.indexOf(w.text,cursor);
    if(at<0 || !w.text) return button(text,b.anchor.start_ms,0);
    parts.push(text.slice(cursor,at),button(w.text,w.start_ms,at,w.end_ms));
    cursor=at+w.text.length;
  }
  return parts.length?[...parts,text.slice(cursor)]:button(text,b.anchor.start_ms,0);
}

export function Reading({body,lines,plain,seek,en,position}:{
  position:number;body:string;lines:Block[];plain:boolean;seek?:(s:number,b:Block)=>void;en:boolean;
}){
  const groups=useMemo(()=>groupRows(body,lines,plain),[body,lines,plain]);
  return <section className="reading">
    <h2>{plain?(en?"Transcript":"逐字原文"):(en?"Checklist notes":"清单体笔记")}</h2>
    {!body.trim() && <p className="muted">{en?"Record or edit the source to begin.":"开始录音，或切到源码编辑笔记。"}</p>}
    {groups.map(({label,rows},i)=><div key={i} className="reading-group">
      {!plain && body.trim() && <h3><span>{String(i+1).padStart(2,"0")}.</span> <strong>{en?label.en:label.label}</strong></h3>}
      {rows.map(({index,text,block,words},j)=><div key={j} data-utterance={index}
        data-current={block && position>=block.anchor.start_ms && position<block.anchor.end_ms?"true":undefined}
        className={plain?"utterance":"utterance listed"} tabIndex={-1}>
        {original(text,block,words,position,seek)}
      </div>)}
    </div>)}
  </section>;
}

function references(question:string,rows:string[]){
  const quotes=Array.from(question.matchAll(/「([^」]+)」|“([^”]+)”|"([^"]+)"/g),m=>(m[1]||m[2]||m[3]).trim());
  return rows.flatMap((row,i)=>quotes.some(q=>q && (row.includes(q) ||
    (q.endsWith("…") && q.length>1 && row.trimStart().startsWith(q.slice(0,-1)))))?[i]:[]);
}

import {questionRows, type QuestionAction} from "./questionActions";

export function Copilot({content,en,locate,picker,evidence,onQuestion}:{onQuestion:QuestionAction;picker:React.ReactNode;evidence?:{questions:string;hits:Hit[]};content:string;en:boolean;locate:(index:number)=>void}){
  const parts=sections(content);
  const rows=questionText(content).split("\n");
  const valid=evidence && parts.find(s=>s.name==="AI推荐提问")?.body.trim()===evidence.questions;
  const questions=questionRows(content).map(row=>row.text);
  const [choice,setChoice]=useState<number>();
  return <aside className="voice-side" aria-label={en?"Suggested questions":"AI 推荐提问"}>
    <h3>{en?"Suggested questions":"AI 推荐提问"}</h3>
    {picker}
    {!questions.length&&<p className="muted">{en?"Choose Ask to generate questions.":"点击工具栏「提问」生成推荐问题。"}</p>}
    {questions.map((q,i)=>{
      const hits=references(q,rows).filter(index=>!rows[index].startsWith("待问："));
      const add=en?"Insert into transcript":"插入原文待问";
      const remove=en?"Delete suggestion":"删除推荐问题";
      const ref=q.match(/ \[R(\d+)\]$/);
      const item=valid && ref ? evidence?.hits[Number(ref[1])-1] : undefined;
      return <div className="question-card" key={i}>
        <button disabled={!hits.length} onClick={()=>hits.length===1?locate(hits[0]):setChoice(choice===i?undefined:i)}>
          <InlineMarkdown text={item?q.slice(0,ref!.index):q}/><small>{!hits.length?(en?"No exact quote":"无匹配引文"):hits.length===1?(en?"Locate quote":"定位原话 ↗"):(en?"Choose occurrence":"选择引用位置")}</small>
        </button>
        <button type="button" title={add} aria-label={add} onClick={()=>onQuestion("add",i,q)}>＋</button>
        <button type="button" title={remove} aria-label={remove} onClick={()=>{setChoice(undefined);onQuestion("delete",i,q);}}>×</button>
        {choice===i && hits.length>1 && hits.map((hit,j)=><button key={hit} onClick={()=>locate(hit)}>{en?"Match ":"第 "}{j+1}{en?"":" 处"}</button>)}
        {item&&<details className="evidence"><summary title={item.path}>R{ref![1]} · {item.path?item.source:en?"Background":"粘贴背景"} · L{item.line}</summary><p><InlineMarkdown text={item.text}/></p></details>}
      </div>;
    })}
  </aside>;
}
