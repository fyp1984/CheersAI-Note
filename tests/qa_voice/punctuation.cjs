const assert=require('node:assert/strict'),fs=require('fs'),path=require('path')
process.chdir(path.resolve(__dirname,'../../packages/platform/desktop'))
const local=require('module').createRequire(process.cwd()+'/package.json')
const ts=local('typescript'),React=local('react'),render=local('react-dom/server').renderToStaticMarkup
let channel
const api={Channel:class{},invoke:async(cmd,a)=>{
 if(cmd==='component_list')return [{id:'asr_pack',installed:true}]
 if(cmd==='start_capture')channel=a.events
 if(cmd==='stop_capture'){channel.onmessage({kind:'stopped'});return true}
}}
const cache={}
function load(name){
 if(cache[name])return cache[name]
 if(name==='@tauri-apps/api/core')return api
 if(name.endsWith('.css'))return {}
 if(!name.startsWith('.'))return local(name)
 if(name.endsWith('.json'))return local('./src/'+name)
 const f='./src/'+name+(fs.existsSync('src/'+name+'.ts')?'.ts':'.tsx')
 const code=ts.transpileModule(fs.readFileSync(f,'utf8'),{fileName:f,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText
 const exports=cache[name]={}
 Function('exports','require',code)(exports,load)
 return exports
}
const {punctuate:p}=load('./transcriptPunctuation'),{useRecording}=load('./useRecording'),{TranscriptPreview}=load('./TranscriptPreview')
const view=(body,lines=[])=>render(React.createElement(TranscriptPreview,{body,lines,seek:()=>{},position:200,en:false}))
const plain=s=>s.replace(/<[^>]*>/g,'').replace('逐字原文','')
const raw='今天我们讨论项目进度然后我们确认明天的会议安排但是时间还没有确定所以需要大家一起商量'
const fallback='今天上午公司召开项目进度会议各部门负责人汇报了近期工作安排以及下个月的业务发展方向和重点任务分工'
for(const s of [raw,fallback,raw.repeat(100),fallback.repeat(100),'今天我们讨论一下这个项目的进展然后我们再来看看接下来的安排最后我们确认一下时间']){
 let t=p(s);console.log(t.slice(0,75));assert.notEqual(s,t);assert.equal(t.replace(/[，。？]/g,''),s);assert.equal(p(t),t)
}
for(const s of ['待问：'+raw,'项目 v2.4.8，15:30，https://host/path?q=1。','我们已经做完了第一点的测试','今天开会，明天开会。','我想知道为什么大家都认为这个方案是最好的选择'])assert.equal(p(s),s)
assert.equal(plain(view('我们讨论什么\r\n然后再来确认好吗')),'我们讨论什么，然后再来确认好吗？')
assert.equal(plain(view('今天的任务是把\n会议记录整理好\n。')),'今天的任务是把会议记录整理好。')
assert.equal(plain(view('我们讨论这么\n多问题')),'我们讨论这么多问题。')
assert.equal(plain(view('今天开会吗\n？')),'今天开会吗？')
const updates=[]
let rec
function Harness(){rec=useRecording(t=>updates.push(t));return null}
render(React.createElement(Harness))
const emit=(kind,value)=>channel.onmessage({kind,value})
const block=(text,clip_id,start=0,speaker='me')=>emit('block',{speaker,anchor:{start_ms:start,end_ms:start+1000},text,clip_id,finalized:!!clip_id})
;(async()=>{
 await rec.start('已有正文\r\n','mix')
 block(raw,null);block(raw,null);assert.equal(updates.length,1);assert.equal(updates[0],'已有正文\r\n'+p(raw)+'\r\n')
 assert.equal(rec.confirmed.current,'已有正文\r\n')
 block(raw,'a',2000);block('新假设',null);block(raw,'a',2000);assert.ok(updates.at(-1).includes('新假设'))
 rec.insertQuestion('检查结果吗');block('前一句','b',0,'them');block(raw,'c',4000)
 emit('aligned',{id:'a',words:[{text:raw.slice(0,13),start_ms:2000,end_ms:2400},{text:raw.slice(13),start_ms:2400,end_ms:2900}]})
 const blocks=await rec.stop()
 assert.deepEqual(blocks.map(b=>b.clip_id),['b','a','c'])
 assert.equal(blocks[1].text,raw)
 assert.equal(rec.confirmed.current,['已有正文','前一句',raw,'待问：检查结果吗',p(raw),''].join('\r\n'))
 const html=view(rec.confirmed.current,blocks)
 assert.equal((html.match(/class="voice-link"/g)||[]).length,4)
 assert.ok(!plain(html).match(/[\r\n]/))
 console.log('PASS partial, final, duplicate, ordering, late alignment, manual question, SSR preview, word links')
 function bench(name,n,fn){
  for(let i=0;i<5;i++)fn()
  const times=Array.from({length:n},()=>{const t=performance.now();fn();return performance.now()-t}).sort((a,b)=>a-b)
  console.log(name,n,'median',times[n>>1].toFixed(3),'p95',times[Math.floor(n*.95)].toFixed(3),'ms')
 }
 bench('partial '+raw.length,1000,()=>p(raw))
 bench('fallback '+fallback.length*200,40,()=>p(fallback.repeat(200)))
 const body=(p(raw)+'\n').repeat(500)
 bench('SSR '+body.length,30,()=>view(body))
})().catch(e=>{console.error(e);process.exit(1)})
