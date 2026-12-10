const {chromium, webkit} = require('playwright');
const fs = require('fs');
const path = require('path').resolve(__dirname, '../tests/fixtures/alignment-zh');
const http = require('node:http');
const dirs = require('node:path');
const dist = dirs.resolve(__dirname, '../packages/platform/desktop/dist');
(async()=>{
 const engine=process.env.CHEERSAI_TEST_WEBKIT ? webkit : chromium;
 const browser=await engine.launch({headless:true, executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH});
 const server=http.createServer((req,res)=>{
   const name=req.url==='/'?'index.html':req.url.slice(1);
   if(!/^(index\.html|assets\/[a-zA-Z0-9_.-]+)$/.test(name)){res.writeHead(404).end();return;}
   const ext=dirs.extname(name);
   res.setHeader('Content-Type', {'.js':'text/javascript','.css':'text/css','.html':'text/html'}[ext]||'application/octet-stream');
   fs.createReadStream(dirs.join(dist,name)).on('error',()=>res.writeHead(404).end()).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
 const p=await browser.newPage();
 await p.addInitScript(({g,pcm})=>{
 const bytes=Uint8Array.from(atob(pcm),c=>c.charCodeAt(0));
 window.__TAURI_INTERNALS__={
 transformCallback(){return 1;},
 invoke: async(cmd,args)=>{
 if(cmd==='privacy_status') return {ready:false,unlocked:false,port:null};
 if(cmd==='replay_pcm'){if(args.id!=='fixture')throw Error('wrong audio');return bytes.buffer.slice(0);}
 if(cmd==='start_capture'){
   const clip={anchor:{start_ms:1000,end_ms:1000+bytes.length/32},clip_id:'fixture',text:g.text,speaker:'them',finalized:true};
   args.events.onmessage({kind:'block',value:clip});
   args.events.onmessage({kind:'aligned',value:{id:'fixture',words:g.words.map(w=>({...w,start_ms:w.start_ms+1000,end_ms:w.end_ms+1000,confidence:.8}))}});
   return 0;
 }
 throw Error('UAT fixture');
 }};
 let clicked;
 addEventListener('click',()=>{clicked=performance.now();},true);
 const original=AudioBufferSourceNode.prototype.start;
 window.observations=[];
 AudioBufferSourceNode.prototype.start=function(when,offset){
 original.call(this,when,offset);
 window.observations.push({ms:performance.now()-clicked,offset});
 };
 },{g:JSON.parse(fs.readFileSync(path+'.json')),pcm:fs.readFileSync(path+'.wav').subarray(44).toString('base64')});
 await p.goto('http://127.0.0.1:'+server.address().port);
 await p.getByText('已取得参与者录音同意').click();
 await p.getByRole('button',{name:'开始本机转写'}).click();
 for(let i=0;i<10;i++){
 await p.getByRole('button',{name:'培训',exact:true}).click();
 await p.waitForFunction(n=>window.observations.length===n,i+1);
 }
 const results=await p.evaluate(()=>window.observations);console.log(JSON.stringify(results));
 if(results.some(x=>x.offset!==1.401 || x.ms>=300)) throw Error('seek budget or offset');
 }finally{server.close();await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
