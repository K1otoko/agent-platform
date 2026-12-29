// Run inside the mcp-server container to verify both Playwright Chromium builds launch.
import { chromium } from 'playwright';

const headlessShell = await chromium.launch({ headless: true });
const page = await headlessShell.newPage();
await page.setContent('<title>agent-platform-browser-ok</title><h1>browser ok</h1>');
console.log(JSON.stringify({ channel: 'headless-shell', title: await page.title(), version: headlessShell.version() }));
await headlessShell.close();

const fullChrome = await chromium.launch({ headless: true, channel: 'chromium' });
const page2 = await fullChrome.newPage();
await page2.setContent('<title>agent-platform-chrome-ok</title><h1>chrome ok</h1>');
console.log(JSON.stringify({ channel: 'chromium', title: await page2.title(), version: fullChrome.version() }));
await fullChrome.close();
