import { Fragment, useMemo, type ReactNode } from "react";
import { continues, punctuate, questionEnd } from "./transcriptPunctuation";
import { groupRows } from "./Reading";
import { InlineMarkdown } from "./PolicyPreview";
import type { Block } from "./useReplay";

type Row = ReturnType<typeof groupRows>[number]["rows"][number];
type Seek = (seconds:number, block:Block) => void;
const pending = /^待问[:：]/;

function paragraphs(body:string, lines:Block[]) {
  // Match against the complete, untouched transcript before grouping or punctuating.
  const rows = groupRows(body,lines,true).flatMap(group=>group.rows);
  const groups:Row[][] = [];
  for(const source of rows){
    if(!source.text.trim())continue;
    const row={...source,text:punctuate(source.text.replace(/\r$/, ""),source.words)};
    const last=groups.at(-1);
    if(!last||pending.test(row.text.trim())||pending.test(last[0].text.trim()))groups.push([row]);
    else last.push(row);
  }
  return groups;
}

function punctuation(row:Row,next?:Row) {
  const text = row.text.trim(), following = next?.text.trim() ?? "";
  if (!text || pending.test(text)) return "";
  if (/^[，。！？；：、,.!?;:…）】”’]/.test(following)) return "";
  if (!/\p{Script=Han}/u.test(text)) return next && /[a-z]$/i.test(text) && /^[a-z]/i.test(following) ? " " : "";
  if (/[\p{P}\p{S}]$/u.test(text)) return "";
  if (questionEnd(text)) return "？";
  if (!next) return "。";
  const pause = row.block && next.block ? next.block.anchor.start_ms-row.block.anchor.end_ms : 0;
  if (row.block&&next.block&&row.block.speaker!==next.block.speaker)return "。";
  if (continues(text,following) || /[的地得A-Za-z0-9]$/.test(text)) return "";
  if (pause>=900 || /^(接下来|另外|最后|第二点|第三点)/.test(following)) return "。";
  return pause>=350 || text.length>=6 || /^(但是|所以|然后|不过)/.test(following) ? "，" : "";
}

function speech({text,block,words}:Row,position:number,seek?:Seek) {
  if (!block && pending.test(text.trim())) return <InlineMarkdown text={text}/>;
  if (!block || !seek) return text;
  const {start_ms,end_ms} = block.anchor;
  const link = (value:string,start:number,end:number,key:number) => {
    const play = () => seek(start/1000,block);
    return <span key={key} role="button" tabIndex={0} className="voice-link"
      title={new Date(start).toISOString().slice(11,19)}
      aria-current={position>=start && position<end ? "time" : undefined}
      onClick={play} onKeyDown={e=>{
        if (e.key==="Enter" || e.key===" ") { e.preventDefault(); play(); }
      }}>{value}</span>;
  };
  const parts:ReactNode[] = [];
  let cursor=0, last=start_ms;
  for (const word of words??[]) {
    const at=text.indexOf(word.text,cursor);
    if (!word.text || at<0 || !Number.isFinite(word.start_ms) || !Number.isFinite(word.end_ms) ||
        word.start_ms<last || word.end_ms<=word.start_ms || word.end_ms>end_ms)
      return link(text,start_ms,end_ms,0);
    parts.push(text.slice(cursor,at),link(word.text,word.start_ms,word.end_ms,at));
    cursor=at+word.text.length;
    last=word.end_ms;
  }
  return parts.length ? [...parts,text.slice(cursor)] : link(text,start_ms,end_ms,0);
}

export function TranscriptPreview({body,lines,position,seek,en}:{
  body:string;lines:Block[];position:number;seek?:Seek;en:boolean;
}) {
  const groups = useMemo(()=>paragraphs(body,lines),[body,lines]);
  return <section className="reading">
    <h2>{en?"Transcript":"逐字原文"}</h2>
    {!body.trim() && <p className="muted">{en?"Record or edit the source to begin.":"开始录音，或切到源码编辑笔记。"}</p>}
    {groups.map(rows=><p key={rows[0].index} hidden={!rows[0].text.trim()}
      className={"transcript-paragraph"+(pending.test(rows[0].text.trim())?" pending-question":"")}>
      {rows.map((row,i)=>{
        const anchor=row.block?.anchor;
        return <Fragment key={row.index}>
          <span className="utterance" data-utterance={row.index} tabIndex={-1}
            data-current={anchor && position>=anchor.start_ms && position<anchor.end_ms?"true":undefined}>
            {speech(row,position,seek)}
          </span>{punctuation(row,rows[i+1])}
        </Fragment>;
      })}
    </p>)}
  </section>;
}
