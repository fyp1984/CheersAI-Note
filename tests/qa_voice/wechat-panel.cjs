const {chromium}=require('playwright'),assert=require('node:assert/strict'),crypto=require('node:crypto');
(async()=>{
const b=await chromium.launch({channel:'chrome'});try{
 const p=await b.newPage({viewport:{width:1024,height:740}});
 const base='https://sso.cheersai.cloud',state=crypto.randomBytes(24).toString('hex');
 let polled=0,scanned=false,login=false;
 await p.route('**/*',async route=>{
 const req=route.request(),u=new URL(req.url());
 if(u.origin!==base)return route.abort();
 if(u.pathname==='/api/get-qrcode')return route.fulfill({json:{status:'ok',data:'https://example.invalid/synthetic-qr',data2:'synthetic'}});
 if(u.pathname==='/api/get-webhook-event'){polled++;return route.fulfill({json:{status:'ok',data:scanned?'SCAN':'pending',data2:scanned?'synthetic':''}})}
 if(u.pathname==='/api/login'){login=JSON.parse(req.postData()).code==='wechat_oa:synthetic'&&u.searchParams.get('state')===state&&u.searchParams.get('code_challenge_method')==='S256';return route.fulfill({json:{status:'error',msg:'QA complete'}})}
 if(req.method()!=='GET')return route.abort();
 return route.continue();
 });
 const q=new URLSearchParams({client_id:'bcf74f09e155e9a19af0',redirect_uri:'http://127.0.0.1:38471/callback',response_type:'code',prompt:'login',provider_hint:'WeChat',scope:'openid profile',state,code_challenge_method:'S256',code_challenge:crypto.randomBytes(32).toString('base64url')});
 await p.goto(base+'/login/oauth/authorize?'+q,{waitUntil:'commit'});
 await p.locator('canvas').first().waitFor({timeout:15000});
 await p.waitForTimeout(1800);assert(polled>0&&!login);
 await p.evaluate(()=>{const label=document.createElement('div');label.textContent='测试专用 · 模拟二维码 · 不能用于登录';label.style='position:fixed;top:0;left:0;right:0;background:#ffd5ac;text-align:center;padding:8px;z-index:999999';document.body.appendChild(label)});
 await p.screenshot({path:process.env.QA_DIR+'/after/WeChat-simulated.png'});
 scanned=true;await p.waitForTimeout(4000);assert(login);console.log('PASS deployed page with mocked QR, polling, simulated scan, state and PKCE at intercepted login. No real login submitted.');
}finally{await b.close()}
})().catch(e=>{console.error(e.message.split('\n')[0]);process.exitCode=1})
