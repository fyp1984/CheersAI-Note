const {chromium,webkit}=require('playwright'),assert=require('node:assert/strict');
(async()=>{for(const [engine,executablePath] of [[chromium,process.env.UAT_CHROMIUM],[webkit,process.env.UAT_WEBKIT]]){
 const b=await engine.launch({executablePath});
 const p=await b.newPage({viewport:{width:1180,height:790}});
 p.setDefaultTimeout(5000);
 const out=process.env.QA_DIR||'/tmp/note18';
 const shot=n=>p.screenshot({path:out+'/'+engine.name()+'-'+n+'.png'});
 const log=[];p.on('pageerror',e=>log.push(String(e)));
 const tab=i=>p.locator('.settings-nav button').nth(i).click();
 const click=name=>p.getByRole('button',{name,exact:true}).first().click();
 try{
 await p.goto(process.env.QA_URL||'http://localhost:5218',{waitUntil:'networkidle'});
 await p.waitForTimeout(1500);
 const logo=p.locator('.brand-mini img');
 assert(await logo.isVisible());assert.equal(await logo.evaluate(x=>x.naturalWidth),128);
 await shot('logo');
 await p.locator('[aria-label="设置"]').first().click();
 await tab(0);assert.equal(await p.locator('.settings .about-logo').evaluate(x=>x.naturalWidth),128);
 await tab(3);await click('在 Obsidian 中打开');await p.getByText(/已向系统发出/).waitFor();
 await tab(6);await p.locator('.settings summary').first().click();await shot('downloads');
 await tab(4);
 await p.locator('.vault-settings summary').click();
 await p.locator('.vault-settings input').first().fill('192.168.1.10');
 await p.locator('.remote-risk').waitFor();await shot('risk');
 await p.locator('.vault-settings input').first().fill('127.0.0.1');
 await click('启动本机 Vault');
 await p.getByLabel('新增本地词条').fill('海蓝演示项目');await click('添加');
 await p.getByText('待推送',{exact:false}).first().waitFor();
 await p.locator('.note-dict button').filter({hasText:'推送全部'}).click();
 await p.locator('.note-dict').getByText(/新增 1 条/).waitFor();
 await p.getByLabel('检索词库').fill('海蓝');await click('检索 Vault');
 await p.locator('.note-dict').getByText(/note-global/).waitFor();await shot('dictionary');
 await tab(8);await p.locator('.ai-form select').first().selectOption('online');
 await p.locator('.ai-form input[type=url]').fill('https://test.invalid/v1');
 await p.locator('.ai-form input[list]').fill('chat-test');
 await p.getByText(/模型配置已保存/).first().waitFor();
 await p.locator('[aria-controls=model-guide]').click();await shot('model');
 await p.locator('.ai-form select').first().selectOption('rules');await p.waitForTimeout(300);
 await tab(7);await p.locator('.agent-skills').getByRole('button',{name:'编辑',exact:true}).first().click();
 await p.locator('.as-editor textarea').fill('自动应用测试用提示词，遵循原文。');
 await p.getByText('已自动保存并启用').waitFor();await click('返回列表');await p.locator('.as-row').first().waitFor();
 assert.deepEqual(log,[]);console.log(engine.name(),'PASS logo, about, Obsidian result, downloads, risk, local terms, push, search, models, skill autosave');
 }catch(e){await shot('failed');console.log(log,e.message.slice(0,380));process.exitCode=1}finally{await b.close()}
}})()
