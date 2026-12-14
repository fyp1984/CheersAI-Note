// Browser-side command contract. Intercept all requests in memory, no real Vault, files or clipboard.
const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const dist=path.resolve(process.env.TREE_DIST||'packages/platform/desktop/dist');
async function run(engine){
 const bins={chromium:'chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell',webkit:'webkit-2359/pw_run.sh'};
 const browser=await engine.launch({headless:true,executablePath:process.env['TREE_'+engine.name().toUpperCase()]||path.join(process.env.HOME,'Library/Caches/ms-playwright',bins[engine.name()])});
 try{
 const p=await browser.newPage({viewport:{width:960,height:680}});
 p.setDefaultTimeout(3000);
 const errors=[];p.on('pageerror',e=>errors.push(String(e)));
 await p.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.origin!=='https://fixture.invalid'||!/^\/(assets\/[\w.-]+)?$/.test(u.pathname))return r.abort();
  const file=path.join(dist,u.pathname==='/'?'index.html':u.pathname);
  return r.fulfill({path:file});
 });
 // Exercise the stateful in-memory preview in addition to the strict IPC assertions.
 await p.goto('https://fixture.invalid/');
 const rootRow=p.locator('.tree-row[data-rel="2026-12-09 周会.md"]');
 const menuAction=async(node,name)=>{await node.click({button:"right"});await p.locator('.context-menu').getByRole('button',{name,exact:true}).click()};
 await menuAction(rootRow,"创建副本");
 const copied=p.locator('.tree-row[data-rel="2026-12-09 周会-副本.md"]');
 await copied.waitFor();
 await copied.click();
 await p.locator('.tree-row.active').waitFor();
 await menuAction(copied,"重命名");
 await p.locator('.tree-rename').fill("Moved");
 await p.locator('.tree-rename').press("Enter");
 const moved=p.locator('.tree-row.active[data-rel="Moved.md"]');
 await moved.waitFor();
 assert.ok((await p.locator('.status-path').innerText()).endsWith('Moved.md'));
 await menuAction(moved,'删除');
 await p.locator('.prompt-actions button').last().click();
 await moved.waitFor({state:'detached'});
 await rootRow.waitFor();
 assert.equal(await p.locator('.status-path').count(),0);
 console.log(engine.name(),'PASS preview copy, active rename, delete and path-state refresh');
 await p.addInitScript(()=>{
   window.calls=[];
   const node=(name,rel=name,is_dir=false,children=[])=>({name,rel,is_dir,children,modified_ms:1700000000000,size:30});
   const handlers={
    note_tree:()=>[node('folder','folder',true,[node('child.md','folder/child.md')]),node('second.md')],
    note_props:({rel})=>({path:'/fixture/'+rel,rel,size:44,modified_ms:1700000000000,is_dir:rel==='folder'}),
    note_open:({path})=>'# '+path,
    note_open_obsidian:()=>window.registered?null:'/fixture',
    note_open_tab:({rel})=>rel,
    note_new:({title,dir})=>({rel:[dir,title+'.md'].filter(Boolean).join('/')}),
    note_rename:({newName})=>newName, note_duplicate:()=> 'copy.md',
    recording_security_status:()=>({locked:false,autoUnlock:true}),
    replay_load:()=>({tracks:[],blocks:[],durationMs:0,cuts:[]}),
   };
   window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(cmd,args={})=>{window.calls.push([cmd,args]);return handlers[cmd]?.(args)}};
 });
 await p.goto('https://fixture.invalid/');
 const L=s=>p.locator(s), folder=L('[data-rel="folder"]'), file=L('[data-rel="folder/child.md"]');
 const click=async(node,name)=>{await node.click({button:'right'});await L('.context-menu').getByRole('button',{name,exact:true}).click()};
 const calls=cmd=>p.evaluate(c=>window.calls.filter(([k])=>k===c).map(([,a])=>a),cmd);
 await folder.click();await click(file,'创建副本');
 assert.deepEqual(await calls('note_duplicate'),[{rel:'folder/child.md'}]);
 const rel='folder/child.md';
 for(const [label,cmd,args] of [
   ['复制相对路径','note_copy_path',{rel,absolute:false}],
   ['复制绝对路径','note_copy_path',{rel,absolute:true}],
   ['使用默认应用打开','note_open_default',{rel}],
   ['在访达中显示','note_reveal',{rel}],
   ['在 Obsidian 中打开','note_open_obsidian',{rel}],
 ]){await click(file,label);assert.deepEqual((await calls(cmd)).at(-1),args)}
 await L('[aria-label="Obsidian"][role=dialog]').waitFor();
 assert.ok((await L('.tree-properties').innerText()).includes('/fixture'));
 await p.evaluate(()=>window.registered=true);
 await L('.tree-properties button').last().click();
 await p.waitForFunction(()=>!document.querySelector('.tree-properties'));
 await click(file,'属性');assert.ok((await L('.tree-properties').innerText()).includes('/fixture/folder/child.md'));
 await L('.tree-properties button').click();
 await click(file,'在新标签页中打开');
 await L('.note-tabs').waitFor();assert.deepEqual((await calls('note_open_tab')).at(-1),{rel});
 await click(L('[data-rel="second.md"]'),'在新标签页中打开');
 await p.waitForFunction(()=>document.querySelectorAll('.note-tabs > div').length===2);
 await L('.note-tabs > div').first().locator('button').first().click();
 await p.waitForFunction(()=>document.querySelector('[data-rel="folder/child.md"]')?.classList.contains('active'));
 await click(file,'重命名');
 await L('.tree-rename').fill('renamed');await L('.tree-rename').press('Enter');
 assert.deepEqual(await calls('note_rename'),[{rel,newName:'renamed'}]);
 await click(file,'删除');await L('.prompt-actions button').first().click();
 assert.equal((await calls('note_delete')).length,0);
 await click(file,'删除');await L('.prompt-actions button').last().click();
 assert.deepEqual(await calls('note_delete'),[{rel}]);
 await click(folder,'新建文件夹');await L('.tree-rename').fill('docs');await L('.tree-rename').press('Enter');
 assert.deepEqual(await calls('note_mkdir'),[{dir:'folder/docs'}]);
 await click(folder,'新建笔记');await L('.tree-rename').fill('title');await L('.tree-rename').press('Enter');
 assert.deepEqual(await calls('note_new'),[{dir:'folder',title:'title'}]);
 await click(folder,'重命名');await L('.tree-rename').fill('cancel');await L('.tree-rename').press('Escape');
 assert.equal((await calls('note_rename')).length,1);
 for(const text of ['复制相对路径','复制绝对路径','在访达中显示'])await click(folder,text);
 assert.deepEqual((await calls('note_copy_path')).slice(-2),[{rel:'folder',absolute:false},{rel:'folder',absolute:true}]);
 assert.deepEqual((await calls('note_reveal')).at(-1),{rel:'folder'});
 await click(folder,'属性');assert.ok((await L('.tree-properties').innerText()).includes('文件夹'));
 await L('.tree-properties button').click();
 await click(folder,'删除');await L('.prompt-actions button').last().click();
 assert.deepEqual((await calls('note_delete')).at(-1),{rel:'folder'});
 for(const label of ['新建文件夹','新建笔记']){
   const bounds=await L('.filetree-body').boundingBox();
   await p.mouse.click(bounds.x+8,bounds.y+bounds.height-18,{button:'right'});
   await L('.context-menu').getByRole('button',{name:label,exact:true}).click();
   await L('.tree-rename').fill('root');await L('.tree-rename').press('Enter');
 }
 assert.deepEqual((await calls('note_mkdir')).at(-1),{dir:'root'});
 assert.deepEqual((await calls('note_new')).at(-1),{dir:null,title:'root'});
 await folder.click();await file.focus();await file.press('Shift+F10');await L('.context-menu button').first().press('ArrowDown');
 await p.keyboard.press('Escape');assert.equal(await L('.context-menu').count(),0);
 console.log(engine.name(),'PASS all file, folder, root menu actions + keyboard, tab switch and cancellation; IPC simulated');
 assert.deepEqual(errors,[]);
 } finally {await browser.close()}
}
(async()=>{for(const engine of [chromium,webkit])await run(engine)})().catch(e=>{console.error(e);process.exitCode=1});
