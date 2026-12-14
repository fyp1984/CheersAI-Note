const {chromium,webkit}=require("playwright");
const assert=require('node:assert/strict');
const engine=process.env.QA_ENGINE==='webkit'?webkit:chromium;
(async()=>{
 const b=await engine.launch({executablePath:engine===webkit?process.env.UAT_WEBKIT:process.env.UAT_CHROME||process.env.HOME+"/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell"});
 try{
  const p=await b.newPage({viewport:{width:1190,height:820}});
  const errors=[];p.on("pageerror",e=>errors.push(String(e)));
  p.setDefaultTimeout(5500);
  const L=s=>p.locator(s);
  await p.addInitScript(()=>{
    let note="A.md";
    window.calls=[];
    const choices=["/qa/public","/qa/local","/qa/contract.md"];
    const docs={};
    const config={};
    const handlers={
      'plugin:dialog|open':()=>choices.shift(),
      note_tree:()=>['A.md','B.md'].map(name=>({name,rel:name,is_dir:false,children:[]})),
      note_props:a=>({path:'/qa/'+a.rel}),
      note_open:a=>{note=a.path;return docs[note]||'# '+note+'\n## 原文转写\n周五交付压测报告\n## AI推荐提问\n'},
      note_save:a=>{docs[a.path]=a.content},
      recording_security_status:()=>({locked:false,autoUnlock:true}),
      reference_config:a=>{const key=String(a.note);if(a.value)config[key]=a.value;return config[key]??null},
      reference_preview:a=>({warnings:[],hits:[...a.paths.map((path,i)=>({source:path.split('/').pop(),path,line:i+1,text:['压测错误率需复核','压测成本按月','压测预算上限'][i]})),{source:'Background',line:1,path:'',text:a.background}]}),
      config_load:()=>({model:{mode:'rules',model_id:'',endpoint:''}}),
      ai_precheck:()=>({mode:'rules',model_configured:true,vault_ready:false}),
      ai_generate_questions:()=>({section:'AI推荐提问',content:'1. 「周五交付压测报告」压测预算由谁确认？ [R2]',count:1,engine:'rules'}),
      list_fonts:()=>[]
    };
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(cmd,args={})=>{window.calls.push([cmd,args]);return handlers[cmd]?.(args)}};
  });
  await p.goto(process.env.QA_URL||'http://localhost:5199');
  const note=name=>L('.tree-row').filter({hasText:name}).click();
  await note("A.md");
  await L('.filetree-bottom button').last().click();await L('.settings-nav button').last().click();
  await L('.library-settings>button').click();
  await L('.library-row').waitFor();
  await L('.settings-head button').click();
  await p.getByText('副驾',{exact:true}).click();
  await L('.source-toggle').click();
  const picker=L('.source-picker');
  const shared=picker.locator('input[type=checkbox]').first();
  assert.equal(await shared.isChecked(),false);
  await shared.check();
  for(const name of ['资料库','文档'])await picker.getByRole('button',{name,exact:true}).click();
  await picker.locator('textarea').fill('压测应明确截止时间');
  await L('.tree-row[data-rel="B.md"]').click({button:'right'});
  await L('.context-menu').getByText('在新标签页中打开').click();
  await L('.note-tabs button[title="B.md"]').waitFor();
  assert.equal(await L('.note-tabs button[aria-current]').getAttribute('title'),'A.md');
  assert.equal(await picker.locator('textarea').inputValue(),'压测应明确截止时间');
  await picker.getByText('预览片段').click();
  assert.equal(await L('.source-hit').count(),4);
  await L('.source-hit input').nth(1).uncheck();
  await picker.getByText('用选中资料提问').click();
  await L('details.evidence summary').click();
  assert.equal(await L('details.evidence p').innerText(),'压测预算上限');
  const payload=await p.evaluate(()=>window.calls.find(([cmd])=>cmd==='ai_generate_questions')[1]);
  assert.deepEqual(payload.references,['压测错误率需复核','压测预算上限','压测应明确截止时间']);
  assert.ok(!JSON.stringify(payload).includes('/qa/'));
  await L('.question-card>button:first-child').click();
  await L('.utterance:focus').waitFor();
  await p.keyboard.press('Meta+s');
  await p.waitForFunction(()=>window.calls.some(([c])=>c==='note_save'));
  const body=await p.evaluate(()=>window.calls.find(([cmd])=>cmd==='note_save')[1].content);
  assert.ok(!body.includes('压测应明确截止时间')&&!body.includes('/qa/')&&body.includes('[R2]'));
  if(process.env.QA_DIR)await p.screenshot({path:process.env.QA_DIR+'/references-'+engine.name()+'.png'});
  await note('B.md');await p.waitForFunction(()=>document.querySelector('.preview-host').textContent.includes('B.md'));
  await L('.source-toggle').click();assert.equal(await shared.isChecked(),false);
  assert.equal(await picker.locator('textarea').inputValue(),'');
  assert.equal(await L('.evidence').count(),0);
  await note('A.md');await L('details.evidence summary').waitFor();
  await L('.source-toggle').click();
  assert.equal(await picker.locator('textarea').inputValue(),'压测应明确截止时间');
  assert.ok(await shared.isChecked());assert.deepEqual(errors,[]);
  console.log(engine.name(),"PASS public opt-in, note folder, file, paste, exclusions, citation restore, isolation");
 }catch(e){console.error((await b.contexts()[0].pages()[0].locator('body').innerText()).slice(-600));throw e}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
