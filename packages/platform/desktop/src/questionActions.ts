export type QuestionAction = (action:"add"|"delete", index:number, question:string)=>void;

function parts(content:string) {
  const headings=Array.from(content.matchAll(/^## ([^\r\n]+)$/gm));
  return headings.map((h,i)=>({
    name:h[1].trim(), from:h.index!+h[0].length, to:headings[i+1]?.index??content.length
  }));
}

export function questionRows(content:string) {
  return parts(content).filter(s=>s.name==="AI推荐提问").flatMap(s=>{
    const body=content.slice(s.from,s.to);
    return Array.from(body.matchAll(/[^\n]+(?:\n|$)/g),m=>{
      const from=s.from+m.index!;
      const text=m[0].replace(/^\s*(?:\d+[.、)]|[-*])\s*/,"").trim();
      return {text,from,to:from+m[0].length};
    }).filter(row=>row.text);
  });
}

export function pendingQuestion(question:string) {
  return "待问："+question.trim();
}

export function applyQuestion(content:string,action:"add"|"delete",index:number,question:string):string {
  const row=questionRows(content)[index];
  if(!row || row.text!==question)return content;
  if(action==="delete")return content.slice(0,row.from)+content.slice(row.to);

  const transcript=parts(content).find(s=>s.name==="原文转写");
  const end=transcript?.to??content.length;
  const before=content.slice(0,end);
  const nl=before.includes("\r\n")?"\r\n":"\n";
  const prefix=before.endsWith("\n")?"":nl;
  return before+prefix+(transcript?"":"## 原文转写"+nl+nl)+pendingQuestion(question)+nl+content.slice(end);
}
