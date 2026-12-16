const { chromium, webkit } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.QA_DIR || path.join(require("node:os").tmpdir(),"note-setup");
fs.mkdirSync(dir,{recursive:true});
(async()=>{
  for(const [engine, executablePath] of [[chromium,process.env.UAT_CHROMIUM],[webkit,process.env.UAT_WEBKIT]]){
    const browser=await engine.launch({executablePath});
    try{
      const page=await browser.newPage({locale:"zh-CN",viewport:{width:1180,height:800}});
      page.setDefaultTimeout(6000);
      await page.goto("http://localhost:5207",{waitUntil:"networkidle"});
      const snap=name=>page.screenshot({path:path.join(dir,engine.name()+"-"+name+".png")});
      await page.locator(".first-steps").waitFor();
      await page.waitForTimeout(1500);
      await snap("first");
      await page.getByText("1. 检查存储目录").click();
      await page.getByText("检查已保存目录",{exact:true}).click();
      await page.getByText(/当前生效目录读写正常/).waitFor();
      await snap("folders");
      await page.locator(".settings-head button").click();
      await page.getByText("2. 配置语音资源").click();
      await page.getByText(/录音转写需要语音包/).waitFor();
      await snap("speech");
      await page.locator(".settings-head button").click();
      await page.locator(".first-steps [aria-expanded]").click();
      await page.reload({waitUntil:"networkidle"});
      await page.locator('.first-steps [aria-expanded="false"]').waitFor();
      console.log(engine.name(),"PASS first run, storage result, speech setup, collapse after reload");
    }finally{await browser.close();}
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
