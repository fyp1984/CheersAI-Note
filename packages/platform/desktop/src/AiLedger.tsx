import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { History, RefreshCw, X } from "lucide-react";
import "./ai-ledger.css";

type Entry = {
  timestamp: number;
  request_id: string;
  caller: "Summary" | "Checklist" | "Notes" | "Copilot";
  model: string;
  status: string;
  redacted: boolean;
  cache_hit: boolean;
  token_count: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  elapsed_ms: number | null;
  skill: string | null;
  provider?:string|null;
  outcome?:string|null;
};

export function AiLedger({en}: {en:boolean}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [query, setQuery] = useState("");
  const [caller, setCaller] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const t = (zh:string, english:string) => en ? english : zh;
  const title = t("AI 调用日志", "AI call log");
  const locale = en ? "en-US" : "zh-CN";
  const date = new Intl.DateTimeFormat(locale, {dateStyle:"short", timeStyle:"medium"});
  const number = (n:number|null) => n?.toLocaleString(locale) ?? "—";
  const yesNo = (value:boolean) => value ? t("是","Yes") : t("否","No");
  const label = (value:Entry["caller"]) => en ? value : {Summary:"摘要", Checklist:"清单", Notes:"笔记生成", Copilot:"智能提问"}[value];

  const stateName=(s:string)=>en?s.replaceAll("_"," "):({started:"已创建",dispatching:"请求已发起",completed:"模型已响应",accepted:"通过校验",local_fallback:"已回退本地规则",rejected:"未通过校验",vault_blocked:"脱敏拦截",model_failed:"模型请求失败",storage_failed:"本地存储失败"} as Record<string,string>)[s]??s;
  const [limit,setLimit]=useState(100);
  async function refresh() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const data = await invoke<Entry[]>("ai_ledger");
      setEntries(data.sort((a,b) => b.timestamp - a.timestamp));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const term = query.trim().toLowerCase();
  const rows = entries.filter(r => (!caller || caller === r.caller) && (!status || status === (r.outcome??r.status))
    && (!term || [r.request_id,r.caller,label(r.caller),r.model,r.status,r.skill,r.provider,stateName(r.outcome??r.status)].join(" ").toLowerCase().includes(term)));
  const known = rows.filter(r => r.token_count !== null);
  const hint = t("搜索请求 ID、模型、技能…","Search request ID, model, skill…");
  const refreshLabel = t("刷新","Refresh");

  return <>
    <button className="ai-ledger-trigger" type="button" aria-haspopup="dialog" title={title} aria-label={title}
      onClick={e => {
        e.currentTarget.focus();
        dialog.current?.showModal();
        search.current?.focus();
        void refresh();
      }}><History/>{title}</button>
    {createPortal(<dialog className="ai-ledger" ref={dialog} aria-labelledby={titleId} lang={locale}
      onKeyDown={e => {
        e.stopPropagation();
        if(e.key==="Escape"){e.preventDefault();dialog.current?.close();return;}
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          search.current?.select();
        }
      }}>
      <div className="al-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" disabled={busy} onClick={refresh}><RefreshCw/>{refreshLabel}</button>
        <button type="button" aria-label={t("关闭","Close")} onClick={() => dialog.current?.close()}><X/></button>
      </div>
      <div className="al-controls">
        <input ref={search} type="search" placeholder={hint} aria-label={hint} value={query} onChange={e=>setQuery(e.target.value)}/>
        <select aria-label={t("调用方","Caller")} value={caller} onChange={e=>setCaller(e.target.value)}>
          <option value="">{t("全部调用方","All callers")}</option>
          {(["Summary","Checklist","Notes","Copilot"] as const).map(c=><option value={c} key={c}>{label(c)}</option>)}
        </select>
        <select aria-label={t("状态","Status")} value={status} onChange={e=>setStatus(e.target.value)}>
          <option value="">{t("全部状态","All statuses")}</option>
          {[...new Set([...entries.map(r=>r.outcome??r.status),status])].filter(Boolean).map(s=><option key={s} value={s}>{stateName(s)}</option>)}
        </select>
      </div>
      <div className="al-stats" role="status">
        <span>{t("调用","Calls")} <b>{rows.length} / {entries.length}</b></span>
        <span>{t("已知 Token","Known tokens")} <b>{number(known.length ? known.reduce((sum,r)=>sum+r.token_count!,0) : null)}</b></span>
        <span>{t("脱敏缓存命中","Cache hits")} <b>{rows.filter(r=>r.cache_hit).length}</b></span>
        <span>{t("已脱敏","Redacted")} <b>{rows.filter(r=>r.redacted).length}</b></span>
        {busy && t("加载中…","Loading…")}
      </div>
      {failed && <p role="alert">{t("读取失败，请刷新重试。","Could not load calls. Try refreshing.")}</p>}
      <div className="al-list" tabIndex={0} role="region" aria-label={title}>
        {!busy && !failed && !rows.length && <p>{entries.length ? t("没有匹配的调用","No matching calls") : t("暂无调用记录","No calls yet")}</p>}
        {rows.slice(0,limit).map(r=><details key={r.request_id}>
          <summary><span>{label(r.caller)}</span> · {r.model} · <strong>{stateName(r.outcome??r.status)}</strong>
            <small>{date.format(r.timestamp*1000)} · {number(r.token_count)} tokens · {r.elapsed_ms === null ? "—" : number(r.elapsed_ms)+" ms"}</small>
          </summary>
          <dl>
            <dt>{t("请求状态","Request status")}</dt><dd>{stateName(r.status)}</dd>
            <dt>{t("请求 ID","Request ID")}</dt><dd>{r.request_id}</dd>
            <dt>{t("服务","Provider")}</dt><dd>{r.provider??"—"}</dd>
            <dt>{t("技能","Skill")}</dt><dd>{r.skill ? (en ? r.skill : ({socratic:"苏格拉底式提问",interview:"深度访谈",decision:"决策澄清",risk:"风险预判","yitang-checklist-notes":"清单体笔记",summary:"摘要","better-notes":"主题笔记（旧版）","topic-notes":"主题笔记"} as Record<string,string>)[r.skill]??"自定义 · "+r.skill) : "—"}</dd>
            <dt>{t("输入 / 输出 Token","Input / output tokens")}</dt><dd>{number(r.prompt_tokens)} / {number(r.completion_tokens)}</dd>
            <dt>{t("脱敏缓存命中","Cache hit")}</dt><dd>{yesNo(r.cache_hit)}</dd>
            <dt>{t("已脱敏","Redacted")}</dt><dd>{yesNo(r.redacted)}</dd>
          </dl>
        </details>)}
        {limit<rows.length&&<button onClick={()=>setLimit(v=>v+100)}>{t("加载更多","Load more")}</button>}
      </div>
    </dialog>,document.body)}
  </>;
}
