// Run standalone with PLAYWRIGHT_MODULE and UAT_CHROME. No app, build or vault.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const desktop=path.resolve(__dirname,'../../packages/platform/desktop');
const local=require('node:module').createRequire(path.join(desktop,'package.json'));
const ts=local('typescript');
function hook(name){
  const source=fs.readFileSync(path.join(desktop,'src',name+'.ts'),'utf8');
  return ts.transpileModule(source,{compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS
  }}).outputText;
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.UAT_CHROME,
    args:['--autoplay-policy=no-user-gesture-required']});
  try{
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(String(e)));
    page.on('console',m=>console.log(m.text()));
    await page.setContent('<div id="root"></div>');
    for(const lib of ['react','react-dom']){
      await page.addScriptTag({path:path.join(path.dirname(local.resolve(lib)),'umd',lib+'.development.js')});
    }
    await page.evaluate(async codes=>{
      const check=(ok,msg)=>{if(!ok)throw Error(msg)};
      const wait=async predicate=>{
        for(let i=0;i<500;i++){
          if(predicate())return;
          await new Promise(resolve=>setTimeout(resolve,10));
        }
        throw Error('timeout '+predicate+' '+timeline.playback.error);
      };
      const empty={tracks:[],durationMs:0,cuts:[],blocks:[]};
      const info={...empty,durationMs:14400123,tracks:[{source:'mix',rate:16000},{source:'mic',rate:8000},{source:'system',rate:16000}]};
      const calls=[],nodes=[],pending=[];
      let delay=false,bad=false,timeline;
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(when){
        nodes.push({node:this,when,rate:this.playbackRate.value});
        return start.call(this,when);
      };
      async function invoke(cmd,args){
        calls.push({cmd,...args});
        if(cmd==='replay_load'){
          if(args.path==='locked')throw Error('请先解锁');
          return info;
        }
        check(cmd==='replay_audio','unexpected '+cmd);
        const {source,startMs,endMs}=args;
        check(Number.isInteger(startMs)&&endMs>startMs&&endMs-startMs<=5000,'unbounded IPC');
        if(bad)return [1];
        const pcm=new Int16Array((endMs-startMs)*(source==='mic'?8:16)).fill(8192);
        if(delay)await new Promise(resolve=>pending.push({resolve,pcm}));
        return source==='mic'?Array.from(new Uint8Array(pcm.buffer)):pcm.buffer;
      }
      const modules={react:React,'@tauri-apps/api/core':{invoke},'./Timeline':{empty}};
      for(const [name,code] of Object.entries(codes)){
        Function('exports','require',code)(modules[name]={},key=>modules[key]);
      }
      function Probe({file}){
        timeline=modules['./useTimeline'].useTimeline(file);
        return null;
      }
      const root=ReactDOM.createRoot(document.querySelector('#root'));
      const render=file=>ReactDOM.flushSync(()=>root.render(React.createElement(Probe,{file})));
      const player=()=>timeline.playback;
      render('a');
      await wait(()=>player().duration===14400.123);
      player().seek(7200.125);
      await wait(()=>player().position===7200.125);
      check(calls.length===1&&calls[0].cmd==='replay_load','index only');
      player().toggle();
      await wait(()=>nodes.length===2);
      check(calls.length===3&&calls[1].startMs===7200125&&calls[2].startMs===7205125,'prefetch');
      check(nodes[0].node.buffer.getChannelData(0)[0]===.25,'PCM16 conversion');
      console.log('PASS index, paused seek, bounded prefetch',JSON.stringify(calls));
      player().setRate(2);
      await wait(()=>nodes.length===4);
      check(nodes[2].rate===2&&Math.abs(nodes[3].when-nodes[2].when-2.5)<1e-6,'double speed clock');
      const prior=calls.length;
      for(let i=0;i<100;i++)player().seek(9000+i);
      player().seek(14400);
      await wait(()=>!player().playing&&player().position===14400.123);
      check(calls.length===prior+1&&calls.at(-1).endMs===14400123,'coalesced seek to tail');
      player().playFrom(3.125,13.25);
      await wait(()=>!player().playing&&player().position===13.25);
      check(calls.slice(-3).map(c=>c.startMs).join()==='3125,8125,13125','refill');
      check(calls.at(-1).endMs===13250,'region limit');
      console.log('PASS live rate change, coalesced seeks, EOF, three-window region');
      delay=true;
      player().playFrom(42,43);
      await wait(()=>pending.length===1);
      player().toggle();
      const before=nodes.length;
      const stale=pending.shift();
      stale.resolve();
      await wait(()=>!player().playing&&stale.pcm[0]===0);
      check(nodes.length===before,'cancel');
      delay=false;
      player().toggle();
      await wait(()=>nodes.length>before);
      check(calls.at(-1).startMs===42000&&calls.at(-1).endMs===43000,'resume bounds');
      await timeline.load(info,'mic');
      await wait(()=>timeline.source==='mic'&&!player().playing);
      check(calls.at(-1).source==='mix','no eager read on switch');
      player().toggle();
      await wait(()=>nodes.at(-1).node.buffer.sampleRate===8000);
      check(calls.at(-1).source==='mic'&&nodes.at(-1).node.buffer.getChannelData(0)[0]===.25,'array PCM');
      delay=true;
      timeline.locate(9,{speaker:'them'});
      await wait(()=>pending.length===1);
      check(calls.at(-1).source==='system'&&calls.at(-1).startMs===9000,'switch on locate');
      const old=timeline;
      render('b');
      await wait(()=>player().duration>0);
      player().toggle();
      await wait(()=>pending.length===2);
      check(calls.at(-1).path==='b','new path');
      render(null);
      await old.load(info,'mic',1);
      const count=nodes.length;
      for(const request of pending)request.resolve();
      await wait(()=>pending.every(r=>r.pcm[0]===0));
      check(nodes.length===count&&!player().duration&&!player().playing&&!timeline.data.tracks.length,'lock');
      check(nodes.every(n=>n.node.buffer.getChannelData(0).every(v=>v===0)),'buffer wipe');
      console.log('PASS cancellation, resume, track switch, byte array, path change, lock and stale IPC');
      render('locked');
      await wait(()=>timeline.error.includes('请先解锁'));
      check(!calls.some(c=>c.cmd==='set_storage_lock'),'implicit unlock');
      render('c');
      await wait(()=>player().duration>0);
      delay=false;bad=true;
      player().toggle();
      await wait(()=>player().error&&!player().playing);
      bad=false;
      player().playFrom(0,.1);
      await wait(()=>player().position===.1&&!player().playing&&!player().error);
      root.unmount();
      console.log('PASS locked index, malformed PCM, retry');
    },{'./useAudioPlayback':hook('useAudioPlayback'),'./useTimeline':hook('useTimeline')});
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
