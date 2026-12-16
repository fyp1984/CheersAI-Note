type Item = { rel: string; is_dir: boolean; children: Item[] };
export function folders(tree: Item[]): Item[] {
  return tree.flatMap(n => n.is_dir && n.rel.split("/").length <= 8 ? [n, ...folders(n.children)] : []);
}

export function suggest(rel: string, modified: number) {
  const date = new Date(modified);
  const day = [date.getFullYear()%100, date.getMonth()+1, date.getDate()]
    .map(v=>String(v).padStart(2,"0")).join("");
  const stem = rel.split("/").at(-1)!.slice(0,-3);
  if (/^(\d{6}-|\d{2}\. )/.test(stem)) return stem;
  const dated = /^(\d{4})-(\d{2})-(\d{2})[ _-]+(.+)$/.exec(stem);
  return dated ? dated[1].slice(2)+dated[2]+dated[3]+"-"+dated[4] : day+"-"+stem;
}

export function preview(tree: Item[], rel: string, dir: string, stem: string, en=false) {
  const items = dir ? folders(tree).find(n=>n.rel===dir)?.children : tree;
  const target = (dir ? dir+"/" : "")+stem+".md";
  const invalid = (zh:string, english:string)=>({target,error:en?english:zh});
  if (!items || !stem || stem.trim()!==stem || /[. ]$|\.md$/i.test(stem) ||
      [...stem].length>80 || /\p{Extended_Pictographic}/u.test(stem) ||
      target.split("/").some(p=>!p || p.startsWith(".") || /^assets$/i.test(p) ||
        /[\\:*?"<>|\p{Cc}\p{Cf}]|[. ]$/u.test(p)) || stem.includes("/"))
    return invalid("请检查目录和文件名，名称最多 80 字，不含扩展名。","Check the folder and name. Use up to 80 characters without an extension.");
  const siblings=items.filter(n=>!n.is_dir && n.rel!==rel).map(n=>n.rel.split("/").at(-1)!.slice(0,-3));
  const numbered = /^(\d{2})\. ([^\s：]{2,8})：([^：]{4,15}?)(?: V[1-9]\d*)?$/u.exec(stem);
  const date = /^(\d{2})(\d{2})(\d{2})-\S/.exec(stem);
  if (date) {
    const [,y,m,d]=date;
    const day=new Date(Date.UTC(2000+Number(y),Number(m)-1,Number(d)));
    if(day.getUTCMonth()+1!==Number(m) || day.getUTCDate()!==Number(d))
      return invalid("请使用有效日期。","Enter a valid date.");
  } else if (numbered) {
    const [,num,word]=numbered;
    const fixed:Record<string,string>={"00":"顶层","01":"背景","02":"边界"};
    if ((fixed[num] && word!==fixed[num]) || (word==="顶层" && num!=="00") ||
        (num>="90" && num<"95" && !word.includes("复盘")) || num>="95")
      return invalid("00 顶层、01 背景、02 边界、90–94 复盘。95+ 废弃件需另行标记，不能在此归档。","Check reserved roles. Deprecated files (95+) require separate handling.");
    if(num!=="00" && !siblings.some(s=>s.startsWith("00. 顶层：")))
      return invalid("请先在目标目录建立 00. 顶层。","Create the 00. 顶层 entry in the destination first.");
    const peers=siblings.filter(s=>s.startsWith(num+". "));
    const base=stem.replace(/ V[1-9]\d*$/,"");
    if (peers.some(s=>s.replace(/ V[1-9]\d*$/,"")!==base))
      return invalid("该编号已有其他主题，请核对阅读顺序。","A different topic already uses this number.");
    const version=/ V([1-9]\d*)$/.exec(stem);
    if (version && Number(version[1])>1 && !peers.includes(base+" V"+(Number(version[1])-1)))
      return invalid("版本号不能跳号。","Use consecutive versions.");
    if (peers.length && !version)
      return invalid("同名并列请追加 V1、V2 等版本号。","Add a version suffix such as V1 or V2.");
  } else return invalid("请用 NN. 短词：说明（说明 4–15 字）或 YYMMDD-主题。","Use NN. Keyword：Description (4–15 characters) or YYMMDD-Topic.");
  if (target===rel) return invalid("路径未变化。","Path unchanged.");
  if (items.some(n=>n.rel.normalize().toLowerCase()===target.normalize().toLowerCase()))
    return invalid("同名项已存在，请修改名称。","Name already exists.");
  return {target,error:""};
}
