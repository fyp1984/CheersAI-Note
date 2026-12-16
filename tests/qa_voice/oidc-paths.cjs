const {chromium} = require('playwright')
const {randomBytes, createHash} = require('node:crypto')
const fs = require('node:fs')
const dir = process.env.QA_DIR || require('node:os').tmpdir()+'/note-oidc'
const origin = 'https://sso.cheersai.cloud'
const random = () => randomBytes(32).toString('base64url')
const clean = raw => {
  const u = new URL(raw)
  return u.origin + u.pathname.replace(/[\w-]{24,}/g,'_')
}
async function check(browser, provider_hint) {
  const context = await browser.newContext({serviceWorkers:'block',locale:'zh-CN'})
  try {
    const page = await context.newPage()
    const trace = []
    page.on('request', r => {
      if (r.isNavigationRequest()) {
        const u = new URL(r.url())
        trace.push(['navigation',clean(r.url()),Array.from(u.searchParams.keys()).filter(k=>/^[a-z_]{1,24}$/i.test(k))])
      }
    })
    const params = new URLSearchParams({
      client_id:'bcf74f09e155e9a19af0',redirect_uri:'http://127.0.0.1:38471/callback',
      response_type:'code',prompt:'login',scope:'openid profile',state:random(),code_challenge_method:'S256',
      code_challenge:createHash('sha256').update(random()).digest('base64url'),provider_hint
    })
    await context.route('**/*', route => {
      const r = route.request(), u = new URL(r.url())
      if (r.method() !== 'GET' || u.protocol !== 'https:' ||
          /sms|send-code|send-verification|\/api\/login$/i.test(u.pathname)) {
        trace.push(['blocked',r.method(),clean(r.url())])
        return route.abort()
      }
      return route.continue()
    })
    page.on('response', async r => {
      if (new URL(r.url()).pathname === '/api/get-app-login') {
        const app = (await r.json().catch(()=>null))?.data
        for (const entry of app?.providers || []) {
          const provider = entry.provider || entry
          if (provider.name === provider_hint)
            trace.push(['provider',provider.name,provider.type,provider.subType,entry.canSignIn])
        }
      }
      if (['document','xhr','fetch'].includes(r.request().resourceType()))
        trace.push([r.status(),clean(r.url())])
    })
    await page.goto(origin+'/login/oauth/authorize?'+params,{waitUntil:'commit',timeout:20000})
    await page.waitForTimeout(8000)
    const landing = clean(page.url())
    const body = await page.locator('body').innerText()
    const labels = ['GitHub','微信','WeChat','手机号','验证码','Sign in','扫码','Error'].filter(x=>body.includes(x))
    await page.screenshot({path:dir+'/'+provider_hint+'.png',animations:'disabled',
      mask:[page.locator('input,canvas,iframe,[class*="qrcode" i],img[src*="qr" i],img[src^="data:"]')]})
    const result = {time:new Date().toISOString(),provider_hint,landing,labels,trace}
    fs.writeFileSync(dir+'/'+provider_hint+'.json',JSON.stringify(result,null,2))
    console.log(result)
  } finally { await context.close() }
}
async function main(){
  fs.mkdirSync(dir,{recursive:true})
  const browser = await chromium.launch({channel:'chrome'})
  try { for(const hint of ['GitHub','WeChat']) await check(browser,hint) }
  finally { await browser.close() }
}
main().catch(e=>{console.error(e.message.split('\n')[0].split('?')[0]);process.exitCode=1})
