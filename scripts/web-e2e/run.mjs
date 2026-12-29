#!/usr/bin/env node
/**
 * Browser E2E for the two independent surfaces:
 *   - `/`      chat (conversation only)
 *   - `/admin` Owner Console (governance console only)
 *
 * The suite verifies the user-facing acceptance criteria:
 *   - shared login session and shared design language, independent entry points
 *   - NO cross-surface links, buttons or navigation (chat <-> admin)
 *   - real chat SSE turn, inline approval card, confirm dialog cancel, reject
 *   - real admin data: overview, approvals, memory CRUD, audit, bots, settings
 *   - command palette, keyboard shortcuts, dark theme, mobile drawers/overflow
 *   - login failure and 401 session clearing
 *
 * Modes:
 *   WEB_E2E_MODE=smoke  (default) read-only. Safe for a deployed environment.
 *   WEB_E2E_MODE=full   creates/changes/deletes data. Local loopback only unless
 *                       WEB_E2E_ALLOW_REMOTE_WRITES=1 is explicitly set.
 *
 * Required:
 *   WEB_E2E_PASSWORD or ADMIN_PASSWORD or WEB_E2E_PASSWORD_FILE
 * Optional:
 *   WEB_E2E_BASE_URL       default http://127.0.0.1:5175
 *   WEB_E2E_USER           default owner
 *   WEB_E2E_BROWSER        browser executable; otherwise Playwright Chromium or
 *                          a locally installed Edge/Chrome/Chromium is detected
 *   WEB_E2E_ARTIFACTS      default <repo>/.tmp/web-e2e
 *   WEB_E2E_HEADED=1       show the browser window
 *   WEB_E2E_DEBUG=1        print stack traces for failures
 *   WEB_E2E_ALLOW_REMOTE_WRITES=1  explicitly allow full mode against non-loopback
 *
 * Examples:
 *   WEB_E2E_MODE=full WEB_E2E_PASSWORD=... pnpm e2e:web
 *   WEB_E2E_BASE_URL=https://xpeach.top WEB_E2E_PASSWORD=... pnpm e2e:web
 *
 * Browser prerequisite: the repository already declares Playwright for mcp-server.
 * If no Edge/Chrome is installed, run once:
 *   pnpm --filter mcp-server exec playwright install chromium
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

function loadPlaywright() {
  const localRequire = createRequire(import.meta.url);
  try {
    return localRequire('playwright');
  } catch {
    // Playwright is declared as a dependency of mcp-server (not the root).
    try {
      return createRequire(path.join(REPO_ROOT, 'mcp-server', 'package.json'))('playwright');
    } catch {
      throw new Error(
        'Playwright is not available. Run `pnpm install` first. The browser engine can be installed with `pnpm --filter mcp-server exec playwright install chromium`.',
      );
    }
  }
}

function readPassword() {
  const direct = process.env.WEB_E2E_PASSWORD || process.env.ADMIN_PASSWORD || '';
  if (direct !== '') return direct;
  const file = process.env.WEB_E2E_PASSWORD_FILE || '';
  if (file === '') return '';
  const raw = fs.readFileSync(file, 'utf8');
  const line = raw.split(/\r?\n/).map((item) => item.trim()).find((item) => item !== '') ?? '';
  return line.replace(/^ADMIN_PASSWORD\s*=\s*/u, '').replace(/^["']|["']$/gu, '');
}

function detectBrowser(chromium) {
  if (process.env.WEB_E2E_BROWSER) {
    if (!fs.existsSync(process.env.WEB_E2E_BROWSER)) {
      throw new Error(`WEB_E2E_BROWSER does not exist: ${process.env.WEB_E2E_BROWSER}`);
    }
    return process.env.WEB_E2E_BROWSER;
  }
  try {
    const bundled = chromium.executablePath();
    if (bundled && fs.existsSync(bundled)) return undefined;
  } catch {
    // fall through to a locally installed browser
  }
  const candidates = process.platform === 'win32'
    ? [
        process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
        process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ]
    : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];
  const found = candidates.filter(Boolean).find((candidate) => fs.existsSync(candidate));
  if (found) return found;
  return undefined;
}

const BASE_URL = (process.env.WEB_E2E_BASE_URL || 'http://127.0.0.1:5175').replace(/\/+$/u, '');
const MODE = (process.env.WEB_E2E_MODE || 'smoke').toLowerCase();
const USER = process.env.WEB_E2E_USER || 'owner';
const PASSWORD = readPassword();
const HEADED = process.env.WEB_E2E_HEADED === '1';
const DEBUG = process.env.WEB_E2E_DEBUG === '1';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const ARTIFACTS = path.resolve(process.env.WEB_E2E_ARTIFACTS || path.join(REPO_ROOT, '.tmp', 'web-e2e'));
const IS_FULL = MODE === 'full';

if (MODE !== 'smoke' && MODE !== 'full') {
  console.error('WEB_E2E_MODE must be "smoke" or "full".');
  process.exit(2);
}
if (PASSWORD === '') {
  console.error('Missing admin password. Set WEB_E2E_PASSWORD (or ADMIN_PASSWORD / WEB_E2E_PASSWORD_FILE).');
  process.exit(2);
}
let baseParsed;
try {
  baseParsed = new URL(BASE_URL);
} catch {
  console.error(`Invalid WEB_E2E_BASE_URL: ${BASE_URL}`);
  process.exit(2);
}
const LOOPBACK = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(baseParsed.hostname);
if (IS_FULL && !LOOPBACK && process.env.WEB_E2E_ALLOW_REMOTE_WRITES !== '1') {
  console.error('Refusing to run full (mutating) E2E against a non-loopback URL. Use smoke mode for deployed environments.');
  process.exit(2);
}

const results = [];
let shotIndex = 0;
let primaryPage = null;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`  PASS  ${name} (${Date.now() - started}ms)`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({ name, ok: false, ms: Date.now() - started, error: message });
    console.log(`  FAIL  ${name}: ${message}`);
    if (DEBUG && error instanceof Error) console.error(error.stack);
    if (primaryPage !== null && !primaryPage.isClosed()) {
      try {
        await primaryPage.screenshot({ path: path.join(ARTIFACTS, `failure-${results.length}-${name.replace(/[^a-z0-9]+/giu, '-').slice(0, 40)}.png`) });
      } catch {
        // best effort only
      }
    }
  }
}

