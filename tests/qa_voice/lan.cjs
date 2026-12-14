// LAN_IDS is a JSON array from Ollama /api/tags. No model or Vault requests leave the page.
const {webkit}=require('playwright');
const assert=require('node:assert/strict');
const ids=JSON.parse(process.env.LAN_IDS);
const {QA_DIR,QA_URL='http://localhost:5203/',UAT_WEBKIT}=process.env;

async function run(browser,locale){
  const en=locale==='en';
  const p=await browser.newPage({locale,viewport:{width:1024,height:680}});
  p.setDefaultTimeout(4500);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  const L=s=>p.locator(s);
  const snap=async name=>{
    if(QA_DIR)await p.screenshot({path:QA_DIR+'/webkit-'+locale+'-'+name+'.png',animations:'disabled'});
  };
  async function scroll(selector,name){
    const el=L(selector);
    const dimensions=await el.evaluate(e=>[e.scrollHeight,e.clientHeight,e.scrollWidth,e.clientWidth]);
    console.log(locale,name,dimensions);
    const [height,h,w,width]=dimensions;
    assert(height>h && w<=width+1);
    await el.hover();
    await p.mouse.wheel(0,height);
    await p.waitForFunction(s=>{
      const e=document.querySelector(s);
      return e.scrollTop+e.clientHeight>=e.scrollHeight-2;
    },selector);
    await snap(name+'-end');
  }
  await p.addInitScript(l=>localStorage.setItem('cheersai.preview.locale',l),locale);
  await p.goto(QA_URL,{waitUntil:'networkidle'});
  await L('.version-link').waitFor();
  console.log(locale,await L('.version-link').innerText());
  await p.evaluate(ids=>{
    const api=window.__TAURI_INTERNALS__,old=api.invoke;
    window.calls=[];
    const line='会议纪要 · 项目进展 / Meeting notes — decisions and follow-up actions. ';
    const body=Array.from({length:600},(_,i)=>String(i+1)+' '+line.repeat(2)).join('\n');
    api.invoke=async(c,a)=>{
      window.calls.push([c,c==='config_save'?a.cfg.model:c==='configure_vault'?a:null]);
      if(c==='lan_profile')return {endpoint:'http://192.168.0.2:11434/v1/chat/completions',model:ids[0]};
      if(c==='lan_models')return ids;
      if(c==='note_open')return '# 项目周会 / Weekly review\n\n## 原文转写\n\n'+body+'\nEND-600\n';
      return old(c,a);
    };
  },ids);
  await L('.tree-row').last().click();
  await L('.preview-host').getByText('END-600',{exact:false}).first().waitFor({state:'attached'});
  await snap('long');
  await scroll('.preview-host','long');
  await p.keyboard.press('Meta+k');
  await L('.palette-box').waitFor();
  await snap('commands');
  await p.keyboard.press('Escape');
  await L('.version-link').click();
  const tabs=L('.settings-nav button');
  await tabs.first().waitFor();
  assert.equal(await tabs.first().innerText(),en?'About':'关于');
  await snap('about');
  await tabs.last().click();
  const source=L('.ai-form select').first();
  await source.selectOption('lan');
  await L('.ai-form .row-buttons button').last().click();
  await L('.ai-form .success').waitFor();
  assert.deepEqual(await L('#lan-model option').evaluateAll(opts=>opts.map(o=>o.value)),ids);
  assert(await L('#lan-model option[value="bge-m3:latest"]').isDisabled());
  assert.equal(await L('.ai-form input[type=password],.ai-form input[type=number]').count(),0);
  await L('#lan-model').selectOption('glm4:9b');
  await L('.ai-form .primary').click();
  await L('.ai-form .success').waitFor();
  const writes=()=>p.evaluate(()=>window.calls.filter(([c])=>['config_save','model_key_set','configure_vault','start_local_vault'].includes(c)));
  const saved=await writes();
  assert.equal(saved.length,1);
  assert.equal(saved[0][0],'config_save');
  assert.equal(saved[0][1].provider,'lan-ollama');
  assert.equal(saved[0][1].model_id,'glm4:9b');
  await snap('model');
  await L('.settings-head button').click();
  await L('.version-link').click();
  await tabs.last().click();
  await p.waitForFunction(()=>document.querySelector('#lan-model')?.value==='glm4:9b');
  console.log(locale,ids.length,'models, independent save and reopen PASS');
  await tabs.nth(4).click();
  assert.equal(await tabs.nth(4).innerText(),en?'Security':'安全管理');
  const inputs=L('.vault-settings input'),buttons=L('.vault-settings button');
  await inputs.first().fill('192.168.1.2');
  assert.equal(await buttons.count(),2);
  await inputs.last().fill('65536');
  await buttons.first().click();
  await L('.vault-settings .error').waitFor();
  assert.equal((await writes()).length,1);
  await snap('validation');
  await inputs.first().fill('127.0.0.1');
  await inputs.last().fill('15483');
  await buttons.first().click();
  await L('.vault-settings .success').waitFor();
  await buttons.nth(1).click();
  await L('.vault-settings .notice').filter({hasText:/尚未就绪|not ready/}).waitFor();
  await buttons.nth(2).click();
  await L('.vault-settings .success').waitFor();
  assert.deepEqual((await writes()).slice(1),[['configure_vault',{host:'127.0.0.1',port:15483}],['start_local_vault',null]]);
  await snap('security');
  await scroll('.settings-content','security');
  await L('[data-lock-action]').click();
  await L('.recording-security [role=status]').filter({hasText:/已锁定|locked$/}).waitFor();
  await snap('locked');
  await L('[data-lock-action]').click();
  await L('.recording-security [role=status]').filter({hasText:/已解锁|Unlocked/}).waitFor();
  assert.deepEqual(errors,[]);
  console.log(locale,'PASS',JSON.stringify(await writes()));
  await p.close();
}
(async()=>{
  const b=await webkit.launch({executablePath:UAT_WEBKIT||process.env.HOME+'/Library/Caches/ms-playwright/webkit-2359/pw_run.sh'});
  try{for(const locale of ['zh-CN','en'])await run(b,locale)}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
