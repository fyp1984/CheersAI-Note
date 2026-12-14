const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
const b=await chromium.launch({executablePath:process.env.UAT_CHROME||process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
try {
 const p=await b.newPage({viewport:{width:960,height:640}});
 const L=s=>p.locator(s);
 p.setDefaultTimeout(5000);
 await p.goto(process.env.QA_URL||'http://localhost:5199/');
 const settings=L('.filetree-bottom button').last();
 await settings.click();await L('.settings-nav button').first().click();
 await L('select:has(option[value=en])').selectOption('en');
 await p.keyboard.press('Escape');await L('.settings').waitFor({state:'hidden'});
 await p.reload();await L('html[lang=en]').waitFor();await L('.toolbar').waitFor();
 const first=L('.toolbar button').first();
 await first.focus();await p.keyboard.press('ArrowRight');assert.equal(await L('.toolbar :focus').getAttribute('aria-label'),'New note');
 await p.keyboard.press('End');assert.equal(await L('.toolbar :focus').innerText(),'Preview');
 await p.keyboard.press('Home');assert.equal(await L('.toolbar button[tabindex="0"]').count(),1);
 await L('.tree-row').first().focus();await p.keyboard.press('ArrowDown');assert.equal(await L('.tree-row:focus').count(),1);
 const grip=L('.sidebar-resizer');await grip.press('End');await grip.press('Home');assert.equal(await grip.getAttribute('aria-valuenow'),'200');
 await settings.click();await L('.settings-nav button').nth(1).click();
 for(const theme of ['dark','light']){
  await L('select:has(option[value=dark])').selectOption(theme);
  for(const accent of ['brand','purple','red','green','amber']){
   await L('select:has(option[value=brand])').selectOption(accent);
   await p.waitForTimeout(220);
   const ratio=await L('.view-toggle .active').evaluate(el=>{
    const lum=s=>s.match(/\d+/g).slice(0,3).map(Number).map(c=>c/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
    const st=getComputedStyle(el), bg=lum(st.backgroundColor),fg=lum(st.color);
    return (Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05);
   });
   console.log(theme,accent,ratio.toFixed(2));assert.ok(ratio>=4.5);
  }
  for(const mode of ['icon','text','both']){
    await L('select:has(option[value=both])').selectOption(mode);
    assert.equal(await L('.desk-tool[aria-label]').count(),7);
    assert.ok(await L('.toolbar').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  }
 }
 await L('select:has(option[value=brand])').selectOption('brand');
 await L('select:has(option[value=dark])').selectOption('dark');
 await L('.settings-nav button').nth(4).click();
 if(process.env.QA_DIR)await p.screenshot({path:process.env.QA_DIR+'/security-en.png'});
 await p.keyboard.press('Escape');await L('.settings').waitFor({state:'hidden'});
 await p.waitForTimeout(200);assert.ok(await settings.evaluate(e=>e===document.activeElement));
 if(process.env.QA_DIR)await p.screenshot({path:process.env.QA_DIR+'/english-dark.png'});
 console.log('PASS language persistence, keyboard, focus, tool modes and active contrast');
}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
