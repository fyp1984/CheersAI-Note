import {useEffect,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {Notice,type Feedback} from "./FormField";
import {message} from "./messages";
import {useI18n} from "./i18n";
import {unlock} from "./useTimeline";

type Config={model:{provider?:string;mode:"online"|"local"|"rules";endpoint:string;model_id:string}};
export function ModelPanel({en}:{en:boolean}){
  const {tr:T,locale}=useI18n();
  const [mode,setMode]=useState<Config["model"]["mode"]>("rules");
  const [preset,setPreset]=useState<{endpoint:string;model:string}|null>(null);
  const [lan,setLan]=useState(false);
  const [endpoint,setEndpoint]=useState("");
  const [model,setModel]=useState("");
  const [models,setModels]=useState<string[]>([]);
  const [key,setKey]=useState("");
  const [hasKey,setHasKey]=useState(false);
  const [pending,setPending]=useState(true);
  const [feedback,setFeedback]=useState<Feedback>();
  const online=mode==="online";
  const reply=(text:string,kind:Feedback["kind"]="error")=>setFeedback({text,kind});
  useEffect(()=>{
    let active=true;
    void (async()=>{
      try{
        await unlock();
        const cfg=await invoke<Config>("config_load",{sessionId:null});
        const profile=await invoke<{endpoint:string;model:string}|null>("lan_profile");
        if(!active)return;
        setPreset(profile);setLan(!!profile&&cfg.model.provider==="lan-ollama"&&cfg.model.endpoint===profile.endpoint);
        setMode(cfg.model.mode);setEndpoint(cfg.model.endpoint);setModel(cfg.model.model_id);
      }catch(e){if(active)reply(String(e));}
      finally{if(active)setPending(false);}
    })();
    return ()=>{active=false;};
  },[]);
  useEffect(()=>{
    if(!online||lan)return;
    let active=true;
    void invoke<boolean>("model_key_has").then(v=>{if(active)setHasKey(v);}).catch(()=>{if(active)setHasKey(false);});
    return ()=>{active=false;};
  },[online,lan]);
  const embedding=(id:string)=>/^bge-m3(?::|$)/i.test(id);
  useEffect(()=>{
    if(!lan||!online)return;
    let active=true;
    void invoke<string[]>("lan_models").then(list=>{if(active)setModels(list);})
      .catch(()=>{if(active)reply(en?"Ollama unavailable. Refresh to retry.":"无法连接 Ollama，请刷新重试。");});
    return ()=>{active=false;};
  },[lan,online,en]);
  function valid(){
    if(lan && preset?.endpoint===endpoint)return true;
    try{
      const url=new URL(endpoint.trim());
      if(url.username||url.password||url.search||url.hash||!(url.protocol==="https:"||(url.protocol==="http:"&&url.hostname==="127.0.0.1")))throw Error();
      return true;
    }catch{
      reply(en?"Enter an HTTPS or http://127.0.0.1 endpoint without credentials or query parameters.":"请输入 HTTPS 或 http://127.0.0.1 端点，不要包含凭据或查询参数。");
      return false;
    }
  }
  async function act(action:"save"|"test"|"list"){
    if(pending)return;
    if(online && !valid())return;
    if(action==="save" && online && !model.trim()){reply(T("请选择或填写模型名称"));return;}
    setPending(true);
    reply(en?"Working…":"处理中…","info");
    try{
      if(lan&&(action==="list"||action==="test")){
        const list=await invoke<string[]>("lan_models");
        setModels(list);
        if(action==="list"&&list.length)reply(message(`已加载 ${list.length} 个模型`,locale),"success");
        else if(!list.includes(model))reply(en?"Ollama is reachable but the selected model is unavailable.":"Ollama 可达，未找到选定模型。");
        else reply(en?"Server returned the selected model.":"已连接服务器并确认模型已注册。","success");
      }else if(action==="test"){
        const result=await invoke<string>("model_test",{endpoint:endpoint.trim()});
        reply(result,/HTTP 2\d\d/.test(result)?"success":"info");
      }else if(action==="list"){
        const list=await invoke<string[]>("model_list",{endpoint:endpoint.trim(),apiKey:key.trim()||null});
        setModels(list);
        if(list.length)reply(message(`已加载 ${list.length} 个模型`,locale),"success");
        else reply(T("未返回模型（请检查 Key/端点）"));
      }else{
        if(lan){
          if(embedding(model)){reply(en?"Select a chat model.":"请选择对话模型。");return;}
          const list=await invoke<string[]>("lan_models");
          if(!list.includes(model.trim())){reply(en?"Choose an available text model.":"请选择服务器已注册的文本模型。");return;}
        }
        const cfg=await invoke<Config>("config_load",{sessionId:null});
        const next={...cfg,model:{...cfg.model,mode,...(online?{provider:lan?"lan-ollama":"openai"}:{}),...(online?{endpoint:endpoint.trim(),model_id:model.trim()}:{})}};
        await invoke("config_save",{cfg:next,sessionId:null});
        if(online&&!lan&&key.trim()){await invoke("model_key_set",{key:key.trim()});setHasKey(true);setKey("");}
        reply(T("模型配置已保存"),"success");
      }
    }catch(e){reply(String(e));}finally{setPending(false);}
  }
  return <div className="settings-group ai-form" onInput={()=>setFeedback(undefined)}>
    <label>{T("模型来源")} <select disabled={pending} value={online&&lan?"lan":mode} onChange={e=>{
        const local=e.target.value==="lan"&&!!preset;
        setFeedback(undefined);setKey("");setModels([]);
        if(local&&preset){setEndpoint(preset.endpoint);setModel(preset.model);}
        else if(lan){setEndpoint("");setModel("");}
        setLan(local);setMode(local?"online":e.target.value as typeof mode);
      }}>
      <option value="rules">{T("本地规则")}</option><option value="online">{T("在线大模型")}</option>
      {preset&&<option value="lan">{en?"LAN Ollama":"局域网 Ollama"}</option>}
      {mode==="local"&&<option disabled value="local">{en?"Local model unavailable":"本地推理尚不可用"}</option>}
    </select></label>
    {online ? <>
      {lan&&<Notice feedback={{kind:"info",text:en?"Trusted LAN only. HTTP is unencrypted. Only Vault-redacted text is sent, without an API key.":"仅限可信局域网。HTTP 传输未加密，文本先经 Vault 脱敏，不发送 API Key。"}}/>}
      <label>{T("服务端点")} <input readOnly={lan} title={endpoint||undefined} type="url" value={endpoint} placeholder="https://…/v1/chat/completions" disabled={pending} onChange={e=>{setEndpoint(e.target.value);setModels([]);}}/></label>
      <label>{T("模型名")} {lan ? <select id="lan-model" value={model} disabled={pending} onChange={e=>setModel(e.target.value)}>
        {!models.includes(model)&&<option value={model} disabled>{model||T("请选择或填写模型名称")}</option>}
        {models.map(id=><option key={id} value={id} disabled={embedding(id)}>{id}{embedding(id)?(en?" (embeddings only)":"（仅向量）"):""}</option>)}
      </select> : <input list="model-options" value={model} disabled={pending} placeholder={T("点右侧刷新从服务器加载")} onChange={e=>setModel(e.target.value)}/>}</label>
      {!lan&&<datalist id="model-options">{models.map(m=><option key={m} value={m}/>)}</datalist>}
      {!lan&&<label>API Key <input type="password" autoComplete="off" disabled={pending} value={key} placeholder={hasKey?T("已保存（系统钥匙串）"):T("存入系统钥匙串")} onChange={e=>setKey(e.target.value)}/></label>}
    </> : <p className="muted">{en?"Local rules need no endpoint or API key. No transcript is sent.":"本地规则无需端点或密钥，转写内容不外发。"}</p>}
    <div className="row-buttons">
      <button className="primary" disabled={pending||mode==="local"} onClick={()=>void act("save")}>{T("保存配置")}</button>
      {online&&<>
        <button disabled={pending} onClick={()=>void act("test")}>{T("测试连通性")}</button>
        <button disabled={pending} onClick={()=>void act("list")}>{T("刷新模型列表")}</button>
      </>}
    </div>
    {online&&<p className="muted">{en?"Configure Vault under Security. Online generation requires redaction.":"请在「安全管理」配置 Vault。在线生成前必须完成脱敏。"}</p>}
    {feedback && <Notice feedback={{...feedback,text:message(T(feedback.text),locale)}}/>}
  </div>;
}
