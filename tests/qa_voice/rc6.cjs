const {chromium,webkit}=require("playwright");
const assert=require("node:assert/strict");
const engine=process.env.QA_ENGINE==="webkit"?webkit:chromium;
(async()=>{
 const browser=await engine.launch({headless:true,executablePath:engine===webkit?process.env.UAT_WEBKIT:process.env.UAT_CHROME||process.env.HOME+"/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell"});
 try{
  const p=await browser.newPage({viewport:{width:1024,height:800}});
  const errors=[]; p.on('pageerror',e=>errors.push(String(e)));
  p.setDefaultTimeout(6000);
  const L=s=>p.locator(s);
  const snap=async name=>{if(process.env.QA_DIR)await p.screenshot({path:process.env.QA_DIR+"/"+engine.name()+"-"+name+".png"})};
  await p.addInitScript(()=>localStorage.setItem("cheersai.preview.locale","en"));
  await p.goto(process.env.QA_URL||'http://localhost:5199/');
  await L('.app-shell').waitFor();
  await p.evaluate(()=>{
   const api=window.__TAURI_INTERNALS__,invoke=api.invoke;
   window.calls=[];
   api.invoke=(cmd,args)=>{window.calls.push(cmd);
    if(cmd==='note_open')return Promise.resolve('---\ntype: meeting\ntitle: 01\ndate: 2026-12-10\nredacted: true\n---\n\n# 01\n\n## 原文转写\n\n大家好好想想再说说。\n\n## 清单体格式化\n\n- 已有行动\n\n## AI推荐提问\n\n## 全文内容摘要\n');
    return invoke(cmd,args);
   }
  });
  await L('.tree-row').last().click();
  await L('.reading-addendum').waitFor();
  const text=await L('.preview-host').innerText();
  assert.ok(!/type: meeting|redacted:|清单体格式化|AI checklist|Summary/.test(text));
  assert.ok(text.includes("已有行动")&&text.includes("大家好好想想再说说"));
  await snap('note');
  await L('.filetree-bottom button').last().click();
  const tabs=L('.settings-nav button');
  await tabs.nth(1).click();
  const dims=await L('.settings-group label input,.settings-group label select').evaluateAll(els=>els.map(el=>[el.offsetWidth,el.offsetHeight,getComputedStyle(el).borderRadius]));
  assert.equal(dims.length,9);assert.equal(new Set(dims.map(a=>a.join())).size,1);assert.equal(dims[0][1],36);
  const width=L('.settings-group input[type=number]').last();await width.fill('7600');await width.blur();assert.equal(await width.inputValue(),'1100');
  console.log(engine.name(),dims[0],'width bounded');await snap("appearance");
  await tabs.nth(7).click();
  const skills=L('.skills-list button');await skills.last().waitFor();assert.equal(await skills.count(),3);
  for(let i=0;i<3;i++){
    await skills.nth(i).click();const yaml=L('.skills-editor textarea');
    assert.ok(await yaml.evaluate(e=>e.readOnly));assert.doesNotMatch(await yaml.inputValue(),/\p{Script=Han}/u);
  }
  await skills.filter({hasText:"Checklist"}).click();await snap("skills");
  await p.getByText('Edit original',{exact:true}).click();
  assert.ok((await L('.skills-editor textarea').inputValue()).includes("清单体"));
  assert.ok(!await p.evaluate(()=>window.calls.includes("skill_save")));
  await tabs.last().click();
  await L('.ai-form select:not(:disabled)').waitFor();
  assert.equal(await L('.ai-form input').count(),0);
  await L('.ai-form .primary').click();
  await L('.ai-form .success').waitFor();
  await L('.ai-form select').selectOption('online');
  await L('.ai-form .row-buttons button').nth(1).click();
  await L('.ai-form .error').waitFor();
  await L('.ai-form .primary').click();
  assert.equal(await L('.notice').count(),1);
  assert.ok(!await p.evaluate(()=>window.calls.includes("model_test")));
  await snap('validation');
  await tabs.nth(4).click();
  await L('.vault-settings input').last().fill("12345");
  await L('.vault-settings .primary').click();
  await L('.vault-settings .success').waitFor();
  await L('.vault-settings button').nth(1).click();
  await L('.vault-settings .notice').filter({hasText:"not ready"}).waitFor();
  assert.deepEqual(errors,[]);
  console.log("PASS frontmatter, one reading surface, English skills, preserved YAML, local save, inline error, Vault check");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
