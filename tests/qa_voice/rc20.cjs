// Browser routing contract. Live Vault + model calls are tested by local_agent_acceptance.
const {chromium,webkit}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
for(const [engine,executablePath] of [[chromium,process.env.UAT_CHROME],[webkit,process.env.UAT_WEBKIT]]){
 const b=await engine.launch({executablePath});
 try{
 const p=await b.newPage({viewport:{width:1180,height:800}});
 p.setDefaultTimeout(8000);
 await p.goto(process.env.QA_URL,{waitUntil:'networkidle'});
 await p.evaluate(()=>{
 const api=window.__TAURI_INTERNALS__,old=api.invoke.bind(api);
 window.calls=[];window.connected=true;
 api.invoke=async(cmd,args)=>{
 if(cmd==='note_open')return '# 周会\n\n## 原文转写\n今天决定周五交付压测报告。\n周四由测试组整理失败样本。\n';
 if(cmd==='ai_precheck'){window.calls.push(cmd);return {mode:"online",model_configured:true}}
 if(cmd==='privacy_status'){window.calls.push(cmd);return {host:"127.0.0.1",port:15483,ready:window.connected,versioned:true}}
 if(cmd.startsWith("ai_generate_")){
    window.calls.push(cmd);
    if(!args.content.includes("周五交付压测报告")||args.content.includes('### 01.'))throw Error('unexpected prompt input');
    const [section,content]={questions:['AI推荐提问','1. 「周五交付压测报告」压测报告如何验收？'],checklist:['清单体格式化','- **决定：** 今天决定**周五**交付压测报告。'],summary:['全文内容摘要','周五交付压测报告。'],notes:['智能笔记','### 01. **样本复核**\n\n- **行动项：** **周四**由测试组整理失败样本。']}[cmd.slice(12)];
    return {section,content,count:1,engine:'online'};
 }
 return old(cmd,args)
 };
 });
 await p.locator('.tree-row').last().click();
 await p.waitForTimeout(300);
 const actions=['提问','清单','笔记','摘要'];
 for(const name of actions){
   await p.locator('.desk-tool[aria-label="'+name+'"]').click();
   await p.waitForTimeout(350);
 }
 const calls=await p.evaluate(()=>window.calls);
 assert.deepEqual(calls,['questions','checklist','notes','summary'].flatMap(k=>['ai_precheck','privacy_status','ai_generate_'+k]));
 await p.locator('[data-note-generated] h3').waitFor();await p.locator('[data-note-summary]').waitFor();
 await p.evaluate(()=>window.connected=false);await p.locator('.desk-tool[aria-label="摘要"]').click();
 await p.locator('.vault-settings').waitFor();assert.equal(await p.evaluate(()=>window.calls.filter(k=>k.startsWith('ai_generate_')).length),4);
 console.log(engine.name(),'PASS',JSON.stringify(calls),'Vault unavailable blocked');
 }finally{await b.close()}
}
})().catch(e=>{console.error(e);process.exitCode=1});
