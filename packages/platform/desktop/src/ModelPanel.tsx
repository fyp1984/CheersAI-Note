import "./settings-help.css";
import {useEffect,useState,useRef} from "react";
import {invoke} from "@tauri-apps/api/core";
import {Notice,type Feedback} from "./FormField";
import {message} from "./messages";
import {useI18n} from "./i18n";
import {unlock} from "./useTimeline";

type Config={model:{provider?:string;mode:"online"|"local"|"rules";endpoint:string;model_id:string}};
export function ModelPanel({en}:{en:boolean}){
  const {tr:T,locale}=useI18n();
  const changed=useRef(false);
  const flush=useRef(()=>{});
  flush.current=()=>{if(changed.current&&!pending){changed.current=false;void act("save")}};
  useEffect(()=>()=>flush.current(),[]);
  const [help,setHelp]=useState(false);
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
        setPreset(profile);setLan(cfg.model.mode==="online"&&!!profile&&cfg.model.provider==="lan-ollama"&&cfg.model.endpoint===profile.endpoint);
        setMode(cfg.model.mode);
        if(cfg.model.provider!=="lan-ollama"||cfg.model.mode==="online"){
          setEndpoint(cfg.model.endpoint);setModel(cfg.model.model_id);
        }
      }catch(e){if(active)reply(String(e));}
      finally{if(active)setPending(false);}
    })();
    return ()=>{active=false;};
  },[]);
  const embedding=(id:string)=>/(?:^|[/:_-])(?:bge-m3|embed(?:ding|dings)?|reranker)(?:[/:_-]|$)/i.test(id);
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
  useEffect(()=>{
    if(!changed.current||pending||mode==="local")return;
    const id=setTimeout(()=>{changed.current=false;void act("save")},lan||!online?50:800);
    return ()=>clearTimeout(id);
  },[mode,lan,endpoint,model,key,pending]);
  async function act(action:"save"|"test"|"list"){
    if(pending)return;
    if(online && !valid())return;
    if(action==="save" && online && !model.trim()){reply(T("请选择或填写模型名称"));return;}
    setPending(true);
    reply(en?"Working…":"处理中…","info");
    try{
      if(online&&lan&&(action==="list"||action==="test")){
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
        if(online&&embedding(model.trim())){reply(en?"Select a chat model.":"请选择对话模型。");return;}
        if(online&&lan){
          const list=await invoke<string[]>("lan_models");
          if(!list.includes(model.trim())){reply(en?"Choose an available text model.":"请选择服务器已注册的文本模型。");return;}
        }
        const cfg=await invoke<Config>("config_load",{sessionId:null});
        const target=endpoint.trim().replace(/\/v1\/*$/,"/v1/chat/completions");
        const next={...cfg,model:{...cfg.model,mode,...(online?{
          provider:lan?"lan-ollama":"openai",endpoint:target,model_id:model.trim()
        }:{})}};
        await invoke("config_save",{cfg:next,sessionId:null,modelOnly:true});
        if(online&&!lan&&key.trim()){
          try{await invoke("model_key_set",{key:key.trim(),endpoint:target});}
          catch{
            reply(en?"Model saved, but key storage failed. Retry before generating.":"模型已保存，但密钥写入失败。请重新保存密钥后再生成。");
            return;
          }
          setHasKey(true);setKey("");
        }
        const saved=await invoke<Config>("config_load",{sessionId:null});
        const check=await invoke<{mode:string;model_configured:boolean;message:string}>("ai_precheck");
        if(check.mode!==mode||!check.model_configured||saved.model.mode!==mode||
          (online&&(saved.model.model_id!==model.trim()||saved.model.provider!==next.model.provider||
            saved.model.endpoint!==target))){
          reply(en?"Could not verify the active model. Reopen settings and check the selection.":"未能确认模型生效，请重新打开设置核对。");
          return;
        }
        setEndpoint(saved.model.endpoint);setModel(saved.model.model_id);
        reply(en?"Saved. The next generation uses these settings.":"模型配置已保存，下次生成自动生效，无需重启。","success");
      }
    }catch(e){reply(String(e));}finally{setPending(false);}
  }
  return <div className="settings-group ai-form" onChangeCapture={()=>{changed.current=true;setFeedback(undefined)}} onBlur={e=>{
     if(changed.current&&!pending&&!e.currentTarget.contains(e.relatedTarget as Node)){changed.current=false;void act("save")}
   }}>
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
    <div className="settings-help">
      <button type="button" aria-expanded={help} aria-controls="model-guide" onClick={()=>setHelp(!help)}>
        {en?"Which model should I choose?":"如何选择模型？"}
      </button>
      <div id="model-guide" hidden={!help}>
        <dl>
          <dt>{en?"Offline":"离线摘录"}</dt>
          <dd>{en?"Use local rules to extract key sentences without model fees.":"选「本地规则」，摘录原文，不产生模型费用。"}</dd>
          <dt>{en?"Live Q&A":"会中追问"}</dt>
          <dd>{en?"For an online service, select “Online LLM” and use a fast, small chat model in your language.":"用云服务时选「在线大模型」，优先选支持会议语言、响应快的小型对话模型。"}</dd>
          <dt>{en?"Long meetings":"长会复盘"}</dt>
          <dd>{en?"Choose a chat model with room for the transcript, prompt and reply.":"选长上下文对话模型，确保能容纳转写全文、提示词和回答。"}</dd>
        </dl>
        <p>{en?"Try the same sample and compare accuracy, speed and cost. Embedding and reranking models cannot write notes.":"用同一段样例比较准确度、响应速度和费用。向量和重排模型不能生成笔记。"}</p>
        {online&&<p>{lan
          ? (en?"Choose a chat model installed on the Ollama server.":"从 Ollama 服务器已安装的模型中选择对话模型。")
          : (en?"Enter the OpenAI-compatible chat endpoint. Refresh the list or enter the exact model ID. A connection test alone cannot verify generation.":"填写兼容 OpenAI 的对话端点，刷新列表选择模型或输入完整模型 ID。连通性测试不能确认生成是否成功。")}</p>}
      </div>
    </div>
    {online ? <>
      {lan&&<Notice feedback={{kind:"info",text:en?"Trusted LAN only. HTTP is unencrypted. Only Vault-redacted text is sent, without an API key.":"仅限可信局域网。HTTP 传输未加密，文本先经 Vault 脱敏，不发送 API Key。"}}/>}
      <label>{T("服务端点")} <input readOnly={lan} title={endpoint||undefined} type="url" value={endpoint} placeholder="https://…/v1/chat/completions" disabled={pending} onChange={e=>{setEndpoint(e.target.value);setModels([]);setKey("");setHasKey(false);}}/></label>
      <label>{T("模型名")} {lan ? <select id="lan-model" value={model} disabled={pending} onChange={e=>setModel(e.target.value)}>
        {!models.includes(model)&&<option value={model} disabled>{model||T("请选择或填写模型名称")}</option>}
        {models.map(id=><option key={id} value={id} disabled={embedding(id)}>{id}{embedding(id)?(en?" (not a chat model)":"（非对话模型）"):""}</option>)}
      </select> : <input list="model-options" value={model} disabled={pending} placeholder={en?"Model ID or refresh the list":"输入模型 ID 或刷新列表选择"} onChange={e=>setModel(e.target.value)}/>}</label>
      {!lan&&<datalist id="model-options">{models.filter(m=>!embedding(m)).map(m=><option key={m} value={m}/>)}</datalist>}
      {!lan&&<label>API Key <input type="password" autoComplete="off" disabled={pending} value={key} placeholder={hasKey?T("已保存（系统钥匙串）"):(en?"Enter the key for this service":"输入此服务的密钥，保存到系统钥匙串")} onChange={e=>setKey(e.target.value)}/></label>}
    </> : <p className="muted">{mode==="local"?(en?"Switch to local rules for offline use.":"离线使用请切换到本地规则。"):
      (en?"Local rules extract key sentences, suggest questions and list decisions and actions. Transcripts stay on this device.":"本地摘录关键句、推荐提问并整理决定和行动项。无需密钥，转写内容不外发。")}</p>}
    <div className="row-buttons">
      <small>{en?"Valid changes save automatically.":"有效配置自动保存。"}{online&&!lan&&(en?" Re-enter the key if you change the endpoint.":"更换端点后请重新填写密钥。")}</small>
      {online&&<>
        <button disabled={pending} onClick={()=>void act("test")}>{T("测试连通性")}</button>
        <button disabled={pending} onClick={()=>void act("list")}>{T("刷新模型列表")}</button>
      </>}
    </div>
    {online&&<p className="muted">{en?"You can save settings now. Connect Vault under Security before online generation.":"可先保存配置。在线生成前，请在「安全管理」连接 Vault 进行脱敏。"}</p>}
    {feedback && <Notice feedback={{...feedback,text:message(T(feedback.text),locale)}}/>}
  </div>;
}
