// Browser integration using real Web Audio and the built React UI. IPC is synthetic.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || '/tmp/node_modules/playwright-core');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.UAT_CHROME || process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
 try {
 const page=await browser.newPage();
 page.on("dialog",dialog=>dialog.accept());
 page.setDefaultTimeout(5000);
 const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.addInitScript(()=>{
  let channel;
  window.starts=[];
  const start=AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start=function(...args){window.starts.push(args);return start.apply(this,args)};
  const block=(id,start)=>({speaker:"me",text:"今天开会",clip_id:id,anchor:{start_ms:start,end_ms:start+900},finalized:true});
  const blank={tracks:[],blocks:[],durationMs:0,cuts:[]};
  const handlers={
   recording_security_status:()=>({locked:false,autoUnlock:true}),
   note_tree:()=>[{name:'demo.md',rel:'demo.md',is_dir:false,children:[]}],
   note_open:()=>localStorage.body || '# demo\n\n## 原文转写\n\n## 清单体格式化\n',
   note_save:a=>{localStorage.body=a.content},
   component_list:()=>[{id:'asr_pack',installed:true}],
   start_capture:a=>{channel=a.events;channel.onmessage({kind:'block',value:block('a',100)})},
   pause_capture:a=>{if(!a.paused)channel.onmessage({kind:'block',value:block('b',3600)})},
   stop_capture:()=>{setTimeout(()=>{channel.onmessage({kind:'aligned',value:{id:'b',words:[{text:"今天",start_ms:3600},{text:"开会",start_ms:4000}]}});channel.onmessage({kind:'stopped'})},80)},
   replay_save:a=>{const info={tracks:['mix','mic','system'].map(source=>({source,rate:16000})),blocks:a.blocks,durationMs:5000,cuts:[]};localStorage.info=JSON.stringify(info);return info},
   replay_load:()=>JSON.parse(localStorage.info||'null')||blank,
   replay_update:a=>{const info={...JSON.parse(localStorage.info),cuts:a.cuts};localStorage.info=JSON.stringify(info);return info},
   replay_audio:a=>{window.lane=a.source;return Int16Array.from({length:80000},(_,i)=>Math.sin(i/12)*250).buffer}
  };
  window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(cmd,args)=>handlers[cmd]?.(args)};
 });
 const click=async title=>page.locator('.playbar [title="'+title+'"]').click();
 const open=async()=>{await page.goto(process.env.QA_URL||'http://localhost:5199');await page.getByText('demo.md',{exact:true}).first().click()};
 await open();await click('录音');await page.locator('[data-confirm-recording]').click();await click('暂停');await click('继续');await click('停止录音');
 await page.locator('.voice-link').nth(2).click();
 assert.equal(await page.evaluate(()=>window.starts.at(-1)[1]),4);
 await page.locator('select[aria-label="音轨"]').selectOption('mic');
 await page.waitForFunction(()=>window.lane==='mic');
 await page.locator('.playbar-seek').evaluate(e=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'2');e.dispatchEvent(new Event('input',{bubbles:true}))});
 await page.getByText('在此切分',{exact:true}).click();
 await page.locator('.voice-regions button').first().click();
 assert.deepEqual(await page.evaluate(()=>window.starts.at(-1)),[0,0,2]);
 await open();await page.locator('.voice-link').nth(1).click();
 assert.equal(await page.evaluate(()=>window.starts.at(-1)[1]),3.6);
 await page.getByText('分段',{exact:true}).click();await page.locator('[title^="合并"][title$="相邻片段"]').click();
 await page.waitForFunction(()=>!JSON.parse(localStorage.info).cuts.length);
 assert.deepEqual(errors,[]);
 console.log('PASS pause, duplicate sentence, delayed alignment, word click, source, segment boundaries, reopen, merge');
 }catch(e){const p=browser.contexts()[0].pages()[0];console.error((await p.locator('body').innerText()).slice(0,500));throw e}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
