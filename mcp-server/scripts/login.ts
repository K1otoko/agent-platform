import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { chromium } from 'playwright';

const profileDir = path.resolve(process.env.BROWSER_PROFILE_DIR ?? './data/chrome-profile');
const startUrl = process.argv[2] ?? 'about:blank';
const context = await chromium.launchPersistentContext(profileDir, {
  headless: false,
  viewport: { width: 1280, height: 900 },
});
const page = await context.newPage();
await page.goto(startUrl);
console.log('已打开有头浏览器。请在该窗口中完成登录、扫码或验证码验证。');
console.log('完成后回到此终端按 Enter 关闭浏览器并保存 profile。');
const rl = readline.createInterface({ input, output });
await rl.question('');
rl.close();
await context.close();
