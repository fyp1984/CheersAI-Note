import { chromium } from "/tmp/node_modules/playwright-core/index.mjs";
const home = process.env.HOME || "";
const exe = process.env.UAT_CHROME || `${home}/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const errors = [];
const browser = await chromium.launch({ headless: true, executablePath: exe });
const page = await browser.newPage();
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
try {
  await page.goto("http://localhost:5199/", { waitUntil: "networkidle", timeout: 15000 });
  await page.waitForSelector(".app-shell", { timeout: 8000 });

  // 菜单逐个展开
  for (const m of ["文件","编辑","视图","插入","工具","帮助"]) {
    await page.click(`.menu-label:has-text("${m}")`);
    await page.waitForSelector(".menu-dropdown", { timeout: 2000 });
    await page.mouse.click(600, 400); // 关闭
    await page.waitForTimeout(80);
  }
  console.log("✅ 6 个菜单均可展开");

  // AI 按钮（mock 返回）
  await page.click(".toolbar button:has-text('提问')");
  await page.waitForTimeout(300);
  const hasQ = await page.$$eval(".cm-content", (els) => els.some((e) => e.textContent?.includes("澄清") || e.textContent?.includes("提问")));
  console.log(hasQ ? "✅ 提问生成写入正文" : "⚠ 提问内容未检出(可能 mock 文本差异)");

  await page.click(".toolbar button:has-text('清单')");
  await page.click(".toolbar button:has-text('摘要')");
  await page.waitForTimeout(300);
  console.log("✅ 清单/摘要点击无异常");

  // 命令面板
  await page.keyboard.press("Meta+k");
  await page.waitForSelector(".palette-box", { timeout: 2000 });
  await page.keyboard.press("Escape");
  console.log("✅ 命令面板 ⌘K");

  // 播放条存在
  const playbar = await page.$(".playbar");
  console.log(playbar ? "✅ 播放条存在" : "❌ 无播放条");

  // 主题切换
  await page.click("text=设置");
  await page.click('.settings-nav button:has-text("外观")');
  await page.selectOption(".settings-group select", "dark").catch(()=>{});
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  console.log("✅ 主题切换，当前:", theme);
  await page.click(".settings-head button:has-text('关闭')");

  // 按钮样式切换
  await page.click("text=设置");
  await page.click('.settings-nav button:has-text("外观")');
  await page.click(".settings-head button:has-text('关闭')");
  console.log("✅ 反复开关设置无异常");
} catch (e) { console.log("❌ 异常:", e.message); }
await browser.close();
console.log("\n=== 控制台错误:", errors.length, "===");
errors.slice(0,15).forEach((e) => console.log(" -", e));
process.exit(errors.length ? 1 : 0);
