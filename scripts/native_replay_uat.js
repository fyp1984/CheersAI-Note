// Only compiled in replay-uat. Exercise a temporary note through the native webview.
(async()=>{
  const invoke=window.__TAURI_INTERNALS__.invoke;
  const timings=[];
  let correct=true;
  const sleep=n=>new Promise(r=>setTimeout(r,n));
  try{
    await invoke('uat_seed_clip');
    // These commands run only under the isolated test vault. Never launch
    // Finder/Obsidian or touch the user's real clipboard from the test.
    const treeAssert=(ok,label)=>{if(!ok)throw Error("Tree UAT: "+label);};
    const refuses=async(cmd,args)=>treeAssert(await invoke(cmd,args).then(()=>false,()=>true),cmd+" should reject");
    await invoke("note_mkdir",{dir:"qa-tree"});
    await refuses("note_mkdir",{dir:"qa-tree"});
    await refuses("note_mkdir",{dir:"../outside"});
    const sample=await invoke("note_new",{title:"Example",dir:"qa-tree"});
    const opened=await invoke("note_open_tab",{rel:sample.rel});
    treeAssert(opened===sample.rel,"tab path");
    const initial=await invoke("note_open",{path:sample.rel});
    const copy=await invoke("note_duplicate",{rel:sample.rel});
    treeAssert(copy!==sample.rel && initial===await invoke("note_open",{path:copy}),"copy");
    await refuses("note_rename",{rel:copy,newName:sample.rel.split("/").pop()});
    await refuses("note_rename",{rel:copy,newName:"../invalid"});
    const renamed=await invoke("note_rename",{rel:copy,newName:"Revised"});
    treeAssert(renamed==="qa-tree/Revised.md","rename");
    await invoke("note_move",{rel:renamed,targetDir:""});
    await refuses("note_move",{rel:"qa-tree",targetDir:"qa-tree"});
    treeAssert((await invoke("note_props",{rel:"Revised.md"})).size>0,"properties");
    await invoke("note_delete",{rel:"Revised.md"});
    await invoke("note_delete",{rel:"qa-tree"});
    await refuses("note_delete",{rel:""});
    const visible=await invoke("note_tree");
    treeAssert(!visible.some(n=>["qa-tree","Revised.md",".trash"].includes(n.rel)),"trash");
    const note={rel:"Native QA.md"};
    const path=note.rel;
    const waitFor=async fn=>{
      for(let i=0;i<150;i++){const value=fn();if(value)return value;await sleep(30)}
      throw Error("Timeout "+fn.toString()+" "+document.querySelector('[role=alert]')?.textContent);
    };
    // Switch notes through the UI to force loading the committed index.
    const refresh=await waitFor(()=>Array.from(document.querySelectorAll(".filetree .tree-row")).find(row=>row.textContent.includes("Native QA.md")));
    refresh.click();
    await waitFor(()=>refresh.classList.contains("active"));
    const record=await waitFor(()=>document.querySelector(".playbar-rec:not(:disabled)"));
    record.click();
    (await waitFor(()=>document.querySelector("[data-confirm-recording]"))).click();
    const stop=await waitFor(()=>document.querySelector(".playbar-rec.active + button:not(:disabled)"));
    stop.click();
    const links=await waitFor(()=>document.querySelectorAll(".voice-link").length===4 && document.querySelectorAll(".voice-link"));
    const info=await invoke("replay_load",{path});
    const blocks=info.blocks;
    const absolute=(await invoke('note_props',{rel:path})).path;
    const library=absolute.slice(0,absolute.lastIndexOf('/'))+'/assets-qa';
    const files=[library];
    const query='周五交付压测报告';
    const background='压测错误率低于百分之一';
    const preview=await invoke('reference_preview',{paths:files,note:absolute,query,background});
    if(preview.hits.length!==2)throw Error('reference preview '+JSON.stringify(preview.warnings));
    await invoke('reference_config',{note:absolute,value:{paths:files,shared:[],background}});
    if((await invoke('reference_config',{note:absolute})).background!==background)throw Error('reference config');
    const result=await invoke('ai_generate_questions',{content:'## 原文转写\n'+query,references:preview.hits.map(h=>h.text)});
    if(!result.content.includes('预算')||!result.content.includes('错误率')||!result.content.includes('[R2]'))throw Error('reference generation');

    await invoke("replay_update",{path,cuts:[500]});
    const reopened=await invoke("replay_load",{path});
    correct=info.durationMs>500 && reopened.cuts[0]===500 &&
      (await invoke("note_open",{path})).includes(blocks[0].text);
    const original=AudioBufferSourceNode.prototype.start;
    let clicked=0, expected=0,ctx;
    AudioBufferSourceNode.prototype.start=function(...args){
      ctx=this.context;
      correct=correct && Math.abs(args[1]-expected)<0.001 && this.buffer.length===info.durationMs*16
        && this.buffer.getChannelData(0).some(v=>v!==0);
      const gain=ctx.createGain();gain.gain.value=0;gain.connect(ctx.destination);
      this.disconnect();this.connect(gain);
      original.apply(this,args);
      timings.push(performance.now()-clicked);
    };
    for(let i=0;i<10;i++){
      expected=blocks[0].words[i%4].start_ms/1000;
      clicked=performance.now();
      links[i%4].click();
      if(i===0){
        const t=ctx.currentTime;
        while(ctx.currentTime<=t && performance.now()-clicked<1500)await sleep(5);
        const elapsed=performance.now()-clicked;
        await invoke("uat_clock",{elapsed,advanced:ctx.currentTime>t});
        if(ctx.currentTime<=t || elapsed>=300)throw Error("First audio clock exceeded budget");
      }
      await sleep(95);
    }
    correct=correct && ctx?.currentTime>0 && Number(document.querySelector(".playbar-seek").value)>expected;
    const policy=await invoke('recording_security_set',{locked:true,autoUnlock:false});
    if(!policy.locked || policy.autoUnlock)throw Error("lock");
    for(const cmd of ["replay_load","replay_audio","replay_all","replay_pcm","diarize"]){
      const denied=await invoke(cmd,{path,source:'mix',id:blocks[0].clip_id}).then(()=>false,e=>String(e).includes("锁定"));
      if(!denied)throw Error(cmd+" was not rejected as locked");
    }
    await invoke('recording_security_set',{locked:false,autoUnlock:true});
    const restored=await invoke('replay_load',{path});
    correct=correct && restored.durationMs===info.durationMs;
    // A folder rename and a subsequent note rename must rebind the encrypted
    // reference scope and preserve the replay sidecar without copying audio.
    await invoke("note_mkdir",{dir:"qa-session"});
    await invoke("note_move",{rel:path,targetDir:"qa-session"});
    await invoke("note_rename",{rel:"qa-session",newName:"qa-archive"});
    const newRel=await invoke("note_rename",{rel:"qa-archive/"+path,newName:"Session"});
    const moved=(await invoke("note_props",{rel:newRel})).path;
    treeAssert((await invoke("reference_config",{note:moved})).background===background,"reference migration");
    treeAssert((await invoke("replay_load",{path:newRel})).durationMs===info.durationMs,"replay migration");
    const replay=await invoke("replay_audio",{path:newRel,source:"mix"});
    treeAssert((replay.byteLength??replay.length)>0,"nonempty moved audio");
    const profile=await invoke('lan_profile');
    if(profile){
      const ids=await invoke('lan_models');
      treeAssert(ids.includes(profile.model),'server model id');
      treeAssert(!(await invoke('privacy_status')).port,'expected fresh Vault settings');
      const cfg=await invoke('config_load',{sessionId:null});
      Object.assign(cfg.model,{mode:'online',provider:'lan-ollama',model_id:profile.model,endpoint:profile.endpoint});
      await invoke('config_save',{cfg,sessionId:null});
      const pre=await invoke('ai_precheck');
      treeAssert(pre.mode==='online'&&pre.model_configured,'server precheck');
      const transcript='## 原文转写\n周五交付压测报告\n项目预算将交给财务复核\n周四由测试组整理失败样本';
      treeAssert((await invoke('config_load',{sessionId:null})).model.model_id===profile.model,'independent save');
      const blocked=await invoke('ai_generate_summary',{content:transcript}).then(()=>false,e=>String(e).startsWith('Vault'));
      treeAssert(blocked,'block raw text');
      treeAssert((await invoke('ai_ledger')).some(e=>e.status==='vault_blocked'&&!e.redacted),'audit blocked');
      await invoke('configure_vault',{host:'127.0.0.1',port:25483});
      await invoke('start_local_vault');
      await invoke('start_local_vault');
      treeAssert((await invoke('privacy_status')).ready,'vault ready');
      await invoke('uat_report',{detail:'model saved without Vault, unredacted request blocked, local Vault started twice and ready'});
      const catalog=(action='list',args={})=>invoke('agent_skills',{action,...args});
      const defaults=(await catalog()).active;
      treeAssert(defaults.notes==='better-notes'&&defaults.questions==='socratic'&&defaults.summary==='summary'&&defaults.checklist==='yitang-checklist-notes','defaults');
      const source=await invoke('reference_preview',{paths:[library],note:moved,query:'压测预算和压测报告',background:'压测报告要求错误率低于千分之一'});
      treeAssert(source.hits.length===2,'context search');
      const references=source.hits.map(h=>h.text);
      await invoke('uat_report',{detail:'context: '+JSON.stringify(references)});
      const call=async(task,content=transcript,refs=references)=>{
        const r=await invoke('ai_generate_'+task,{content,references:refs});
        await invoke('uat_report',{detail:task+' '+r.engine+' '+r.section+' '+r.content});
        treeAssert(r.engine==='online'&&r.count>0,task+' not accepted');
        return r.content;
      };
      await call('questions',transcript,[]);
      const grounded=await call('questions');
      treeAssert(grounded.includes('[R'),'reference');
      await call('checklist');
      await call('notes');
      await call('summary');
      await call('summary');
      for(const [task,rule,match] of [
        ['notes','只写一项，标题必须为交付安排，正文聚焦压测报告。','交付安排'],
        ['summary','仅一句，必须以本周重点开头，概括交付日期。','本周重点'],
        ['checklist','只摘录包含周四的那一行，其他行一律省略。','周四'],
        ['questions','只问一个关于压测报告验收标准的问题，必须包含验收两个字。','验收']
      ]){
        const cfg=await catalog('save',{task,name:'Test '+task,prompt:rule});
        const id=cfg.active[task];
        treeAssert(id!==defaults[task]&&Object.keys(defaults).every(k=>k===task||cfg.active[k]===defaults[k]),'routing');
        const result=await call(task,transcript,[]);
        treeAssert((task!=='notes'||(result.match(/^### /gm)||[]).length===1)&&result.includes(match)&& (task!=='checklist'||result.split('\n').length===1),task+' custom intent');
        await catalog('delete',{task,id});
      }
      const edited=await catalog('save',{task:'summary',id:'summary',name:'摘要',prompt:'用一句话概括，以会议结论开头。'});
      treeAssert(edited.skills.some(s=>s.id==='summary'&&s.modified),'update');
      const reset=await catalog('reset',{task:'summary',id:'summary'});
      treeAssert(reset.skills.some(s=>s.id==='summary'&&!s.modified),'reset');
      const done=(await invoke('ai_ledger')).filter(e=>e.status==='completed');
      treeAssert(done.length===10 && done.some(e=>e.cache_hit),'ledger');
      treeAssert(done.every(e=>e.outcome==='accepted' && e.prompt_tokens+e.completion_tokens===e.token_count && e.token_count>0 && e.redacted && e.skill),'usage');
      treeAssert(Object.values(defaults).every(id=>done.some(e=>e.skill===id)),'skill audit');
      await invoke('uat_report',{detail:'PASS 4 agents x built-in/custom, context, reset, 10 accepted, usage reconciled'});
    }
  }catch(e){correct=false;await invoke("finish_replay_uat",{timings,offsetOk:false,failure:String(e)});return}
  await invoke('finish_replay_uat',{timings,offsetOk:correct});
})();
