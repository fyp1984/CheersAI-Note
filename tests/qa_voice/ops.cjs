// Ephemeral listener and SQLite store. Never modify the active console.
const {chromium}=require('playwright');
const {spawn,execFileSync}=require('child_process'), fs=require('fs'), path=require('path'),os=require('os');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'note-ops-test-'));
const env={...process.env,NOTE_OPS_HOME:home};
const child=spawn('python3',['-u','-c',`import sys
sys.path.insert(0,"ops")
import server as s
s.init()
srv=s.ThreadingHTTPServer((s.HOST,0),s.Handler)
print(srv.server_port)
srv.serve_forever()`],{env});
(async()=>{
 let b;
 try{
 const port=await new Promise((resolve,reject)=>{child.stdout.once('data',x=>resolve(+x));child.once("exit",()=>reject(Error("console startup failed")))});
 const base='http://127.0.0.1:'+port;
 b=await chromium.launch({channel:"chrome"});
 const p=await b.newPage();
 p.setDefaultTimeout(5000);
 await p.goto(base);
 await p.fill('#code',execFileSync('python3',['ops/server.py','login'],{env,encoding:'utf8'}).trim());
 await p.click('#login button');
 await p.check('#enabled');await p.fill('#guestSeconds','360');
 await p.click('#addTier');await p.fill('#tiers .tier-row:last-child input:first-child','student');
 await p.fill('#tiers .tier-row:last-child input[type=number]','900');
 await p.click('#policy [type=submit]');await p.waitForSelector('#audit article');
 await p.fill('#identity','test-sub');await p.selectOption('#tier','student');await p.click('#user > button');
 await p.waitForSelector('#users article');
 const hash=require('crypto').createHash('sha256').update('test-sub').digest('hex');
 const policy=await (await fetch(base+'/api/policy?user='+hash)).json();
 if(policy.tier!=='student'||policy.memberSeconds!==0||policy.guestSeconds!==360||!policy.enabled||policy.users||policy.tiers.student!==900)throw Error('invalid response');
 console.log('PASS isolated browser guest 360s, member unlimited, student 900s, hash lookup, audit');
 if(process.env.QA_DIR)await p.screenshot({path:path.join(process.env.QA_DIR,'ops.png'),fullPage:true});
 await p.click('#logout');await p.waitForSelector('#login');
 console.log('PASS logout');
 }finally{child.kill();if(b)await b.close();fs.rmSync(home,{recursive:true,force:true})}
})().catch(e=>{console.error(e.message.split('Call log')[0]);process.exitCode=1});
