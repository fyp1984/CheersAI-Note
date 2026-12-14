const {chromium,webkit}=require('playwright'),assert=require('node:assert/strict');
const dir=process.env.QA_DIR;
(async()=>{for(const engine of [webkit,chromium]){
 const b=await engine.launch({executablePath:engine===webkit?process.env.UAT_WEBKIT:process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
 const p=await b.newPage({viewport:{width:1230,height:810}}),L=s=>p.locator(s);
 const snap=async tag=>{await p.waitForTimeout(200);await p.screenshot({path:dir+'/'+engine.name()+'-'+tag+'.png'})};
 try{
 p.setDefaultTimeout(6500);
 const failures=[];p.on('pageerror',e=>failures.push(String(e)));
 await p.goto(process.env.QA_URL,{waitUntil:'networkidle'});
 await p.evaluate(()=>{
 const a=window.__TAURI_INTERNALS__,old=a.invoke;
 window.calls=[];
 a.invoke=async(c,args)=>{
 if(c==='note_open')return '# 压测周会\n\n## 原文转写\n今天讨论项目进度\n大家准备好了吗\n周五交付压测报告\n项目预算将交给财务复核\n## AI推荐提问\n1. 「周五交付压测报告」压测报告的验收标准是什么？\n2. 「项目预算将交给财务复核」预算超限后由谁审批？\n';
 if(c.startsWith('ai_generate_')){window.calls.push([c,args]);
 const [section,content]={questions:['AI推荐提问','1. 「周五交付压测报告」压测报告如何验收？ [R1]'],checklist:['清单体格式化','• 行动项 · 周五交付压测报告'],summary:['全文内容摘要','周五交付压测报告。'],notes:['智能笔记','### 01. 交付安排\n\n- 周五交付压测报告']}[c.slice(12)];
 return {section,content,engine:'online',count:1}}
 return old(c,args)
 }
 });
 await L('.version-link').click();const tabs=L('.settings-nav button');await tabs.nth(7).click();
 await L('.as-row').first().waitFor();assert.equal(await L('.as-tabs button').count(),4);assert.equal(await L('.as-row').count(),4);
 assert.equal(await L('.skills-layout').count(),0);await snap('skills');
 await L('.as-tabs button').nth(2).click();await L('.as-row button').first().click();await L('.as-editor textarea').fill('根据原话组织议题');
 await L('.as-editor .as-primary').click();await p.getByText('内置 · 已修改').waitFor();await p.getByText('还原',{exact:true}).click();await p.getByText('确认',{exact:true}).click();
 await p.getByText('内置 · 已修改').waitFor({state:'hidden'});
 await L('.agent-skills input[type=file]').first().setInputFiles({name:'交付复核.md',mimeType:'text/markdown',buffer:Buffer.from('先列出交付物')});
 await L('.as-editor .as-primary').click();await p.getByText('交付复核',{exact:true}).waitFor();await snap('notes-skill');
 await tabs.nth(3).click();await p.getByText('笔记存储目录',{exact:true}).waitFor();await snap('storage');await L('.settings-head button').click();
 await L('.privacy-badge').click();await L('.policy-preview h2').first().waitFor();assert(!/^#/m.test(await L('.policy-preview').innerText()));await snap('privacy');await L('.modal-head button').last().click();
 await L('.tree-row').last().click();await p.getByText('副驾',{exact:true}).click();await L('.question-card').first().waitFor();await snap('questions');
 await L('[aria-label="插入原文待问"]').first().click();await L('.pending-question').waitFor();
 assert.equal(await L('.transcript-paragraph').count(),2);
 await L('[aria-label="删除推荐问题"]').last().click();assert.equal(await L('.question-card').count(),1);
 await snap('transcript');
 await L('.source-toggle').click();await L('.source-picker textarea').fill('压测报告要求错误率低于千分之一\n不允许发送的资料');
 for (const [i,kind] of ['生成笔记','提炼要点','摘要','提问'].entries()){
 await L('.desk-tool[aria-label="'+kind+'"]').click();
 await L('.source-hit').first().waitFor();
 if(!i)await L('.source-hit input').last().uncheck();
 await L('.source-picker button.primary').click();
 await p.waitForFunction(n=>window.calls.length===n,i+1);
 await p.waitForTimeout(200)
 }
 const log=await p.evaluate(()=>window.calls);
 for(const [cmd,args] of log){assert.deepEqual(args.references,['压测报告要求错误率低于千分之一']);assert(!args.content.includes('### 01.'));console.log(engine.name(),cmd,args.references)}
 await L('[data-note-generated] h3').waitFor();await L('[data-note-summary]').waitFor();await snap('output');
 assert.deepEqual(failures,[]);console.log(engine.name(),'PASS skills, restore, import, storage label, policy, +/×, continuous transcript, 4 agents selected context, generated notes and summary');
 }catch(e){await snap('error');throw e}finally{await b.close()}
}})().catch(e=>{console.error(e);process.exitCode=1})
