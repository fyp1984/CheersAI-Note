const {chromium,webkit}=require('playwright'),assert=require('node:assert/strict');
const dir=process.env.QA_DIR||'/tmp/note17';
(async()=>{
for(const [engine,executablePath] of [[chromium,process.env.UAT_CHROMIUM],[webkit,process.env.UAT_WEBKIT]]){
 const b=await engine.launch({executablePath});
 const p=await b.newPage({viewport:{width:1240,height:760}});
 const errors=[];p.on("pageerror",e=>errors.push(String(e)));
 const shot=name=>p.screenshot({path:dir+'/'+engine.name()+'-'+name+'.png'});
 const l=s=>p.locator(s),click=name=>p.getByRole('button',{name,exact:true}).first().click();
 p.setDefaultTimeout(4500);
 try{
 await p.addInitScript(()=>{
  let bridge;window.zz=[];
  Object.defineProperty(window,'__TAURI_INTERNALS__',{configurable:true,get:()=>bridge,set(v){
   bridge=v;const call=v.invoke.bind(v);
   bridge.invoke=async(cmd,a)=>{
    window.zz.push(cmd);
    if(cmd==='note_open')return '# 会议测试\n\n## 原文转写\n\n测试文字\n\n## 后记\n\n下次会议\n';
    if(cmd==='probe_audio')return [['mic','ok'],['system','empty']];
    if(cmd==='start_capture'){window.emit=(kind,value)=>a.events.onmessage({kind,value});window.emit('policylimit',360);return 0}
    if(cmd==='pause_capture'||cmd==='vault_add_sensitive_term')return;
    if(cmd==='stop_capture'){window.emit('stopped');return true;}
    if(cmd==='replay_save')return {tracks:[{source:'mic',rate:16000}],durationMs:1000,blocks:a.blocks,cuts:[]};
    if(cmd==='replay_audio')return new Int16Array(16000).fill(32).buffer;
    return call(cmd,a)
   }
  }})
 });
 await p.goto(process.env.QA_URL||'http://localhost:5207',{waitUntil:'networkidle'});
 await p.waitForTimeout(1300);
 await l('.tree-row').last().click();
 await click('逐字原文');await l('[data-utterance]').first().waitFor();
 await click('目录');await click('放大字号');
 await l('#note-outline button[aria-label="折叠逐字原文"]').click();
 assert.equal(await l('[data-utterance]').first().isVisible(),false);
 await click('展开逐字原文');
 const menu=async()=>{await l('[data-utterance]').first().evaluate(el=>{
   const r=document.createRange();r.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(r);
   el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:480,clientY:320}))
 })};
 await menu();await shot('editor');await click('纠错');await l('.note-selection textarea').fill('测试文稿');await click('应用纠错');
 await l('[data-utterance]').filter({hasText:'测试文稿'}).waitFor();
 await menu();await click('加入敏感词库');await menu();await click('标记重点');
 await click('录音来源');await click('检测音源');await l('.rc-test').getByText(/系统声/).waitFor();await shot('inputs');
 await p.keyboard.press('Escape');
 await l('.playbar-rec').click();await l('[data-confirm-recording]').click();
 await l('.playbar-rec.active').waitFor();
 const emit=n=>p.evaluate(n=>{window.emit('block',{text:'今天我们讨论项目进度然后我们确认明天的会议安排但是时间还没有确定所以需要大家一起商量'.repeat(n),speaker:'me',anchor:{start_ms:1,end_ms:1200},finalized:false})},n);
 const scroll=()=>l('.preview-host').evaluate(el=>[Math.round(el.scrollTop),Math.round(el.querySelector('.reading').getBoundingClientRect().bottom-el.getBoundingClientRect().bottom)]);
 await emit(90);await p.waitForTimeout(450);
 let a=await scroll();console.log(engine.name(),'bottom',a);assert(a[0]>0&&a[1]<=0&&a[1]>-90);
 assert.match(await l('.reading').innerText(),/[，。]/);await shot('following');
 await l('.preview-host').evaluate(el=>el.scrollTop=80);await p.waitForTimeout(120);
 await emit(110);await p.waitForTimeout(240);let h=await scroll();console.log('held',h);assert(Math.abs(h[0]-80)<8);
 await click('回到底部');await p.waitForTimeout(150);await emit(130);await p.waitForTimeout(350);
 let c=await scroll();console.log('resumed',c);assert(c[1]<=0&&c[1]>-90);
 await p.evaluate(()=>{window.emit('quality','系统声未收到音频，仅保留有数据的音轨');window.emit('policypause')});
 await l('.playbar-rec[title="继续"]').waitFor();await click('消息详情');await shot('alerts');await p.keyboard.press('Escape');
 await l('.playbar-rec').click();
 await p.evaluate(()=>window.emit('block',{text:'今天我们讨论项目进度然后我们确认明天的会议安排',speaker:'me',clip_id:'a',anchor:{start_ms:0,end_ms:500},finalized:true}));
 await l('.playbar-rec + button').click();await click('音频工具');await shot('audio');
 for(const cmd of ['pause_capture','vault_add_sensitive_term','replay_save','probe_audio'])assert((await p.evaluate(()=>window.zz)).includes(cmd));
 assert.deepEqual(errors,[]);console.log(engine.name(),'PASS');
 }catch(e){await shot('failure');console.error(errors,e);process.exitCode=1}
 finally{await b.close()}
}
})();
