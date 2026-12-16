const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const dir = process.env.QA_DIR || path.join(require('node:os').tmpdir(),'note-login-qa');
fs.mkdirSync(dir, { recursive: true });

function installMock(locale) {
  localStorage.setItem('cheersai.preview.locale', locale);
  const anonymous = { kind: 'anonymous', display_name: null, method: null, expires_at: null };
  let account = anonymous, pending;
  const qa = window.qa = {
    calls: [], errors: [],
    finish(error) {
      if (!pending) throw Error('No pending login');
      const { resolve, reject, method } = pending;
      pending = null;
      if (error) return reject(error);
      account = { kind: 'authenticated', display_name: 'QA Alice', method,
        bio: 'QA profile', revision: 'r1', created_at: '2025-03-12T00:00:00Z',
        last_login_at: '2026-12-16T04:00:00Z',
        expires_at: Math.floor(Date.now() / 1000) + 3600 };
      resolve(account);
    }
  };
  function invalid(cmd) {
    qa.errors.push(cmd);
    throw Error('Unexpected IPC: ' + cmd);
  }
  let bridge;
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    get: () => bridge,
    set(value) {
      bridge = value;
      const original = bridge.invoke.bind(bridge);
      bridge.invoke = async (cmd, args = {}) => {
        if (!cmd.startsWith('login_')) return original(cmd, args);
        qa.calls.push([cmd, args]);
        switch (cmd) {
          case 'login_state': return account;
          case 'login_profile':
          case 'login_update':
            if (qa.failure) {
              const code = qa.failure;
              qa.failure = null;
              if (code === 'PROFILE_SESSION') account = anonymous;
              throw { code };
            }
            if (cmd === 'login_profile') {
              if (Object.keys(args).length) invalid(cmd);
              return account = { ...account, bio: 'Refreshed', revision: 'r2' };
            }
            if (args.revision !== account.revision) invalid(cmd);
            return account = { ...account, display_name: args.displayName, bio: args.bio, revision: 'r3' };
          case 'login_logout': return account = anonymous;
          case 'login_start':
            if (pending || !['wechat', 'github'].includes(args.method)) invalid(cmd);
            return new Promise((resolve, reject) => {
              pending = { resolve, reject, method: args.method };
            });
          case 'login_cancel':
            if (pending) qa.finish('CANCELLED');
            return;
          default: invalid(cmd);
        }
      };
    }
  });
}

