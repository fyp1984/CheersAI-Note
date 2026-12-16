const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({executablePath:process.env.UAT_CHROME||process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
 const p=await b.newPage();
 p.setDefaultTimeout(5500);
 try{
 await p.addInitScript(()=>{
 let events,policy={locked:localStorage.automatic==='false',autoUnlock:localStorage.automatic!=='false'};
 window.calls=[];
 const handlers={
  recording_security_status:()=>policy,
  recording_security_set:a=>{localStorage.automatic=a.autoUnlock;return policy=a},
  component_list:()=>[{id:'asr_pack',installed:true}],
  note_tree:()=>[{name:'qa.md',rel:'qa.md',children:[],is_dir:false}],
  note_open:()=>localStorage.doc||'# QA\n## 原文转写\n\n',
  note_save:a=>{if(!localStorage.failed){localStorage.failed='1';throw Error('simulated disk full')}localStorage.doc=a.content},
  draft_save:a=>{window.draft=a.content},
  replay_save:a=>{const info={tracks:[{source:'mic',rate:16000}],durationMs:5000,cuts:[],blocks:a.blocks};localStorage.info=JSON.stringify(info);return info},
  replay_load:()=>JSON.parse(localStorage.info||'null'),
  replay_audio:()=>new Int16Array(80000).fill(55).buffer,
  start_capture:a=>{events=a.events;events.onmessage({kind:'block',value:{text:'保留这一句',anchor:{start_ms:0,end_ms:1200},speaker:'me',finalized:true}})},
 };
 window.disconnect=()=>{events.onmessage({kind:'error',value:'断流'});events.onmessage({kind:'stopped'})};
 window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(c,a)=>{window.calls.push(c);return handlers[c]?.(a)}};
 });
 const L=s=>p.locator(s);
 await p.goto(process.env.QA_URL||'http://localhost:5199');
 await L('.tree-row').first().click();await L('.playbar-rec').click();await L('[data-confirm-recording]').click();
 await L('.playbar-rec.active').waitFor();await p.evaluate(()=>window.disconnect());
 await L('.playbar-rec + button').click();
 await p.waitForFunction(()=>window.draft?.includes('保留这一句')&&localStorage.failed);
 assert.ok(await L('.playbar-rec').isDisabled());
 await L('.playbar-rec + button').click();
 await L('.voice-link').first().click();
 assert.equal(await p.evaluate(()=>localStorage.doc.match(/保留这一句/g).length),1);
 await L('.playbar [aria-label="音频工具"]').click();
 await L('.playbar button[title*="WAV"]').click();await L('[role=alertdialog] button').first().click();
 assert.ok(!await p.evaluate(()=>window.calls.includes('replay_export_wav')));
 await L('[aria-label="设置"]').click();await p.getByText('安全管理',{exact:true}).first().click();
 await L('.recording-security input').uncheck();
 await L('[data-lock-action]').click();
 await L('[data-unlock]').waitFor();
 assert.equal(await L('.voice-link').count(),0);
 await p.reload();await L('.tree-row').first().click();await L('[data-unlock]').waitFor();
 assert.ok(!await p.evaluate(()=>window.calls.includes('replay_audio')));
 await L('[data-unlock]').click();await L('[data-lock-action]').click();await L('.voice-link').first().waitFor();
 console.log('PASS simulated interruption, failed note write, draft, retry, export cancellation, lock and restart');
 }catch(e){console.error((await p.locator('body').innerText()).slice(0,450));throw e}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
