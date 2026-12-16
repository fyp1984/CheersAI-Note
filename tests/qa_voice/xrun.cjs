// Run with node tests/qa_voice/xrun.cjs. Vite builds the current application
// to memory, Playwright intercepts every request. No audio device, no user vault.
const {chromium} = require('playwright');
const {createRequire} = require('node:module');
const {resolve} = require('node:path');
const assert = require('node:assert/strict');
const root = resolve(__dirname, '../../packages/platform/desktop');
const local = createRequire(resolve(root, 'package.json'));

(async()=>{
  const {build} = await import(local.resolve('vite').replace('index.cjs','dist/node/index.js'));
  const result = await build({root,logLevel:'silent',build:{write:false}});
  const files = new Map(result.output.map(f=>['/'+f.fileName, f.code ?? f.source]));
  const b=await chromium.launch({executablePath:process.env.UAT_CHROME ||
    process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
  try {
    const page=await b.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(String(e)));
    page.setDefaultTimeout(6000);
    await page.route('**/*',route=>{
      const {pathname,origin}=new URL(route.request().url());
      if(origin!=='https://voice.test'||!files.has(pathname))return route.abort();
      const type={js:'text/javascript',css:'text/css',html:'text/html',png:'image/png'}[pathname.split('.').at(-1)];
      return route.fulfill({contentType:type,body:Buffer.from(files.get(pathname))});
    });
    await page.addInitScript(()=>{
      let events,session=0;
      window.counts={saves:0,notes:0,stops:0};
      const emit=(kind,value)=>events.onmessage({kind,value});
      const commands={
        note_tree:()=>[{name:'qa.md',rel:'qa.md',is_dir:false,children:[]}],
        note_open:()=>'# QA\n## 原文转写\n\n',
        note_props:()=>({path:'/fixture/qa.md'}),
        recording_security_status:()=>({locked:false,autoUnlock:true}),
        component_list:()=>[{id:'asr_pack',installed:true}],
        start_capture:({events:channel})=>{
          events=channel;
          session++;
          if(session===1){
            emit('error','Audio device disconnected');
            emit('stopped');
          }else{
            emit('quality','XRUN fixture');
            emit('quality','XRUN fixture');
            emit('block',{text:'原音继续',speaker:'me',clip_id:'qa',anchor:{start_ms:0,end_ms:500},finalized:true});
          }
        },
        stop_capture:()=>{
          window.counts.stops++;
          if(session===1)return false;
          emit('stopped');
          return true;
        },
        replay_save:({blocks})=>{
          window.counts.saves++;
          return {tracks:[{source:'mic',rate:16000}],durationMs:1000,blocks,cuts:[]};
        },
        note_save:()=>{window.counts.notes++;},
        replay_audio:()=>new Int16Array(16000).fill(32).buffer,
      };
      window.__TAURI_INTERNALS__={
        transformCallback:()=>1,
        invoke:async(cmd,args)=>commands[cmd]?.(args),
      };
    });
    const rec=page.locator('.playbar-rec');
    const stop=page.locator('.playbar-rec + button');
    const start=async()=>{await rec.click();await page.locator('[data-confirm-recording]').click();};
    await page.goto('https://voice.test/index.html');
    await page.locator('.tree-row').first().click();
    await start(); await stop.click();
    await page.waitForFunction(()=>!document.querySelector('.playbar-rec')?.disabled);
    assert.deepEqual(await page.evaluate(()=>window.counts),{saves:0,notes:0,stops:1});
    await start();
    await page.locator('.playbar-rec.active').waitFor();
    await page.locator('.rc-alert>button').click();
    await page.locator('.rc-alert article p').getByText('XRUN fixture',{exact:true}).waitFor();
    assert.equal(await page.locator('.rc-alert article p').getByText('XRUN fixture',{exact:true}).count(),1);
    await stop.click();
    await page.locator('.voice-link').first().waitFor();
    assert.deepEqual(await page.evaluate(()=>window.counts),{saves:1,notes:1,stops:2});
    assert.deepEqual(errors,[]);
    console.log('PASS empty stop releases controls without writes, retry records, duplicate quality warnings coalesce, audio saves once');
  } finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
