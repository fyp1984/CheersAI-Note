// Uses the production UpdatePanel and a simulated Tauri backend. No app restart or network.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root=fileURLToPath(new URL("../packages/platform/desktop",import.meta.url));
const require=createRequire(root+"/package.json");
const { chromium }=require("playwright");
const { build }=await import(new URL("../packages/platform/desktop/node_modules/vite/dist/node/index.js",import.meta.url));
const entry=root+"/update-panel-fixture.tsx";
const result=await build({
  root,configFile:false,logLevel:"silent",esbuild:{jsx:"automatic"},
  plugins:[{name:"update-fixture",resolveId:id=>id===entry?entry:null,load:id=>id!==entry?null:`
    import {createRoot} from "react-dom/client";
    import {useState} from "react";
    import {UpdatePanel,useUpdates} from "./src/UpdatePanel";
    function Fixture(){
      const updates=useUpdates();
      const [blocked,setBlocked]=useState(true);
      return <><button id="state" onClick={()=>setBlocked(!blocked)}>toggle</button><UpdatePanel en blocked={blocked} updates={updates}/></>;
    }
    createRoot(document.querySelector("main")).render(<Fixture/>);
  `}],
  build:{write:false,rollupOptions:{input:entry}},
});
const chrome=process.env.UAT_CHROME||process.env.HOME+"/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell";
const browser=await chromium.launch({executablePath:chrome,headless:true});
try {
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:"<main></main>"}));
  await page.addInitScript(()=>{
    window.isTauri=true;
    window.calls=[];
    window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
      window.calls.push(cmd);
      if(cmd!=="update_check"&&args.version!=="1.0.2")throw Error("mismatch");
      if(window.fail)throw Error(window.fail);
      return {version:"1.0.2",ready:cmd==="update_download",installed:cmd==="update_install"||cmd==="update_restart"};
    }};
  });
  async function load(){
    await page.goto("https://update.test/");
    await page.addScriptTag({type:"module",content:result.output[0].code});
    await page.locator("section").waitFor();
  }
  await load();
  const button=name=>page.getByRole("button",{name});
  await button("Download and verify").waitFor({timeout:7000});
  assert.deepEqual(await page.evaluate(()=>window.calls),["update_check"]);
  await page.evaluate(()=>window.fail="verify");
  await button("Download and verify").click();
  await page.getByText(/Invalid package/).waitFor();
  await page.evaluate(()=>window.fail=null);
  await button("Download and verify").click();
  assert(await button("Install update").isDisabled());
  await button("toggle").click();
  await button("Install update").click();
  await button("toggle").click();
  assert(await button("Restart now").isDisabled());
  await button("toggle").click();
  await button("Restart now").click();
  assert.deepEqual(await page.evaluate(()=>window.calls),["update_check","update_download","update_download","update_install","update_restart"]);
  await page.getByRole("checkbox").uncheck();
  await load();
  await page.waitForTimeout(4300);
  assert.deepEqual(await page.evaluate(()=>window.calls),[]);
  await page.evaluate(()=>window.fail="unpublished");
  await button("Check for updates").click();
  await page.getByText(/No update manifest/).waitFor();
  console.log("PASS auto check, manual check, signature rejection, busy install and restart guard, opt-out persistence, missing manifest.");
} finally {await browser.close();}
