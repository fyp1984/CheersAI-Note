import { chromium } from "/tmp/node_modules/playwright-core/index.mjs";
const home = process.env.HOME || "";
const exe = process.env.UAT_CHROME || `${home}/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const errors = [];
let fail = 0;
const check = (ok, msg) => { console.log((ok ? "✅ " : "❌ ") + msg); if (!ok) fail++; };
const browser = await chromium.launch({ headless: true, executablePath: exe });
const page = await browser.newPage();
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

// 设置按钮已改为文件树底部图标按钮（D-056/D-090）：用 aria-label/title 定位，不再用 text=
const settingsBtn = '.filetree-bottom button.ft-icon[aria-label="设置"]';
const closeSettingsBtn = '.settings-head button.icon-btn';

try {
  await page.goto(process.env.QA_URL || "http://localhost:5199/", { waitUntil: "networkidle", timeout: 15000 });
  await page.waitForSelector(".app-shell", { timeout: 8000 });
  check(true, "应用挂载 .app-shell");

  // 菜单逐个展开
  let menusOk = true;
  for (const m of ["文件","编辑","视图","插入","格式","工具","帮助"]) {
    try {
      await page.click(`.menu-label:has-text("${m}")`);
      await page.waitForSelector(".menu-dropdown", { timeout: 2000 });
      await page.mouse.click(600, 400); // 关闭
      await page.waitForTimeout(80);
    } catch { menusOk = false; }
  }
  check(menusOk, "7 个菜单均可展开");

  // AI 按钮（mock 返回）
  await page.click(".toolbar button:has-text('提问')");
  await page.waitForTimeout(300);
  const hasQ = await page.locator(".question-card").first().isVisible();
  check(hasQ && !(await page.locator(".preview-host").innerText()).includes("澄清"), "提问只在副驾阅读");
  await page.click(".toolbar button:has-text('提炼要点')");
  await page.click(".toolbar button:has-text('摘要')");
  await page.waitForTimeout(300);
  check(await page.locator(".reading-addendum").isVisible() && (await page.locator(".preview-host").innerText()).includes("本次会议决定"), "要点与摘要已显示");

  // 命令面板
  await page.keyboard.press("Meta+k");
  await page.waitForSelector(".palette-box", { timeout: 2000 });
  await page.keyboard.press("Escape");
  check(true, "命令面板 ⌘K");

  // 播放条存在
  check(!!(await page.$(".playbar")), "播放条存在");

  // 主题切换（设置→外观→基础色选 dark）
  await page.click(settingsBtn);
  await page.waitForSelector(".settings", { timeout: 2000 });
  await page.click('.settings-nav button:has-text("外观")');
  await page.selectOption('.settings-group select', "dark");
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  check(theme === "dark", `主题切换为 dark（当前: ${theme}）`);
  await page.click(closeSettingsBtn);

  // 反复开关设置
  await page.click(settingsBtn);
  await page.waitForSelector(".settings", { timeout: 2000 });
  await page.click(closeSettingsBtn);
  check(true, "反复开关设置无异常");
} catch (e) {
  fail++;
  console.log("❌ 异常:", e.message);
}
await browser.close();
console.log("\n=== 控制台错误:", errors.length, " | 断言失败:", fail, " ===");
errors.slice(0,15).forEach((e) => console.log(" -", e));
process.exit(errors.length || fail ? 1 : 0);
