// Run with node tests/qa_voice/desktop-matrix.cjs against an existing QA server.
const { chromium, webkit } = require(process.env.PLAYWRIGHT_MODULE || '/tmp/node_modules/playwright-core');
const { existsSync } = require('node:fs');
const assert = require('node:assert/strict');
const url = process.env.QA_URL || 'http://localhost:5199/';
const chrome = process.env.HOME + '/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const cases = [];
for (const width of [1024,1280,1440])
  for (const locale of ['zh-CN','en'])
    for (const theme of ['light','dark']) cases.push({width,locale,theme});

async function run(browser, {width,locale,theme}) {
  const id = [width,locale,theme].join('/');
  const en = locale === 'en';
  const page = await browser.newPage({viewport:{width,height:800},locale,colorScheme:theme==='dark'?'light':'dark'});
  const L = s => page.locator(s);
  page.setDefaultTimeout(2000);
  const failures = [];
  let stage = 'mount', checks = 0;
  page.on('response', r => {
    if (r.status()>=400) failures.push([stage+' HTTP '+r.status(),r.url()]);
  });
  page.on('console', m => { if(m.type()==='error') failures.push([stage+' console',m.text()]); });
  page.on('pageerror', e => failures.push([stage+' pageerror',e.message]));
  async function test(name, fn) {
    stage = name;
    checks++;
    try { await fn(); }
    catch(e) { failures.push([name,e.message.split('\n').slice(0,3).join(' ')]); }
  }
  async function inspect(selector) {
    const root = L(selector);
    await root.first().waitFor();
    const issues = await root.evaluateAll((roots,en)=>{
      const out = new Set();
      const han = /\p{Script=Han}/u;
      for(const box of roots) {
        const b = box.getBoundingClientRect();
        if(!b.width || b.left < -1 || b.right > innerWidth+1 || b.top < -1 || b.bottom > innerHeight+1)
          out.add('bounds '+box.className+' '+[b.x,b.y,b.width,b.height].map(Math.round));
        for(const el of [box,...box.querySelectorAll('*')]) {
          if(!el.getClientRects().length && el.tagName!=='OPTION') continue;
          for(const a of ['title','aria-label','placeholder','alt','aria-description','aria-valuetext']) {
            const v = el.getAttribute(a);
            const path = el.closest('[data-rel]')?.dataset.rel;
            if(path && ['title','aria-label'].includes(a) && (v===path || v===path.split('/').pop())) continue;
            if(v!==null && ((!v.trim() && a!=='alt') || (en && han.test(v)))) out.add(a+'='+v.slice(0,65));
          }
          if(el.matches('button,input:not([type=hidden]),select,textarea,[role=button]')) {
            const named = el.getAttribute('aria-label')?.trim() || el.title ||
              el.getAttribute('aria-labelledby')?.split(/\s+/).some(k=>document.getElementById(k)?.textContent.trim()) ||
              el.labels?.length || (el.matches('button,[role=button]') && /[\p{L}\p{N}]/u.test(el.innerText));
            if(!named) out.add('unnamed '+el.tagName+'.'+el.className+' '+el.innerText.slice(0,12));
          }
          // Exclude user-authored text and paths, never control attributes.
          if(en && !el.closest('.tree-name,.status-path,.cm-content,.preview-host')) {
            for(const n of el.childNodes) if(n.nodeType===3 && han.test(n.textContent))
              out.add(n.textContent.trim().slice(0,55));
          }
        }
      }
      return [...out];
    },en);
    assert(!issues.length,issues.join(' | '));
  }
  const tabs = L('.settings-nav button');
  const close = '.settings-head button.icon-btn';
  const menu = L('.menu-label');
  const names = en ? ['File','Edit','View','Insert','Format','Tools','Help'] : [...'文件 编辑 视图 插入 格式 工具 帮助'.split(' ')];
  const settings = en ? ['About','Appearance','Editor','Files & links','Security','Hotkeys','Core plugins','Skills','AI & model'] :
    ['关于','外观','编辑器','文件与链接','安全管理','快捷键','核心插件','技能','AI 与模型'];
  const palette = () => page.click('.titlebar-actions > button');
  async function popup(name,open,box,dismiss) {
    await test(name+' open', async()=>{ await open(); await L(box).waitFor(); });
    await test(name+' content', async()=>{
      assert((await L(box).innerText()).trim());
      await inspect(box);
    });
    await test(name+' close',async()=>{
      await dismiss();
      await L(box).waitFor({state:'hidden'});
    });
  }
  try {
    await page.goto(url,{waitUntil:'networkidle',timeout:20000});
    await L('.app-shell').waitFor({timeout:8000});
    await test('settings open',async()=>{
      await L('.filetree-bottom button').last().click();
      await tabs.first().waitFor();
      assert.equal(await tabs.count(),9);
    });
    await test('locale',async()=>{
      await tabs.first().click();
      const select=L('.settings select:has(option[value="en"])');
      await select.selectOption(en?'zh-CN':'en');
      await select.selectOption(locale);
      assert.equal(await tabs.first().innerText(),settings[0]);
    });
    await test('lang',async()=>assert.equal(await L('html').getAttribute('lang'),locale));
    await test('theme',async()=>{
      await tabs.nth(1).click();
      const select=L('.settings select:has(option[value="dark"])');
      await select.selectOption(theme==='dark'?'light':'dark');
      await select.selectOption(theme);
      await L('html[data-theme="'+theme+'"]').waitFor();
    });
    await test('settings frame',()=>inspect('.settings-nav,.settings-head'));
    for(const [i,label] of settings.entries()){
      await test('tab '+label,async()=>{
        await tabs.nth(i).click();
        const group = i===7 ? L('.agent-skills[aria-busy="false"] .as-row').first() : L('.settings-group').first();
        await group.waitFor();
        assert.equal(await tabs.nth(i).innerText(),label);
        assert.equal(await L('.settings-head h2').innerText(),label);
        assert((await group.innerText()).trim());
        if(i===4) await L('.recording-security').waitFor();
      });
      await test('panel '+label,async()=>{
        if(i===7) {
          const names = await L('.agent-skills .as-name > strong').allInnerTexts();
          assert.deepEqual(names,en
            ? ['Socratic questions','In-depth interview','Decision criteria','Risk review']
            : ['苏格拉底式提问','深度访谈','决策澄清','风险预判']);
        }
        await inspect('.settings-content');
        assert(await L('.settings-content').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'panel overflow');
      });
    }
    await test('settings close',async()=>{await page.click(close);await L('.settings').waitFor({state:'hidden'});});
    await test('shell regions',async()=>{
      for(const s of ['.titlebar','.playbar','.toolbar','.statusbar','.filetree'])
        assert(await L(s).isVisible(),s);
    });
    await test('layout',async()=>{
      const toolbar = L('.toolbar[role="toolbar"]');
      assert.equal(await toolbar.getAttribute('aria-label'),en?'Note tools':'笔记工具');
      assert.equal(await toolbar.locator('.desk-tool').count(),7);
      assert.equal(await toolbar.locator('.view-toggle button').count(),5);
      assert(await toolbar.evaluate(bar=>{
        const bounds = bar.getBoundingClientRect();
        return bar.scrollWidth<=bar.clientWidth+1 && [...bar.querySelectorAll('button')].every(button=>{
          const r = button.getBoundingClientRect();
          return r.width && r.height && r.left>=bounds.left-1 && r.right<=bounds.right+1 &&
            r.top>=bounds.top-1 && r.bottom<=bounds.bottom+1;
        });
      }),'toolbar controls outside toolbar');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await inspect('.app-shell,.titlebar,.playbar,.toolbar,.statusbar,.filetree');
    });
    await test('attributes',async()=>{
      for(const s of ['.note-search','.playbar .rc-source > button','.filetree-bottom button','.filetree-actions button']){
        assert(await L(s).count(),s);
        for(const el of await L(s).all()) assert((await el.getAttribute('aria-label'))?.trim(),s);
      }
      for(const s of ['.privacy-badge','.playbar-rec','.titlebar-actions > button']) assert((await L(s).getAttribute('title'))?.trim(),s);
    });
    await test('search',async()=>{
      await page.fill('.note-search','qa-no-match-981277');
      await inspect('.filetree-body .empty');
    });
    await test('clear search',()=>page.fill('.note-search',''));
    await test('menu count',async()=>assert.equal(await menu.count(),7));
    for(const label of names) await test('menu '+label,async()=>{
      const button = page.getByRole('button',{name:label,exact:true}).and(menu);
      await button.click();
      try {
        await L('.menu-dropdown button').first().waitFor();
        await inspect('.menu-dropdown');
        assert.equal(await button.getAttribute('aria-expanded'),'true');
      } finally { await button.click(); }
    });
    await popup('palette',()=>page.keyboard.press('Meta+k'),'.palette-box',()=>page.keyboard.press('Escape'));
    await popup('new',async()=>{await palette();await L('.palette-box li').filter({hasText:en?/^New note⌘N$/:/^新建笔记⌘N$/}).click();},'.prompt-box',()=>page.click('.prompt-actions button:first-child'));
    for(const [name,open] of [
      ['privacy',()=>page.click('.privacy-badge')],
      ['login',()=>L('.filetree-bottom button').first().click()],
      ['about',async()=>{await palette();await page.getByRole('option',{name:en?'About':'关于',exact:true}).click();}]
    ]) await popup(name,open,name==='about'?'.about-box':'.modal-box',()=>page.click('.modal-head button'));
    await test('open note',async()=>{
      await L('.tree-row').filter({hasText:/\.md$/i}).first().click();
      await L('.tree-row.active').waitFor();
    });
    await popup('consent',()=>page.click('.playbar-rec'),'.modal-box:has([data-confirm-recording])',()=>page.click('.modal-box button:not([data-confirm-recording])'));
    await test('command input',async()=>{
      await palette();
      await page.fill('.palette-box input',en?'Settings':'设置');
      await page.press('.palette-box input','Enter');
      await L('.settings').waitFor();
      await page.click(close);
    });
  } catch(e) { failures.push([stage,e.message]); }
  finally { await page.close(); }
  console.log(id,checks,'checks',failures.length,'issues');
  return {id,checks,failures};
}

(async()=>{
  console.log('QA_URL',url);
  const browser=process.env.QA_ENGINE==="webkit" ? await webkit.launch({executablePath:process.env.UAT_WEBKIT}) : await chromium.launch({executablePath:process.env.UAT_CHROME || (existsSync(chrome)?chrome:undefined)});
  try {
    const results=[];
    async function worker(){while(cases.length) results.push(await run(browser,cases.shift()));}
    await Promise.all([worker(),worker(),worker()]);
    console.log('Blocked before UI checks:',results.filter(r=>!r.checks).map(r=>r.id));
    const groups=new Map();
    for(const r of results) for(const issue of r.failures){
      const key=issue.join(': ');
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(r.id);
    }
    for(const [issue,ids] of groups) console.error(ids.join(','),issue);
    console.log(results.length,'cases',results.reduce((n,r)=>n+r.checks,0),'checks',results.filter(r=>r.failures.length).length,'failed cases');
    if(groups.size || results.length!==12) process.exitCode=1;
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
