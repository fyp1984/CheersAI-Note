// Run against the local Vite preview with node tests/feedback.mjs <port> <screenshot-directory>
import assert from "node:assert/strict";
import { chromium } from "playwright";

const [, , port, output] = process.argv;
const origin = "http://127.0.0.1:" + Number(port);
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const en of [false, true]) {
    const page = await browser.newPage({ viewport: { width: en ? 920 : 1280, height: 800 } });
    page.setDefaultTimeout(5000);
    await page.addInitScript(english => {
      localStorage.setItem("cheersai.preview.locale", english ? "en" : "zh-CN");
      Object.defineProperty(navigator, "clipboard", { value: {
        async writeText(text) {
          if (english) throw new Error("Denied");
          window.copiedText = text;
        }
      } });
    }, en);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin);
    const button = name => page.getByRole("button", { name, exact: true });
    if (en) await page.locator(".version-link").click();
    else await button("帮助").click();
    await button(en ? "Help & feedback" : "帮助与反馈").click();
    const panel = page.locator(".note-feedback");
    await panel.locator("img").evaluate(img => img.decode());
    const requests = [];
    page.on("request", request => requests.push(request.method() + " " + request.url()));
    const field = panel.locator("textarea");
    const copy = panel.getByRole("button", {name: en ? "Copy feedback" : "复制反馈"});
    const submit = button(en ? "Submit feedback" : "提交反馈");
    await page.evaluate(() => {
      const api = window.__TAURI_INTERNALS__;
      const original = api.invoke.bind(api);
      window.feedbackCalls = [];
      api.invoke = (cmd, args) => {
        if (cmd !== "submit_feedback") return original(cmd, args);
        window.feedbackCalls.push(args);
        return new Promise(resolve => {
          window.reply = (status, id = args.id) => resolve({ status, id });
        });
      };
    });
    const calls = () => page.evaluate(() => window.feedbackCalls);
    await field.fill("  ");
    assert(await submit.isDisabled());
    await field.fill("🙂".repeat(3001));
    assert(await submit.isDisabled());
    await field.fill("🙂".repeat(3000));
    assert(await submit.isEnabled());
    await field.fill("  ");
    assert(await copy.isDisabled());
    const draft = en ? "Please add a shortcut for export." : "希望能为导出添加快捷键。";
    await field.fill(draft);
    await copy.click();
    await panel.getByRole("status").getByText(en ? /Copy failed/ : /已复制反馈/).waitFor();
    if (en) assert.equal(await field.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), draft);
    else assert.equal(await page.evaluate(() => window.copiedText), draft);
    await page.screenshot({path: output + (en ? "/settings.png" : "/menu.png")});
    assert.deepEqual(await calls(), []);
    await submit.click();
    assert(await submit.isDisabled());
    assert(await field.evaluate(el => el.readOnly));
    const [{ id }] = await calls();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual(await calls(), [{ message: draft, id }]);
    await page.evaluate(() => window.reply("sent", "wrong"));
    const notice = panel.getByRole("status");
    await notice.getByText(en ? /unconfirmed/ : /无法确认/).waitFor();
    await submit.click();
    await page.evaluate(() => window.reply("ok"));
    await notice.getByText(en ? /unconfirmed/ : /无法确认/).waitFor();
    await submit.click();
    assert.deepEqual((await calls()).map(call => call.id), [id, id, id]);
    await page.evaluate(() => window.reply("queued"));
    await notice.getByText(en ? "Queued" : "已排队", { exact: true }).waitFor();
    assert(await submit.isDisabled());
    await field.fill(draft + "!");
    await submit.click();
    assert.notEqual((await calls())[3].id, id);
    await page.evaluate(() => window.reply("sent"));
    await notice.getByText(en ? "Sent" : "已发送", { exact: true }).waitFor();
    assert(await submit.isDisabled());
    assert.deepEqual(requests, []);
    await page.keyboard.press("Escape");
    await panel.waitFor({state:"detached"});
    if (!en) await button("帮助").click();
    await button(en ? "Help & feedback" : "帮助与反馈").click();
    assert.equal(await field.inputValue(), "");
    await panel.getByRole("button", {name: en ? "Close" : "关闭"}).click();
    if (!en) {
      await button("帮助").click();
      await button("关于 CheersAI Note").click();
      await button("帮助与反馈").click();
      await panel.locator("img").evaluate(img => img.decode());
      await page.screenshot({path: output + "/about.png"});
      await page.keyboard.press("Escape");
      assert(await page.locator(".about-box").isVisible());
    }
    await page.close();
  }
} finally {
  await browser.close();
}
