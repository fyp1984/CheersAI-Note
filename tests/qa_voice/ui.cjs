// Run production hooks with deterministic React slots and IPC. No device access.
const fs=require('fs'), ts=require('../../packages/platform/desktop/node_modules/typescript');
const read=f=>fs.readFileSync('packages/platform/desktop/src/'+f,'utf8');
let events, failures=0;
function check(label,actual,want){
  const pass=JSON.stringify(actual)===JSON.stringify(want);
  if(!pass) failures++;
  console.log(pass?'PASS':'FAIL',label,JSON.stringify(actual),'expected',JSON.stringify(want));
}
function hook(name,...args){
  let index,slots=[];
  const api={
    useRef(v){return slots[index++]??={current:v}},
    useState(v){let i=index++;return [slots[i]??=v,x=>slots[i]=x]},
    useEffect(){},useCallback:f=>f,useReplay:()=>({}),Channel:class{},
    async invoke(cmd,params){
      if(cmd==='component_list')return [{id:'asr_pack',installed:true}];
      if(cmd==='start_capture') events=params.events;
    }
  };
  const exp={};
  new Function('exports','require','setInterval',ts.transpile(read(name+'.ts'),{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}))(exp,()=>api,()=>0);
  return ()=>{index=0;return exp[name](...args)};
}
const editor=read('Editor.tsx');
const matcher=editor.match(/const hit = lines\.find\(.*?;/)[0];
const seek=new Function('lines','t',matcher+'return hit?.start / 1000');
const a={text:'今天上午我们讨论项目进度甲',start:100},b={text:'今天上午我们讨论项目进度乙',start:3600};
check('unique',seek([b],b.text),3.6);
check('shared prefix',seek([a,b],b.text),3.6);
check('same paragraph second sentence',seek([a,b],a.text+'\n'+b.text),3.6);
(async()=>{
  let text;
  const render=hook('useRecording',s=>text=s);
  const emit=l=>events.onmessage({kind:'block',value:{text:l.text,anchor:{start_ms:l.start},finalized:true}});
  await render().start(true,false);emit(a);
  await render().pause();await render().resume();emit(b);
  check('resume text',text,a.text+'\n'+b.text);
  check('resume anchors',render().lines.map(l=>l.start),[100,3600]);
  await render().stop();render().seed(text);
  await render().start(true,false);emit({text:'第三句',start:250});
  check('append text',text,a.text+'\n'+b.text+'\n第三句');
  check('append anchor count',render().lines.length,3);
  let played,pcm;
  global.AudioContext=class {
    currentTime=0;resume(){}
    createBuffer(_,n,r){pcm=new Float32Array(n);return {duration:n/r,getChannelData:()=>pcm}}
    createBufferSource(){return {playbackRate:{},connect(){},disconnect(){},stop(){},start(_,s){played=s}}}
  };
  global.requestAnimationFrame=()=>0; global.cancelAnimationFrame=()=>{};
  const play=hook('useAudioPlayback'),raw=fs.readFileSync(__dirname+'/master.pcm');
  play().load(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.length),48000);
  check('PCM conversion',pcm.every((v,i)=>v===raw.readInt16LE(2*i)/32768),true);
  check('duration',play().duration,6.118375);
  play().seek(3.6);play().toggle();check('play after seek',played,3.6);
  play().seek(1.2);check('playing seek',played,1.2);
  process.exitCode=failures?1:0;
})();