async function run(browser, locale) {
  const id = 'login-' + browser.browserType().name() + '-' + locale;
  const page = await browser.newPage({ locale, viewport: { width: 1230, height: 810 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const t = (zh, en) => locale === 'en' ? en : zh;
  const panel = page.locator('.login-panel');
  const button = (zh, en) => panel.getByRole('button', { name: t(zh, en), exact: true });
  const snap = tag => page.screenshot({ path: path.join(dir, id + '-' + tag + '.png'), animations: 'disabled' });
  const entry = page.locator('.filetree-bottom button').first();
  const wechat = button('微信扫码登录', 'Scan with WeChat');
  const github = button('使用 GitHub 登录', 'Continue with GitHub');
  const phone = button('手机号登录（暂未开通）', 'Phone sign-in (not yet available)');
  const hidden = () => panel.waitFor({ state: 'hidden' });
  const calls = () => page.evaluate(() => window.qa.calls);
  try {
    await page.addInitScript(installMock, locale);
    await page.goto('http://localhost:5207', { waitUntil: 'networkidle' });
    await entry.click();
    await wechat.waitFor();
    assert.equal(await panel.locator('button').count(), 4);
    assert.equal(await panel.locator('input, form, select, textarea').count(), 0);
    assert.doesNotMatch(await panel.innerText(), /高级设置|Advanced settings|client_id/i);
    assert(await wechat.isEnabled() && await github.isEnabled());
    assert(await phone.isDisabled());
    await phone.evaluate(el => el.click());
    assert((await calls()).some(([cmd]) => cmd === 'login_state'));
    await snap('methods');
    await wechat.click();
    await panel.getByText(t('正在等待浏览器登录…', 'Waiting for browser sign-in…')).waitFor();
    await snap('waiting');
    await button('取消等待', 'Cancel sign-in').click();
    await panel.getByText(t('已取消登录。', 'Sign-in cancelled.')).waitFor();
    await snap('cancelled');
    for (const [method, code, zh, en] of [
      [wechat, 'WECHAT_UNAVAILABLE', '微信扫码服务暂不可用', 'WeChat QR sign-in is temporarily unavailable.'],
      [github, 'GITHUB_UNAVAILABLE', 'GitHub 登录服务暂不可用', 'GitHub sign-in is temporarily unavailable.'],
      [wechat, 'PHONE_UNAVAILABLE', '手机号登录暂未开通', 'Phone sign-in is not yet available.'],
    ]) {
      await method.click();
      await panel.locator('.login-wait').waitFor();
      await page.evaluate(code => window.qa.finish({ code }), code);
      await panel.getByText(t(zh, en), { exact: true }).waitFor();
      await snap(code.toLowerCase());
    }
    await github.click();
    await panel.locator('.login-wait').waitFor();
    await page.evaluate(() => window.qa.finish('TIMEOUT'));
    await panel.getByText(t('登录超时，请重新登录。', 'Sign-in timed out. Try again.')).waitFor();
    await snap('timeout');
    for (const method of [github, wechat]) {
      await method.click();
      await panel.locator('.login-wait').waitFor();
      await page.evaluate(() => window.qa.finish());
      await hidden();
      await page.locator('.version-link').click();
      await page.getByRole('button', { name: t('管理', 'Manage'), exact: true }).click();
      await panel.getByText(/QA Alice/).waitFor();
      await snap(method === github ? 'account' : 'wechat-account');
      const summary = panel.locator('.profile-summary');
      assert.equal(await summary.locator('span').innerText(), 'Q');
      assert.equal(await panel.locator('dd').last().innerText(), method === github ? 'GitHub' : t('微信', 'WeChat'));
      assert.doesNotMatch(await panel.locator('dl').innerText(), /—/);
      const edit = button('编辑资料', 'Edit profile');
      const refresh = button('刷新资料', 'Refresh');
      const save = button('保存', 'Save');
      const name = panel.locator('input');
      const bio = panel.locator('textarea');
      const fail = code => page.evaluate(code => window.qa.failure = code, code);
      if (method === github) {
        await edit.click();
        assert(await save.isDisabled());
        for (const value of ['   ', '字'.repeat(41)]) {
          await name.fill(value);
          assert(await save.isDisabled());
        }
        await name.fill('🌱'.repeat(40));
        await bio.fill('字'.repeat(101));
        assert(await save.isDisabled());
        await snap('invalid');
        await bio.fill('字'.repeat(100));
        assert(await save.isEnabled());
        await name.fill('林');
        await bio.fill('');
        assert(await save.isEnabled());
        await bio.fill('Hello 世界');
        await snap('edit');
        for (const action of [button('关闭', 'Close'), button('取消', 'Cancel'), button('退出登录', 'Sign out')]) {
          await action.click();
          await button('继续编辑', 'Keep editing').click();
          assert.equal(await name.inputValue(), '林');
        }
        for (const [code, message] of [
          ['PROFILE_INVALID', t('昵称须', 'Use 1–40')],
          ['PROFILE_UNAVAILABLE', t('资料服务', 'Profile service')],
          ['PROFILE_CONFLICT', t('资料已', 'Your profile changed')],
        ]) {
          await fail(code);
          await save.click();
          await panel.getByRole('alert').filter({ hasText: message }).waitFor();
          assert.equal(await bio.inputValue(), 'Hello 世界');
          await snap(code.toLowerCase());
        }
        await refresh.click();
        await snap('discard');
        await button('放弃修改', 'Discard changes').click();
        await summary.getByText('Refreshed').waitFor();
        await edit.click();
        await name.fill(' 林澈 ');
        await bio.fill('Hello 世界');
        await save.click();
        await summary.getByText('林澈').waitFor();
        assert.equal(await summary.locator('span').innerText(), '林');
        assert.deepEqual((await calls()).filter(([c]) => c === 'login_update').at(-1)[1],
          { displayName: '林澈', bio: 'Hello 世界', revision: 'r2' });
        await snap('saved');
      }
      await button('退出登录', 'Sign out').click();
      await wechat.waitFor();
    }
    await wechat.click();
    await panel.locator('.login-wait').waitFor();
    await button('关闭', 'Close').click();
    await hidden();
    await entry.click();
    await github.click();
    await panel.locator('.login-wait').waitFor();
    await page.evaluate(() => window.qa.finish());
    await hidden();
    await page.locator('.version-link').click();
    await page.getByRole('button', { name: t('管理', 'Manage'), exact: true }).click();
    await page.evaluate(() => window.qa.failure = 'PROFILE_SESSION');
    await button('刷新资料', 'Refresh').click();
    await wechat.waitFor();
    await panel.getByText(t('登录已过期，请重新登录。', 'Session expired. Sign in again.')).waitFor();
    await snap('session');
    const log = await calls();
    assert.deepEqual(log.filter(([c]) => c !== 'login_state')
      .map(([c, args]) => c === 'login_start' ? args.method : c),
      ['wechat', 'login_cancel', 'wechat', 'github', 'wechat', 'github',
       'github', 'login_update', 'login_update', 'login_update', 'login_profile', 'login_update',
       'login_logout', 'wechat', 'login_logout', 'wechat', 'login_cancel', 'github', 'login_profile']);
    assert.deepEqual(await page.evaluate(() => window.qa.errors), []);
    assert.deepEqual(errors, []);
    console.log(id, 'PASS');
  } catch (e) {
    await snap('error').catch(() => {});
    console.error(id, e, errors);
    process.exitCode = 1;
  } finally {
    console.log(id, JSON.stringify(await calls().catch(() => [])));
    await page.close();
  }
}

(async () => {
  for (const engine of [chromium, webkit]) {
    const executablePath = engine === chromium ? process.env.UAT_CHROMIUM : process.env.UAT_WEBKIT;
    const browser = await engine.launch({ executablePath });
    try {
      for (const locale of ['zh-CN', 'en']) await run(browser, locale);
    } finally {
      await browser.close();
    }
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
