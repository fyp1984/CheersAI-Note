const {webkit,chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('fs');
const dir=process.env.QA_DIR;
const data=fs.readFileSync(process.env.LOG||dir+'/native.log','utf8').split('\n').filter(l=>l.startsWith('audit ')).map(l=>JSON.parse(l.slice(6)));
assert.equal(data.filter(e=>e.outcome==='accepted').length,9);
(async()=>{
for(const engine of [webkit,chromium]){
const b=await engine.launch({executablePath:engine===webkit?process.env.UAT_WEBKIT:process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
try{
for(const locale of ['zh-CN','en']){
const p=await b.newPage({locale,viewport:{width:1024,height:680}});p.setDefaultTimeout(5000);
const L=s=>p.locator(s),snap=async n=>p.screenshot({path:dir+'/'+engine.name()+'-'+locale+'-'+n+'.png'});
await p.addInitScript(l=>localStorage.setItem('cheersai.preview.locale',l),locale);
await p.goto(process.env.QA_URL,{waitUntil:'networkidle'});
await p.evaluate(data=>{const api=window.__TAURI_INTERNALS__,old=api.invoke;api.invoke=(cmd,args)=>cmd==='ai_ledger'?Promise.resolve(data):old(cmd,args)},data);
await L('.ai-ledger-trigger').click();
await L('.al-list details').first().waitFor();
assert.equal(await L('.al-list details').count(),data.length);
await L('.al-list summary').first().click();await snap('ledger');
await L('.al-controls select').last().selectOption("vault_blocked");assert.equal(await L('.al-list details').count(),1);
await L('.al-controls select').last().selectOption('accepted');assert.equal(await L('.al-list details').count(),9);
await L('.al-controls input').fill('interview');assert.equal(await L('.al-list details').count(),1);
await p.keyboard.press('Escape');await L('dialog[open]').waitFor({state:'hidden'});
await L('.version-link').click();await L('.settings-nav button').nth(7).click();
await L('fieldset select').selectOption("risk");await p.waitForTimeout(100);await snap('skills');
assert.equal(await L('fieldset select').inputValue(),"risk");
await L('fieldset input[type=file]').setInputFiles({name:'sample.md',mimeType:'text/markdown',buffer:Buffer.from('请询问试点样本。')});
await L('fieldset button').first().click();await p.waitForTimeout(100);
assert.equal(await L('fieldset textarea').inputValue(),'请询问试点样本。');
await L('.settings-head button').click();await L('.version-link').click();await L('.settings-nav button').nth(7).click();
await L('fieldset textarea').waitFor();assert.equal(await L('fieldset textarea').inputValue(),'请询问试点样本。');
console.log(engine.name(),locale,'PASS history/filter/search/escape/strategy/import/save/reopen');await p.close()
}
}finally{await b.close()}
}
})().catch(e=>{console.error(e);process.exitCode=1});