function trackConsole(page, label) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(`[${label}] pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`[${label}] console: ${message.text()}`);
  });
  return errors;
}

async function shot(page, label) {
  shotIndex += 1;
  const file = path.join(ARTIFACTS, `${String(shotIndex).padStart(2, '0')}-${label}.png`);
  await page.screenshot({ path: file });
  return file;
}

const waitNoOverlay = (page) =>
  page.waitForFunction(() => document.querySelector('.overlay.open') === null, null, { timeout: 8_000 });

const cleanText = (value) => (value || '').replace(/\s+/gu, ' ').trim();

/** Asserts there are no anchors leading from one surface to the other. */
async function assertNoCrossAnchors(page, surface, label) {
  const found = await page.evaluate((ownSurface) => {
    const out = [];
    for (const anchor of document.querySelectorAll('a[href]')) {
      const raw = anchor.getAttribute('href') || '';
      try {
        const url = new URL(raw, location.href);
        if (url.origin !== location.origin) continue;
        const cross = ownSurface === 'chat'
          ? url.pathname === '/admin' || url.pathname.startsWith('/admin/')
          : url.pathname === '/' || url.pathname.startsWith('/chat');
        if (cross) out.push({ href: raw, text: (anchor.textContent || '').replace(/\s+/gu, ' ').trim() });
      } catch {
        // ignore non-URL href values
      }
    }
    return out;
  }, surface);
  assert(found.length === 0, `${label}: cross-surface anchor(s) found: ${JSON.stringify(found)}`);
}

const CROSS_BUTTON_TEXT = {
  chat: /(管理后台|Owner Console|进入管理|管理端|审批中心|审批页|去审批|前往审批|返回对话|打开对话)/u,
  admin: /(返回对话|去对话|打开对话|进入对话|切换到对话|在对话中|前往对话|对话端|查看来源对话|在对话中更正)/u,
};

/**
 * Audits a rendered surface:
 *  - the browser stays on the surface's own pathname
 *  - no anchor points to the other surface
 *  - no clickable item advertises or navigates to the other surface
 */
async function auditSurface(page, surface, label) {
  await assertNoCrossAnchors(page, surface, label);
  const found = await page.evaluate((pattern) => {
    const regex = new RegExp(pattern);
    const clickables = [...document.querySelectorAll('a[href], button, [role="link"], [role="button"]')];
    return {
      pathname: location.pathname,
      badText: clickables
        .map((el) => (el.textContent || '').replace(/\s+/gu, ' ').trim())
        .filter((text) => text !== '' && regex.test(text)),
    };
  }, CROSS_BUTTON_TEXT[surface].source);
  const ownPath = surface === 'chat' ? found.pathname === '/' : found.pathname === '/admin';
  assert(ownPath, `${label}: expected to stay on ${surface === 'chat' ? '/' : '/admin'}, got ${found.pathname}`);
  assert(found.badText.length === 0, `${label}: cross-surface clickable text found: ${JSON.stringify(found.badText)}`);
}

async function assertNoOverflow(page, label) {
  const info = await page.evaluate(() => {
    const viewport = window.innerWidth;
    const offenders = [];
    for (const el of document.querySelectorAll('body *')) {
      const style = getComputedStyle(el);
      if (style.position === 'fixed' || style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.right > viewport + 1) {
        offenders.push({
          tag: el.tagName.toLowerCase(),
          cls: typeof el.className === 'string' ? el.className.slice(0, 60) : '',
          right: Math.round(rect.right),
        });
      }
    }
    return {
      viewport,
      docWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      offenders: offenders.slice(0, 6),
    };
  });
  assert(
    info.docWidth <= info.viewport + 1 && info.bodyWidth <= info.viewport + 1,
    `${label}: horizontal overflow at ${info.viewport}px: ${JSON.stringify(info)}`,
  );
}

async function waitChatSettled(page) {
  await page.waitForFunction(
    () => !document.querySelector('.typing-row') && !document.querySelector('.chat-scroll .loading-state'),
    null,
    { timeout: 30_000 },
  );
  await page.waitForTimeout(250);
}

async function waitApprovalTurn(page, message) {
  await page.fill('#messageInput', message);
  await page.click('.send-btn');
  await page.locator('.approval-card').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForFunction(
    () => [...document.querySelectorAll('.msg.assistant .msg-text')].some((el) => (el.textContent || '').includes('审批卡')),
    null,
    { timeout: 30_000 },
  );
  await waitChatSettled(page);
  const assistantTexts = await page.locator('.msg.assistant .msg-text').allInnerTexts();
  const joined = assistantTexts.join('\n');
  assert(joined.includes('已创建审批工单'), `assistant should confirm approval creation; got: ${cleanText(joined)}`);
  assert(joined.includes('审批卡'), 'assistant should point to the inline approval card in this conversation');
  assert(!joined.includes('审批页'), 'assistant must not direct the user to an approval page');
  assert(!joined.includes('审批中心'), 'assistant must not direct the user to an approval center');
  await page.waitForFunction(() => !document.querySelector('.overlay.open'), null, { timeout: 8_000 });
}

async function waitAdminLoaded(page, view) {
  await page.waitForSelector(`[data-admin-view="${view}"]`, { timeout: 15_000 });
  await page.waitForFunction(
    () => document.querySelector('[data-admin-view] .loading-state') === null,
    null,
    { timeout: 20_000 },
  );
  await page.waitForTimeout(250);
  const errors = await page.locator('[data-admin-view] .inline-error').allInnerTexts();
  assert(errors.length === 0, `admin ${view}: inline error(s): ${JSON.stringify(errors)}`);
}

async function adminNav(page, view) {
  await page.click(`[data-admin-nav="${view}"]`);
  await waitAdminLoaded(page, view);
}

async function waitFormClosed(page) {
  await page.waitForFunction(() => document.querySelector('.overlay.open .form-panel') === null, null, { timeout: 20_000 });
}

async function main() {
  const { chromium } = loadPlaywright();
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const executablePath = detectBrowser(chromium);
  const browser = await chromium.launch({
    headless: !HEADED,
    ...(executablePath === undefined ? {} : { executablePath }),
    args: ['--force-device-scale-factor=1'],
  });
  console.log(`Web E2E mode=${MODE} base=${BASE_URL} run=${RUN}`);
  console.log(`Artifacts: ${ARTIFACTS}`);
  console.log(`Browser: ${executablePath ?? 'Playwright bundled Chromium'}`);

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const chatErrors = [];
  const adminErrors = [];
  const mobileErrors = [];

  const chat = await context.newPage();
  chat.setDefaultTimeout(20_000);
  chatErrors.push(...trackConsole(chat, 'chat'));
  primaryPage = chat;

  const admin = await context.newPage();
  admin.setDefaultTimeout(20_000);
  adminErrors.push(...trackConsole(admin, 'admin'));

  const approvalText = `E2E-${RUN} 请提交一个测试表单`;
  const adminApprovalText = `E2E-${RUN}-ADMIN 请提交一个测试表单`;
  const memoryText = `记住：E2E-${RUN} 回答时先给结论。`;
  const editedMemoryText = `E2E-${RUN} 回答时先给结论，再列三条依据。`;
  const manualMemoryText = `E2E-${RUN} 管理端手动新增的记忆。`;
  const projectTitle = `E2E 项目 ${RUN}`;
  const botId = `e2e-bot-${RUN}`;
  const botName = `E2E 助手 ${RUN}`;
  let approvalId1 = '';
  let approvalId2 = '';

  // -------------------------------------------------------------------------
  // 1. Login page, login failure handling, shared login
  // -------------------------------------------------------------------------
  await step('chat login page renders without admin entry', async () => {
    await chat.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    await chat.locator('.login-card').waitFor();
    assert((await chat.title()).includes('登录'), `unexpected login title: ${await chat.title()}`);
    assert((await chat.locator('.login-title').innerText()).includes('回到你的第二自我'), 'chat login heading missing');
    assert((await chat.locator('input[autocomplete="current-password"]').count()) === 1, 'password input missing');
    await assertNoCrossAnchors(chat, 'chat', 'chat login');
    assert((await chat.locator('a[href]').count()) === 0, 'login screen should not link to another surface');
    const beforeTheme = await chat.evaluate(() => document.documentElement.dataset.theme);
    await chat.click('.login-theme');
    await chat.waitForFunction((previous) => document.documentElement.dataset.theme !== previous, beforeTheme);
    const afterTheme = await chat.evaluate(() => document.documentElement.dataset.theme);
    await chat.click('.login-theme');
    await chat.waitForFunction((previous) => document.documentElement.dataset.theme === previous, beforeTheme);
    assert(beforeTheme !== afterTheme, 'theme toggle should switch light/dark on the login screen');
    await shot(chat, 'chat-login');
  });

  await step('login failure shows an error and stays on the login screen', async () => {
    const badContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const badPage = await badContext.newPage();
    badPage.setDefaultTimeout(20_000);
    const badErrors = [];
    badPage.on('pageerror', (error) => badErrors.push(`pageerror: ${error.message}`));
    await badPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await badPage.locator('.login-card').waitFor();
    assert((await badPage.locator('.login-title').innerText()).includes('登录管理后台'), 'admin login heading missing');
    assert((await badPage.locator('.login-eyebrow').innerText()).includes('OWNER CONSOLE'), 'admin login eyebrow missing');
    await badPage.fill('input[autocomplete="current-password"]', `wrong-password-${RUN}`);
    await badPage.click('.login-submit');
    const alert = badPage.locator('.inline-error[role="alert"]');
    await alert.waitFor({ timeout: 15_000 });
    assert((await alert.innerText()).length > 0, 'wrong password should show an error message');
    assert((await badPage.locator('.admin-shell').count()) === 0, 'wrong password must not enter the admin console');
    await shot(badPage, 'admin-login-error');
    assert(badErrors.length === 0, `login failure pageerror(s): ${JSON.stringify(badErrors)}`);
    await badContext.close();
  });

  await step('admin login page renders its own entry without chat links', async () => {
    const loginContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const loginPage = await loginContext.newPage();
    loginPage.setDefaultTimeout(20_000);
    await loginPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await loginPage.locator('.login-card').waitFor();
    assert((await loginPage.locator('.login-title').innerText()).includes('登录管理后台'), 'admin login title missing');
    assert((await loginPage.locator('.login-submit').innerText()).includes('Owner Console'), 'admin login submit should say Owner Console');
    await assertNoCrossAnchors(loginPage, 'admin', 'admin login');
    await shot(loginPage, 'admin-login');
    await loginContext.close();
  });

  await step('login to chat with owner session', async () => {
    await chat.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    if ((await chat.locator('.login-card').count()) > 0) {
      await chat.fill('input[autocomplete="username"]', USER);
      await chat.fill('input[autocomplete="current-password"]', PASSWORD);
      await chat.click('.login-submit');
    }
    await chat.locator('.chat-app').waitFor({ timeout: 20_000 });
    assert((await chat.title()).includes('对话'), `unexpected chat title: ${await chat.title()}`);
    assert((await chat.evaluate(() => document.body.className)).includes('chat-body'), 'chat body class missing');
    await chat.locator('.c-new').waitFor();
    await chat.locator('#messageInput').waitFor();
    await auditSurface(chat, 'chat', 'chat home');
    await shot(chat, 'chat-home');
  });

  // -------------------------------------------------------------------------
  // 2. Full mode: real conversation / approval / memory / context / palette
  // -------------------------------------------------------------------------
  if (IS_FULL) {
    await step('send chat turn and render the real inline approval card', async () => {
      await chat.locator('.c-new').click();
      await chat.locator('.welcome').waitFor();
      await waitApprovalTurn(chat, approvalText);
      const card = chat.locator('.approval-card').first();
      approvalId1 = (await card.getAttribute('data-approval-card')) || '';
      assert(approvalId1.startsWith('ap_'), `expected a real approval id, got ${approvalId1}`);
      const cardText = cleanText(await card.innerText());
      assert(cardText.includes('提交当前页面表单'), `approval summary missing: ${cardText}`);
      assert(cardText.includes('web.submit') && cardText.includes('browser_submit'), 'approval should show action and tool');
      assert(cardText.includes('待确认'), 'approval card should be pending');
      assert((await chat.locator('.c-recent-item.active .c-recent-title').innerText()).includes(RUN), 'conversation title should contain the run marker');
      await shot(chat, 'chat-approval-pending');
    });

    await step('approval dialog traps focus, closes on Escape/cancel and leaves the ticket pending', async () => {
      const approve = chat.locator(`[data-approval-approve="${approvalId1}"]`);
      await approve.click();
      let dialog = chat.locator('.overlay.open .modal-panel[role="dialog"]');
      await dialog.waitFor();
      await chat.waitForTimeout(120);
      assert((await dialog.getAttribute('aria-modal')) === 'true', 'approval dialog must be modal');
      assert(cleanText(await dialog.innerText()).includes('确认批准并执行？'), 'approval confirm title missing');
      const focusInside = await chat.evaluate(() => {
        const panel = document.querySelector('.overlay.open [role="dialog"]');
        return panel !== null && panel.contains(document.activeElement);
      });
      assert(focusInside, 'approval dialog should move focus inside');
      const initialFocus = await chat.evaluate(() => (document.activeElement?.textContent || '').replace(/\s+/gu, ' ').trim());
      assert(initialFocus.includes('取消'), `approval dialog should focus the safe (cancel) action by default, got: ${initialFocus}`);
      await chat.keyboard.press('Tab');
      const tabTarget = await chat.evaluate(() => (document.activeElement?.textContent || '').replace(/\s+/gu, ' ').trim());
      assert(tabTarget.includes('确认批准并执行'), `Tab should move to the confirm control, got: ${tabTarget}`);
      await chat.keyboard.press('Shift+Tab');
      const shiftTabTarget = await chat.evaluate(() => (document.activeElement?.textContent || '').replace(/\s+/gu, ' ').trim());
      assert(shiftTabTarget.includes('取消'), `Shift+Tab should move back to the cancel control, got: ${shiftTabTarget}`);
      await chat.keyboard.press('Escape');
      await waitNoOverlay(chat);
      assert(!(await chat.locator(`[data-approval-card="${approvalId1}"]`).getAttribute('class')).includes('resolved'), 'Escape must not decide the approval');
      await approve.click();
      dialog = chat.locator('.overlay.open .modal-panel[role="dialog"]');
      await dialog.waitFor();
      await dialog.locator('button', { hasText: '取消' }).click();
      await waitNoOverlay(chat);
      assert(!(await chat.locator(`[data-approval-card="${approvalId1}"]`).getAttribute('class')).includes('resolved'), 'cancel must not decide the approval');
    });

    await step('reject inline approval in chat', async () => {
      await chat.locator(`[data-approval-reject="${approvalId1}"]`).click();
      const resolved = chat.locator(`.approval-card.resolved.rejected[data-approval-card="${approvalId1}"]`);
      await resolved.waitFor({ timeout: 15_000 });
      const text = cleanText(await resolved.innerText());
      assert(text.includes('已拒绝'), `rejected card should say 已拒绝: ${text}`);
      assert(text.includes('未执行'), `rejected card should say 未执行: ${text}`);
      await shot(chat, 'chat-approval-rejected');
    });

    await step('memory intent writes a real fact and shows a real assistant answer', async () => {
      await chat.locator('.c-new').click();
      await chat.locator('.welcome').waitFor();
      await chat.fill('#messageInput', memoryText);
      await chat.click('.send-btn');
      await chat.waitForFunction(
        (run) => [...document.querySelectorAll('.msg.assistant .msg-text')].some((el) => (el.textContent || '').includes('已记住：') && (el.textContent || '').includes(run)),
        RUN,
        { timeout: 30_000 },
      );
      await waitChatSettled(chat);
      const userBubble = cleanText(await chat.locator('.msg.user .bubble').innerText());
      assert(userBubble === memoryText, `user message mismatch: ${userBubble}`);
      const activeTitle = await chat.locator('.c-recent-item.active .c-recent-title').innerText();
      assert(activeTitle.includes(`记住：E2E-${RUN}`), `new conversation should be selected: ${activeTitle}`);
      await shot(chat, 'chat-memory-write');
    });

    await step('context sheet shows real trace, approval summary and token usage', async () => {
      const pill = chat.locator('.topbar-actions .pill-btn:not([disabled])');
      await pill.waitFor({ timeout: 15_000 });
      await pill.click();
      const sheet = chat.locator('.overlay.open .sheet[role="dialog"]');
      await sheet.waitFor();
      await chat.locator('.overlay.open .sheet .sheet-trace').waitFor({ timeout: 15_000 });
      await chat.waitForFunction(
        () => {
          const el = document.querySelector('.overlay.open .sheet');
          return el !== null && !el.textContent.includes('读取 Trace 事件失败') && !el.textContent.includes('正在读取 Trace 事件');
        },
        null,
        { timeout: 15_000 },
      );
      const sheetText = cleanText(await sheet.innerText());
      assert(sheetText.includes('本轮上下文'), 'context sheet heading missing');
      assert(sheetText.includes('Trace') && /tr_[a-z0-9]+/u.test(sheetText), `context sheet should show a real trace id: ${sheetText}`);
      assert(sheetText.includes('Token 用量'), 'context sheet should show token usage');
      assert(sheetText.includes('本轮审批'), 'context sheet should show approval summary');
      assert(sheetText.includes('上下文事件'), 'context sheet should show context events');
      assert(sheetText.includes(RUN), 'context sheet should show the current conversation');
      await shot(chat, 'chat-context-sheet');
      await chat.keyboard.press('Escape');
      await waitNoOverlay(chat);
    });

    await step('chat command palette lists only chat actions', async () => {
      await chat.keyboard.press('Control+K');
      const palette = chat.locator('.overlay.open .palette-panel[role="dialog"]');
      await palette.waitFor();
      await chat.waitForTimeout(100);
      const items = await palette.locator('.palette-item').allInnerTexts();
      assert(items.some((text) => text.includes('新对话')), `chat palette should include 新对话: ${JSON.stringify(items)}`);
      assert(items.every((text) => !CROSS_BUTTON_TEXT.chat.test(text)), `chat palette must not offer admin actions: ${JSON.stringify(items)}`);
      await palette.locator('.palette-search input').fill('新对话');
      await chat.waitForFunction(
        () => document.querySelectorAll('.overlay.open .palette-panel .palette-item').length === 1,
        null,
        { timeout: 5_000 },
      );
      await chat.keyboard.press('Escape');
      await waitNoOverlay(chat);
    });

    await step('switch conversations from the sidebar and see the resolved approval again', async () => {
      const approvalConversation = chat.locator('.c-recent-item').filter({ hasText: `E2E-${RUN} 请提交` });
      await approvalConversation.first().click();
      await chat.waitForFunction(
        () => [...document.querySelectorAll('.msg.user .bubble')].some((el) => (el.textContent || '').includes('请提交一个测试表单')),
        null,
        { timeout: 15_000 },
      );
      await chat.locator(`.approval-card.resolved.rejected[data-approval-card="${approvalId1}"]`).waitFor({ timeout: 15_000 });
      const activeTitle = await chat.locator('.c-recent-item.active .c-recent-title').innerText();
      assert(activeTitle.startsWith(`E2E-${RUN}`), `sidebar switch should select the approval conversation: ${activeTitle}`);
      await shot(chat, 'chat-conversation-switch');
      const memoryConversation = chat.locator('.c-recent-item').filter({ hasText: `记住：E2E-${RUN}` });
      await memoryConversation.first().click();
      await chat.waitForFunction(
        (text) => [...document.querySelectorAll('.msg.user .bubble')].some((el) => (el.textContent || '').trim() === text),
        memoryText,
        { timeout: 15_000 },
      );
    });

    await step('create a pending approval for the admin console', async () => {
      await chat.locator('.c-new').click();
      await chat.locator('.welcome').waitFor();
      await waitApprovalTurn(chat, adminApprovalText);
      const card = chat.locator('.approval-card:not(.resolved)').first();
      approvalId2 = (await card.getAttribute('data-approval-card')) || '';
      assert(approvalId2.startsWith('ap_') && approvalId2 !== approvalId1, `expected a second real approval id, got ${approvalId2}`);
      await shot(chat, 'chat-admin-approval-pending');
    });
  } else {
    await step('chat read-only: open an existing conversation and context sheet when available', async () => {
      const firstConversation = chat.locator('.c-recent-item').first();
      if ((await firstConversation.count()) === 0) {
        assert((await chat.locator('.welcome').count()) === 1, 'empty chat should show the welcome screen');
        await shot(chat, 'chat-empty-welcome');
        return;
      }
      await firstConversation.click();
      await chat.waitForFunction(
        () => document.querySelector('.chat-scroll .loading-state') === null && !document.querySelector('.typing-row'),
        null,
        { timeout: 20_000 },
      );
      await chat.waitForTimeout(400);
      const pill = chat.locator('.topbar-actions .pill-btn:not([disabled])');
      if ((await pill.count()) > 0) {
        await pill.click();
        const sheet = chat.locator('.overlay.open .sheet[role="dialog"]');
        await sheet.waitFor();
        await chat.waitForTimeout(500);
        const text = cleanText(await sheet.innerText());
        assert(text.includes('本轮上下文') && text.includes('Trace') && text.includes('Token 用量'), 'context sheet should show real trace and token usage');
        assert(!text.includes('读取 Trace 事件失败'), 'context sheet reported a trace error');
        await shot(chat, 'chat-context-sheet');
        await chat.keyboard.press('Escape');
        await waitNoOverlay(chat);
      }
      await auditSurface(chat, 'chat', 'chat conversation');
    });

    await step('chat command palette lists only chat actions (read-only)', async () => {
      await chat.keyboard.press('Control+K');
      const palette = chat.locator('.overlay.open .palette-panel[role="dialog"]');
      await palette.waitFor();
      await chat.waitForTimeout(100);
      const items = await palette.locator('.palette-item').allInnerTexts();
      assert(items.some((text) => text.includes('新对话')), `chat palette should include 新对话: ${JSON.stringify(items)}`);
      assert(items.every((text) => !CROSS_BUTTON_TEXT.chat.test(text)), `chat palette must not offer admin actions: ${JSON.stringify(items)}`);
      await chat.keyboard.press('Escape');
      await waitNoOverlay(chat);
    });
  }

  // -------------------------------------------------------------------------
  // 3. Admin console: independent entry, real data, no chat links
  // -------------------------------------------------------------------------
  await step('open /admin directly with the shared login session', async () => {
    primaryPage = admin;
    await admin.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await admin.locator('.admin-shell').waitFor({ timeout: 20_000 });
    assert((await admin.title()).includes('管理后台'), `unexpected admin title: ${await admin.title()}`);
    assert((await admin.evaluate(() => document.body.className)).includes('admin-body'), 'admin body class missing');
    assert((await admin.locator('.admin-shell').count()) === 1, 'admin shell missing');
    assert((await admin.locator('.login-card').count()) === 0, 'shared session should log the admin surface in directly');
    await waitAdminLoaded(admin, 'overview');
    assert((await admin.locator('h1.page-title').innerText()).includes('运营概览'), 'overview heading missing');
    await auditSurface(admin, 'admin', 'admin overview');
    await assertNoOverflow(admin, 'admin overview desktop');
    await shot(admin, 'admin-overview');
  });

  if (IS_FULL) {
    await step('overview reflects real chats, approvals and health', async () => {
      await admin.locator('.ov-stat-value').first().waitFor();
      const values = await admin.locator('.ov-stat-value').allInnerTexts();
      assert(values.length === 4, `expected 4 overview stats, got ${values.length}`);
      const pending = Number(values[0].replace(/[^\d]/gu, ''));
      const conversationsToday = Number(values[1].replace(/[^\d]/gu, ''));
      const facts = Number(values[3].replace(/[^\d]/gu, ''));
      assert(pending >= 1, `overview should show the pending approval: ${JSON.stringify(values)}`);
      assert(conversationsToday >= 3, `overview should count today's conversations: ${JSON.stringify(values)}`);
      assert(facts >= 1, `overview should count the memory fact written from chat: ${JSON.stringify(values)}`);
      const viewText = cleanText(await admin.locator('[data-admin-view="overview"]').innerText());
      assert(viewText.includes('API Main') && viewText.includes('在线'), `overview should show the local API Main as online: ${viewText.slice(0, 400)}`);
      assert(viewText.includes('Memory Service') && viewText.includes('PostgreSQL'), 'overview should show service health rows');
      assert(viewText.includes('等待你的决定'), 'overview should show the pending decision panel');
      await admin.locator('.ov-pending-card').first().waitFor({ timeout: 15_000 });
      assert((await admin.locator('.ov-pending-card').first().innerText()).includes('提交当前页面表单'), 'overview pending card should be the real approval');
      await shot(admin, 'admin-overview-with-data');
    });

    await step('overview "查看工单" stays inside the admin console and selects the ticket', async () => {
      const viewButton = admin.locator('.ov-pending-card').first().locator('button', { hasText: '查看工单' });
      await viewButton.click();
      await waitAdminLoaded(admin, 'approvals');
      await admin.locator('#approvalDetail').waitFor();
      const detail = cleanText(await admin.locator('#approvalDetail').innerText());
      assert(detail.includes('来源会话：'), `approval detail should label the source conversation: ${detail.slice(0, 300)}`);
      assert(detail.toLowerCase().includes(approvalId2.toLowerCase()), `approval detail should show the selected ticket: ${detail.slice(0, 300)}`);
      assert((await admin.locator('#approvalDetail a').count()) === 0, 'approval detail must not link to the chat surface');
      await auditSurface(admin, 'admin', 'admin approvals selected');
    });

    await step('admin approval dialog opens, traps focus, cancels, and can be rejected', async () => {
      const approve = admin.locator(`[data-approval-approve="${approvalId2}"]`);
      await approve.waitFor({ timeout: 15_000 });
      await approve.click();
      let dialog = admin.locator('.overlay.open .modal-panel[role="dialog"]');
      await dialog.waitFor();
      await admin.waitForTimeout(120);
      assert(cleanText(await dialog.innerText()).includes('确认批准并执行？'), 'admin approval confirm title missing');
      const focusInside = await admin.evaluate(() => {
        const panel = document.querySelector('.overlay.open [role="dialog"]');
        return panel !== null && panel.contains(document.activeElement);
      });
      assert(focusInside, 'admin approval dialog should move focus inside');
      await admin.keyboard.press('Escape');
      await waitNoOverlay(admin);
      assert((await admin.locator(`[data-approval-approve="${approvalId2}"]`).count()) === 1, 'Escape must leave the ticket pending');
      await approve.click();
      dialog = admin.locator('.overlay.open .modal-panel[role="dialog"]');
      await dialog.waitFor();
      await dialog.locator('button', { hasText: '取消' }).click();
      await waitNoOverlay(admin);
      assert((await admin.locator(`[data-approval-approve="${approvalId2}"]`).count()) === 1, 'cancel must leave the ticket pending');
      await admin.locator(`[data-approval-reject="${approvalId2}"]`).click();
      const banner = admin.locator('#approvalDetail .decision-banner.rejected');
      await banner.waitFor({ timeout: 15_000 });
      const bannerText = cleanText(await banner.innerText());
      assert(bannerText.includes('已拒绝') && bannerText.includes('未调用执行机'), `rejection banner mismatch: ${bannerText}`);
      const detail = cleanText(await admin.locator('#approvalDetail').innerText());
      assert(detail.includes(`来源会话：E2E-${RUN}-ADMIN`), `source conversation should be displayed as text only: ${detail.slice(0, 300)}`);
      assert((await admin.locator('#approvalDetail a').count()) === 0, 'rejected ticket detail must not link to chat');
      await auditSurface(admin, 'admin', 'admin approvals rejected');
      await shot(admin, 'admin-approvals');
    });

    await step('memory: search the chat-written fact, edit it, delete it with confirmation', async () => {
      await adminNav(admin, 'memory');
      await admin.locator('.memory-card').first().waitFor({ timeout: 15_000 });
      const search = admin.locator('input[aria-label="搜索记忆"]');
      await search.fill(RUN);
      await admin.waitForFunction(
        (run) => {
          const cards = [...document.querySelectorAll('.memory-card')];
          return cards.length > 0 && cards.every((card) => (card.textContent || '').includes(run));
        },
        RUN,
        { timeout: 10_000 },
      );
      let cards = admin.locator('.memory-card');
      assert((await cards.count()) === 1, `search for run id should return exactly one fact, got ${await cards.count()}`);
      assert(cleanText(await cards.first().innerText()).includes('回答时先给结论'), 'chat-written fact content missing');

      await cards.first().click();
      let sheet = admin.locator('.overlay.open .sheet[role="dialog"]');
      await sheet.waitFor();
      assert(cleanText(await sheet.innerText()).includes('记忆详情'), 'fact detail sheet missing');
      await sheet.locator('button', { hasText: '编辑记忆' }).click();
      const editForm = admin.locator('.overlay.open .form-panel[role="dialog"]');
      await editForm.waitFor();
      await editForm.locator('textarea').fill(editedMemoryText);
      await editForm.locator('button[type="submit"]').click();
      await waitFormClosed(admin);
      await admin.waitForFunction(
        (text) => [...document.querySelectorAll('.memory-card')].some((card) => (card.textContent || '').includes(text)),
        editedMemoryText,
        { timeout: 15_000 },
      );
      assert((await admin.locator('.memory-card').count()) === 1, 'edited fact should remain the only search result');

      await admin.locator('.memory-card').first().click();
      sheet = admin.locator('.overlay.open .sheet[role="dialog"]');
      await sheet.waitFor();
      await sheet.locator('button', { hasText: '删除' }).click();
      let confirm = admin.locator('.overlay.open .confirm-panel[role="dialog"]');
      await confirm.waitFor();
      assert(cleanText(await confirm.innerText()).includes('删除这条长期记忆？'), 'delete confirmation title missing');
      await confirm.locator('button', { hasText: '取消' }).click();
      await waitNoOverlay(admin);
      assert((await admin.locator('.memory-card').count()) === 1, 'cancelling deletion must keep the fact');

      await admin.locator('.memory-card').first().click();
      sheet = admin.locator('.overlay.open .sheet[role="dialog"]');
      await sheet.waitFor();
      await sheet.locator('button', { hasText: '删除' }).click();
      confirm = admin.locator('.overlay.open .confirm-panel[role="dialog"]');
      await confirm.waitFor();
      await confirm.locator('button', { hasText: '确认删除' }).click();
      await waitNoOverlay(admin);
      await admin.waitForFunction(() => document.querySelectorAll('.memory-card').length === 0, null, { timeout: 15_000 });
      const emptyText = cleanText(await admin.locator('[data-admin-view="memory"]').innerText());
      assert(emptyText.includes('没有找到匹配的记忆') || emptyText.includes('还没有长期记忆'), `delete should leave an empty filtered state: ${emptyText.slice(0, 300)}`);
    });

    await step('memory: create a manual fact, filter by topic, and create/pause/activate a project', async () => {
      const search = admin.locator('input[aria-label="搜索记忆"]');
      await search.fill('');
      await admin.getByRole('button', { name: /新建记忆/ }).click();
      const form = admin.locator('.overlay.open .form-panel[role="dialog"]');
      await form.waitFor();
      await form.locator('textarea').fill(manualMemoryText);
      await form.locator('select').first().selectOption('rule');
      await form.locator('button[type="submit"]').click();
      await waitFormClosed(admin);
      await admin.waitForFunction(
        (text) => [...document.querySelectorAll('.memory-card')].some((card) => (card.textContent || '').includes(text)),
        manualMemoryText,
        { timeout: 15_000 },
      );
      await admin.getByRole('tab', { name: '规则', exact: true }).click();
      await admin.waitForFunction(
        (text) => {
          const cards = [...document.querySelectorAll('.memory-card')];
          return cards.length >= 1 && cards.every((card) => (card.textContent || '').includes(text));
        },
        manualMemoryText,
        { timeout: 10_000 },
      );
      assert((await admin.getByRole('tab', { name: '规则', exact: true }).getAttribute('aria-selected')) === 'true', 'topic filter should be selected');
      await admin.getByRole('tab', { name: '全部', exact: true }).click();
      await admin.waitForFunction(
        (text) => [...document.querySelectorAll('.memory-card')].some((card) => (card.textContent || '').includes(text)),
        manualMemoryText,
        { timeout: 10_000 },
      );

      await admin.getByRole('button', { name: /新建项目/ }).click();
      const projectForm = admin.locator('.overlay.open .form-panel[role="dialog"]');
      await projectForm.waitFor();
      await projectForm.locator('input.input').fill(projectTitle);
      await projectForm.locator('textarea').fill('用浏览器 E2E 验证持续项目的创建与状态切换。');
      await projectForm.locator('button[type="submit"]').click();
      await waitFormClosed(admin);
      const projectCard = admin.locator('.project-card').filter({ hasText: projectTitle });
      await projectCard.waitFor({ timeout: 15_000 });
      await projectCard.locator('button', { hasText: '暂停' }).click();
      await projectCard.locator('.project-status.paused').waitFor({ timeout: 15_000 });
      await projectCard.locator('button', { hasText: '激活' }).click();
      await projectCard.locator('.project-status.active').waitFor({ timeout: 15_000 });
      await shot(admin, 'admin-memory');
      await auditSurface(admin, 'admin', 'admin memory');
    });

    await step('audit: filter, search, open detail, copy trace and export JSON', async () => {
      await adminNav(admin, 'audit');
      await admin.locator('.audit-row').first().waitFor({ timeout: 15_000 });
      assert((await admin.locator('.audit-row').count()) > 0, 'audit should list real events');

      await admin.getByRole('tab', { name: '审批', exact: true }).click();
      await admin.waitForFunction(
        () => {
          const rows = [...document.querySelectorAll('.audit-row .audit-action')];
          return rows.length > 0 && rows.every((row) => (row.textContent || '').trim().startsWith('approval.'));
        },
        null,
        { timeout: 10_000 },
      );
      const approvalRows = await admin.locator('.audit-row').count();
      assert(approvalRows >= 2, `expected request + decision audit rows, got ${approvalRows}`);

      const search = admin.locator('input[aria-label="搜索审计记录"]');
      await search.fill('approval.decision');
      await admin.waitForFunction(
        () => {
          const rows = [...document.querySelectorAll('.audit-row .audit-action')];
          return rows.length > 0 && rows.every((row) => (row.textContent || '').trim() === 'approval.decision');
        },
        null,
        { timeout: 10_000 },
      );
      await admin.locator('.audit-row').first().click();
      const sheet = admin.locator('.overlay.open .sheet[role="dialog"]');
      await sheet.waitFor();
      await admin.waitForFunction(
        () => {
          const el = document.querySelector('.overlay.open .sheet');
          return el !== null && !el.textContent.includes('正在读取关联事件') && !el.textContent.includes('读取关联事件失败');
        },
        null,
        { timeout: 15_000 },
      );
      const sheetText = cleanText(await sheet.innerText());
      assert(sheetText.includes('approval.decision'), 'audit detail should show the action');
      assert(sheetText.includes('事件信息') && sheetText.toLowerCase().includes('payload'), 'audit detail should show event info and payload');
      assert(sheetText.toLowerCase().includes('同一 trace'), 'audit detail should show same-trace events');
      assert(/tr_[a-z0-9]+/u.test(sheetText), 'audit detail should show a real trace id');
      const copyButton = sheet.locator('button', { hasText: '复制 Trace ID' });
      await copyButton.click();
      await admin.locator('.toast.show').waitFor({ timeout: 5_000 });
      assert(cleanText(await admin.locator('.toast.show').innerText()).includes('已复制'), 'copy trace should confirm via toast');
      await shot(admin, 'admin-audit-detail');
      await admin.keyboard.press('Escape');
      await waitNoOverlay(admin);

      const [download] = await Promise.all([
        admin.waitForEvent('download', { timeout: 10_000 }),
        admin.getByRole('button', { name: /导出审计/ }).click(),
      ]);
      const exportName = download.suggestedFilename();
      assert(/^audit-export-\d{4}-\d{2}-\d{2}\.json$/u.test(exportName), `unexpected export filename: ${exportName}`);
      const exportPath = path.join(ARTIFACTS, 'audit-export.json');
      await download.saveAs(exportPath);
      const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
      assert(Array.isArray(exported) && exported.length > 0, 'audit export should contain a non-empty array');
      assert(exported.every((entry) => typeof entry.action === 'string' && entry.action.startsWith('approval.')), 'audit export should reflect the active approval filter');
      await admin.getByRole('tab', { name: '全部', exact: true }).click();
      await admin.locator('.audit-row').first().waitFor();
      await shot(admin, 'admin-audit');
      await auditSurface(admin, 'admin', 'admin audit');
    });

    await step('bots: toggle seeded bot, edit and restore it, validate and create a bot', async () => {
      await adminNav(admin, 'bots');
      await admin.locator('[data-bot-card="api-fast"]').waitFor({ timeout: 15_000 });
      assert((await admin.locator('.bot-card').count()) >= 2, 'seeded bots should be listed');

      const apiFast = admin.locator('[data-bot-card="api-fast"]');
      let toggleSwitch = apiFast.locator('button[role="switch"]');
      assert((await toggleSwitch.getAttribute('aria-checked')) === 'true', 'api-fast should start enabled');
      await toggleSwitch.click();
      await admin.waitForFunction(
        () => document.querySelector('[data-bot-card="api-fast"] button[role="switch"]')?.getAttribute('aria-checked') === 'false',
        null,
        { timeout: 15_000 },
      );
      await admin.waitForFunction(
        () => {
          const sw = document.querySelector('[data-bot-card="api-fast"] button[role="switch"]');
          return sw !== null && !sw.disabled;
        },
        null,
        { timeout: 15_000 },
      );
      assert((await apiFast.getAttribute('class')).includes('bot-disabled'), 'disabled bot card should be styled as disabled');
      assert(cleanText(await apiFast.innerText()).includes('已停用'), 'disabled bot should show 已停用');
      await apiFast.locator('button[role="switch"]').click();
      await admin.waitForFunction(
        () => {
          const sw = document.querySelector('[data-bot-card="api-fast"] button[role="switch"]');
          return sw !== null && sw.getAttribute('aria-checked') === 'true' && !sw.disabled;
        },
        null,
        { timeout: 15_000 },
      );
      assert(!(await apiFast.getAttribute('class')).includes('bot-disabled'), 're-enabled bot card should not be disabled');

      const editedRole = `轻量总结与分类（E2E ${RUN}）`;
      await apiFast.locator('button', { hasText: '配置' }).click();
      let form = admin.locator('.overlay.open .form-panel[role="dialog"]');
      await form.waitFor();
      await form.getByLabel('职责').fill(editedRole);
      await form.getByRole('button', { name: '保存配置' }).click();
      await waitFormClosed(admin);
      await admin.waitForFunction(
        (role) => (document.querySelector('[data-bot-card="api-fast"]')?.textContent || '').includes(role),
        editedRole,
        { timeout: 15_000 },
      );
      await apiFast.locator('button', { hasText: '配置' }).click();
      form = admin.locator('.overlay.open .form-panel[role="dialog"]');
      await form.waitFor();
      assert((await form.getByLabel('职责').inputValue()) === editedRole, 'edited bot role should persist');
      await form.getByLabel('职责').fill('轻量总结与分类');
      await form.getByRole('button', { name: '保存配置' }).click();
      await waitFormClosed(admin);
      await admin.waitForFunction(
        () => (document.querySelector('[data-bot-card="api-fast"]')?.textContent || '').includes('轻量总结与分类'),
        null,
        { timeout: 15_000 },
      );

      await admin.getByRole('button', { name: /新建 Bot/ }).click();
      const createForm = admin.locator('.overlay.open .form-panel[role="dialog"]');
      await createForm.waitFor();
      await createForm.getByLabel('Bot ID').fill('Bad ID');
      await createForm.getByLabel('名称').fill(botName);
      await createForm.getByLabel('职责').fill('E2E 回归验证');
      await createForm.getByLabel('描述').fill('由浏览器 E2E 创建，用于验证管理端 Bot 配置与启停状态。');
      await createForm.getByLabel('Runtime').selectOption('api');
      await createForm.getByRole('button', { name: '创建 Bot' }).click();
      const formError = createForm.locator('.inline-error');
      await formError.waitFor({ timeout: 10_000 });
      assert((await formError.innerText()).includes('Bot ID'), `invalid bot id should show a validation error: ${cleanText(await formError.innerText())}`);
      await createForm.getByLabel('Bot ID').fill(botId);
      await createForm.getByRole('button', { name: '创建 Bot' }).click();
      await waitFormClosed(admin);
      const createdCard = admin.locator(`[data-bot-card="${botId}"]`);
      await createdCard.waitFor({ timeout: 15_000 });
      const createdText = cleanText(await createdCard.innerText());
      assert(createdText.includes(botName) && createdText.includes('在线'), `created bot card mismatch: ${createdText}`);
      assert(createdText.includes('API') && createdText.includes('browser_open'), 'created bot should show runtime and tools');
      assert(createdText.includes('无长期记忆与审批权'), 'bot card should show the platform boundary');
      await shot(admin, 'admin-bots');
      await auditSurface(admin, 'admin', 'admin bots');
    });

    await step('settings is read-only and shows runtime limits and boundaries', async () => {
      await adminNav(admin, 'settings');
      const viewText = cleanText(await admin.locator('[data-admin-view="settings"]').innerText());
      assert(viewText.includes('Main Agent Runtime'), 'settings should show Main Agent Runtime');
      assert(viewText.includes('只读') && viewText.includes('强制启用'), 'settings should mark read-only / enforced boundaries');
      assert(viewText.includes('平台硬约束') && viewText.includes('信任边界'), 'settings should show hard constraints and trust boundary');
      assert(viewText.includes('凭据只从服务器环境变量注入'), 'settings should show credential boundary');
      const runtimeValue = cleanText(await admin.locator('[data-admin-view="settings"] .setting-value.mono').first().innerText());
      const queueValue = cleanText(await admin.locator('[data-admin-view="settings"] .setting-value.mono').nth(1).innerText());
      assert(runtimeValue === 'API' && queueValue === 'inline', `settings should show runtime and queue from the server: runtime=${runtimeValue}, queue=${queueValue}`);
      assert((await admin.locator('[data-admin-view="settings"] input, [data-admin-view="settings"] select, [data-admin-view="settings"] textarea').count()) === 0, 'settings must not expose editable inputs');
      assert((await admin.locator('[data-admin-view="settings"] button', { hasText: '保存' }).count()) === 0, 'settings must not expose a save action');
      await shot(admin, 'admin-settings');
      await auditSurface(admin, 'admin', 'admin settings');
    });

    await step('admin command palette and keyboard shortcuts stay inside the console', async () => {
      await admin.keyboard.press('Control+K');
      const palette = admin.locator('.overlay.open .palette-panel[role="dialog"]');
      await palette.waitFor();
      await admin.waitForTimeout(100);
      const items = await palette.locator('.palette-item').allInnerTexts();
      for (const label of ['概览', '审批', '记忆', '审计', 'Bot 编队', '策略与运行时']) {
        assert(items.some((text) => text.includes(label)), `admin palette should include ${label}: ${JSON.stringify(items)}`);
      }
      assert(items.every((text) => !/(对话|聊天|返回)/u.test(text)), `admin palette must not offer chat actions: ${JSON.stringify(items)}`);
      await palette.locator('.palette-search input').fill('审计');
      await admin.keyboard.press('Enter');
      await admin.waitForFunction(() => document.querySelector('.overlay.open') === null, null, { timeout: 8_000 });
      await waitAdminLoaded(admin, 'audit');
      await admin.keyboard.press('Control+3');
      await waitAdminLoaded(admin, 'memory');
      await admin.keyboard.press('Control+1');
      await waitAdminLoaded(admin, 'overview');
      assert(new URL(admin.url()).pathname === '/admin', 'keyboard navigation must stay on /admin');
      await auditSurface(admin, 'admin', 'admin keyboard navigation');
    });

    await step('dark theme applies to admin, persists across reload, and applies to chat', async () => {
      const themeButton = admin.locator('.admin-side button[aria-label="切换深浅外观"]');
      await themeButton.click();
      await admin.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5_000 });
      await admin.waitForTimeout(250);
      await shot(admin, 'admin-dark');
      await admin.reload({ waitUntil: 'domcontentloaded' });
      await admin.locator('.admin-shell').waitFor({ timeout: 20_000 });
      await waitAdminLoaded(admin, 'overview');
      assert((await admin.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'dark theme should persist across reload');
      await admin.locator('.admin-side button[aria-label="切换深浅外观"]').click();
      await admin.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5_000 });

      await chat.bringToFront();
      await chat.locator('.chat-sidebar button[aria-label="切换深浅外观"]').click();
      await chat.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5_000 });
      await chat.waitForTimeout(250);
      await shot(chat, 'chat-dark');
      await chat.locator('.chat-sidebar button[aria-label="切换深浅外观"]').click();
      await chat.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5_000 });
    });
  } else {
    await step('all admin views load real data with no cross-surface entry', async () => {
      primaryPage = admin;
      const views = ['approvals', 'memory', 'audit', 'bots', 'settings', 'overview'];
      for (const view of views) {
        await adminNav(admin, view);
        assert((await admin.locator('h1.page-title').count()) === 1, `admin ${view}: page heading missing`);
        await assertNoOverflow(admin, `admin ${view} desktop`);
        await auditSurface(admin, 'admin', `admin ${view}`);
        await shot(admin, `admin-${view}`);
      }
      const overviewText = cleanText(await admin.locator('[data-admin-view="overview"]').innerText());
      assert(overviewText.includes('运营概览') && overviewText.includes('系统状态'), 'overview should show the operational summary');
      assert((await admin.locator('.ov-pending-card').count()) === 0 || (await admin.locator('.ov-pending-card').first().locator('button', { hasText: '查看工单' }).count()) === 1, 'pending approvals should only offer the in-console ticket view');
    });

    await step('dark theme toggle on admin is read-only and reversible', async () => {
      const themeButton = admin.locator('.admin-side button[aria-label="切换深浅外观"]');
      const before = await admin.evaluate(() => document.documentElement.dataset.theme);
      await themeButton.click();
      await admin.waitForFunction((previous) => document.documentElement.dataset.theme !== previous, before, { timeout: 5_000 });
      await admin.waitForTimeout(250);
      await shot(admin, 'admin-dark');
      await themeButton.click();
      await admin.waitForFunction((previous) => document.documentElement.dataset.theme === previous, before, { timeout: 5_000 });
    });
  }

  // -------------------------------------------------------------------------
  // 4. Mobile layout: chat drawer, admin drawer, no horizontal overflow
  // -------------------------------------------------------------------------
  await step('mobile 390px: chat drawer and layout have no horizontal overflow', async () => {
    const mobile = await context.newPage();
    mobile.setDefaultTimeout(20_000);
    mobileErrors.push(...trackConsole(mobile, 'mobile'));
    await mobile.setViewportSize({ width: 390, height: 844 });
    await mobile.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    await mobile.locator('.chat-app').waitFor({ timeout: 20_000 });
    await mobile.waitForFunction(
      () => !document.querySelector('.typing-row') && !document.querySelector('.chat-scroll .loading-state'),
      null,
      { timeout: 20_000 },
    );
    await mobile.waitForTimeout(350);
    await assertNoOverflow(mobile, 'mobile chat');
    await mobile.locator('.chat-menu-btn').click();
    await mobile.locator('.chat-app.nav-open').waitFor();
    await mobile.waitForTimeout(350);
    const sidebarBox = await mobile.locator('.chat-sidebar').boundingBox();
    assert(sidebarBox !== null && sidebarBox.x >= -1 && sidebarBox.width > 200, `mobile chat drawer should be visible: ${JSON.stringify(sidebarBox)}`);
    await assertNoOverflow(mobile, 'mobile chat drawer');
    await shot(mobile, 'mobile-chat-drawer');
    await mobile.mouse.click(370, 420);
    await mobile.waitForFunction(() => document.querySelector('.chat-app.nav-open') === null, null, { timeout: 5_000 });
    await mobile.waitForTimeout(250);
    await shot(mobile, 'mobile-chat');
    await assertNoCrossAnchors(mobile, 'chat', 'mobile chat');
    await mobile.close();
  });

  await step('mobile 390px: every admin view fits and the drawer navigates', async () => {
    const mobile = await context.newPage();
    mobile.setDefaultTimeout(20_000);
    mobileErrors.push(...trackConsole(mobile, 'mobile'));
    await mobile.setViewportSize({ width: 390, height: 844 });
    await mobile.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await mobile.locator('.admin-shell').waitFor({ timeout: 20_000 });
    const views = ['overview', 'approvals', 'memory', 'audit', 'bots', 'settings'];
    for (const view of views) {
      if (view !== 'overview') {
        await mobile.locator('.admin-menu-btn').click();
        await mobile.locator('.admin-shell.nav-open').waitFor();
        await mobile.waitForTimeout(350);
        if (view === 'approvals') await shot(mobile, 'mobile-admin-drawer');
        await mobile.locator(`[data-admin-nav="${view}"]`).click();
      }
      await mobile.locator(`[data-admin-view="${view}"]`).waitFor({ timeout: 15_000 });
      await mobile.waitForFunction(() => document.querySelector('[data-admin-view] .loading-state') === null, null, { timeout: 20_000 });
      await mobile.waitForTimeout(350);
      await assertNoOverflow(mobile, `mobile admin ${view}`);
      await assertNoCrossAnchors(mobile, 'admin', `mobile admin ${view}`);
      if (view !== 'overview') await shot(mobile, `mobile-admin-${view}`);
    }
    await mobile.close();
  });

  // -------------------------------------------------------------------------
  // 5. Unauthorized handling, logout, console errors
  // -------------------------------------------------------------------------
  await step('invalid stored session is cleared by a 401 and returns to login', async () => {
    const expiredContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const expiredPage = await expiredContext.newPage();
    expiredPage.setDefaultTimeout(20_000);
    const unexpected = [];
    expiredPage.on('pageerror', (error) => unexpected.push(`pageerror: ${error.message}`));
    await expiredPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await expiredPage.locator('.login-card').waitFor();
    await expiredPage.evaluate(() => {
      localStorage.setItem('agent-platform-token', 'invalid-e2e-token');
      localStorage.setItem('agent-platform-user', 'owner');
    });
    await expiredPage.reload({ waitUntil: 'domcontentloaded' });
    await expiredPage.locator('.login-card').waitFor({ timeout: 20_000 });
    assert((await expiredPage.locator('.login-title').innerText()).includes('登录管理后台'), 'expired session should return to the admin login screen');
    assert((await expiredPage.locator('.admin-shell').count()) === 0, 'expired session must not keep the admin console visible');
    const tokenAfter = await expiredPage.evaluate(() => localStorage.getItem('agent-platform-token'));
    assert(tokenAfter === null, '401 should clear the stored token');
    assert(unexpected.length === 0, `expired session pageerror(s): ${JSON.stringify(unexpected)}`);
    await shot(expiredPage, 'admin-expired-session');
    await expiredContext.close();
  });

  await step('logout clears the shared session on both entry points', async () => {
    primaryPage = admin;
    await admin.bringToFront();
    await admin.locator('.admin-side button[aria-label="退出登录"]').click();
    await admin.locator('.login-card').waitFor({ timeout: 10_000 });
    assert((await admin.locator('.login-title').innerText()).includes('登录管理后台'), 'admin logout should return to admin login');
    assert((await admin.evaluate(() => localStorage.getItem('agent-platform-token'))) === null, 'logout should clear the stored token');
    await chat.bringToFront();
    await chat.reload({ waitUntil: 'domcontentloaded' });
    await chat.locator('.login-card').waitFor({ timeout: 10_000 });
    assert((await chat.locator('.login-title').innerText()).includes('回到你的第二自我'), 'chat should be logged out after admin logout');
    await chat.waitForTimeout(250);
    await shot(chat, 'chat-after-logout');
    await assertNoCrossAnchors(chat, 'chat', 'chat after logout');
  });

  await step('no unexpected console or page errors on either surface', async () => {
    assert(chatErrors.length === 0, `chat console/page errors: ${JSON.stringify(chatErrors)}`);
    assert(adminErrors.length === 0, `admin console/page errors: ${JSON.stringify(adminErrors)}`);
    assert(mobileErrors.length === 0, `mobile console/page errors: ${JSON.stringify(mobileErrors)}`);
  });

  await context.close();
  await browser.close();

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} steps passed.`);
  if (failed.length > 0) {
    console.log('Failed steps:');
    for (const result of failed) console.log(`  - ${result.name}: ${result.error}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
