const {webkit}=require('playwright'),assert=require('node:assert/strict'),fs=require('fs');
const dir=process.env.QA_DIR;
(async()=>{
const b=await webkit.launch({executablePath:process.env.UAT_WEBKIT});
try{
const p=await b.newPage({viewport:{width:1024,height:700}});p.setDefaultTimeout(8000);
await p.goto(process.env.QA_URL,{waitUntil:'networkidle'});
const L=s=>p.locator(s);await L('.version-link').click();await L('.settings-nav button').nth(7).click();
for(const [i,task] of ['智能提问','清单体笔记','笔记生成','全文摘要'].entries()){
 await L('.as-tabs button').nth(i).click();
 const name=fs.readdirSync(dir+'/skill-examples').find(x=>x.startsWith(task+'-'));
 const title=name.slice(task.length+1,-3);
 await L('.agent-skills input[type=file]').first().setInputFiles(dir+'/skill-examples/'+name);
 assert.equal(await L('.as-editor input').inputValue(),title);
 assert(!(await L('.as-editor textarea').inputValue()).includes('---'));
 await L('.as-editor .as-primary').click();
 await L('.as-row[data-active=true] strong').filter({hasText:title}).waitFor();
 console.log(task,title,'imported and active');
}
await L('.settings-head button').click();await L('.version-link').click();await L('.settings-nav button').nth(7).click();
for(let i=0;i<4;i++){
 await L('.as-tabs button').nth(i).click();await L('.as-row[data-active=true] small').filter({hasText:'自定义'}).waitFor();
}
console.log('PASS 4 independent custom skills retained after reopening (preview IPC)');
}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
