import fs from 'node:fs/promises';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { ApiError, newId } from '@agent-platform/shared';
import type { FileTools } from './files.js';

export interface BrowserLaunchOptions {
  workDir: string;
  profileDir: string;
  concurrency: number;
  headless: boolean;
  allowPrivateNetwork: boolean;
}

export interface BrowserTools {
  open(sessionKey: string, args: { url: string }): Promise<Record<string, unknown>>;
  snapshot(sessionKey: string, args: { pageId?: string; format: 'png' | 'text' }): Promise<Record<string, unknown>>;
  click(sessionKey: string, args: { pageId?: string; selector?: string; description?: string }): Promise<Record<string, unknown>>;
  fill(sessionKey: string, args: { pageId?: string; selector: string; value: string }): Promise<Record<string, unknown>>;
  submit(sessionKey: string, args: { pageId?: string; selector: string; confirm: true }): Promise<Record<string, unknown>>;
  scroll(sessionKey: string, args: { pageId?: string; direction: 'up' | 'down'; pages?: number }): Promise<Record<string, unknown>>;
  close(sessionKey: string, args: { pageId?: string }): Promise<Record<string, unknown>>;
  shutdown(): Promise<void>;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) return true;
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) return isPrivateIpv4(ip);
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    return !net.isIPv4(mapped) || isPrivateIpv4(mapped);
  }
  // Outside global unicast (2000::/3) every IPv6 range is local, special-use or otherwise not
  // appropriate for outbound browser navigation. Within 2000::/3, reject transition ranges that
  // can embed IPv4 addresses and the documentation prefix.
  const [firstGroup = '', secondGroup = ''] = normalized.split(':');
  const first = Number.parseInt(firstGroup, 16);
  if (!Number.isFinite(first) || (first & 0xe000) !== 0x2000) return true;
  const second = Number.parseInt(secondGroup || '0', 16);
  if (first === 0x2001 && (second === 0x0000 || second === 0x0db8)) return true;
  if (first === 0x2002 || first === 0x3ffe) return true;
  return false;
}

export async function assertUrlAllowed(rawUrl: string, allowPrivateNetwork: boolean): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ApiError('VALIDATION_FAILED', 'Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ApiError('VALIDATION_FAILED', 'Only http and https URLs are allowed');
  }
  if (allowPrivateNetwork) return url;
  const hostname = url.hostname.replace(/^\[|\]$/gu, '').toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new ApiError('PATH_FORBIDDEN', 'Private or local network addresses are not allowed');
  }
  if (net.isIP(hostname) !== 0 && isPrivateIp(hostname)) {
    throw new ApiError('PATH_FORBIDDEN', 'Private or local network addresses are not allowed');
  }
  try {
    const addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    if (addresses.some((entry) => isPrivateIp(entry.address))) {
      throw new ApiError('PATH_FORBIDDEN', 'Hostname resolves to a private network address');
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // DNS failure is reported by the browser navigation itself.
  }
  return url;
}

class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiting.shift();
      if (next !== undefined) next();
    }
  }
}

class OperationTimeout extends Error {}

const PAGE_TIMEOUT_MS = 60_000;

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new OperationTimeout(`Page operation timed out after ${ms}ms`)), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class PlaywrightBrowserTools implements BrowserTools {
  private context: BrowserContext | undefined;
  private readonly semaphore: Semaphore;
  private readonly sessions = new Map<string, { pages: Map<string, Page>; current?: string; lastUsed: number }>();

  constructor(
    private readonly options: BrowserLaunchOptions,
    private readonly files: FileTools,
  ) {
    this.semaphore = new Semaphore(options.concurrency);
  }

  private async ensureContext(): Promise<BrowserContext> {
    if (this.context !== undefined) return this.context;
    const { chromium } = await import('playwright');
    await fs.mkdir(this.options.profileDir, { recursive: true });
    this.context = await chromium.launchPersistentContext(this.options.profileDir, {
      headless: this.options.headless,
      viewport: { width: 1280, height: 900 },
      acceptDownloads: false,
      timeout: PAGE_TIMEOUT_MS,
    });
    return this.context;
  }

  private session(sessionKey: string): { pages: Map<string, Page>; current?: string; lastUsed: number } {
    let session = this.sessions.get(sessionKey);
    if (session === undefined) {
      session = { pages: new Map(), lastUsed: Date.now() };
      this.sessions.set(sessionKey, session);
    }
    session.lastUsed = Date.now();
    return session;
  }

  private resolvePage(sessionKey: string, pageId?: string): { page: Page; pageId: string; close: () => Promise<void> } {
    if (pageId !== undefined) {
      for (const session of this.sessions.values()) {
        const page = session.pages.get(pageId);
        if (page !== undefined) {
          return {
            page,
            pageId,
            close: async () => {
              await page.close().catch(() => undefined);
              for (const candidate of this.sessions.values()) candidate.pages.delete(pageId);
            },
          };
        }
      }
      throw new ApiError('NOT_FOUND', `Page not found: ${pageId}`);
    }
    if (!sessionKey.startsWith('approval:')) {
      const session = this.sessions.get(sessionKey);
      const id = session?.current;
      if (id !== undefined && session?.pages.get(id) !== undefined) {
        return this.resolvePage(sessionKey, id);
      }
    }
    throw new ApiError('NOT_FOUND', 'No active page; call browser_open first or pass pageId');
  }

  private async timeoutEvidence(page: Page): Promise<void> {
    try {
      const target = this.files.screenshotPath();
      await fs.mkdir(path.dirname(target.absolute), { recursive: true });
      await page.screenshot({ path: target.absolute, timeout: 5000 });
    } catch {
      // Evidence capture must not mask the original timeout.
    }
  }

  private async runOnPage<T>(
    sessionKey: string,
    pageId: string | undefined,
    operation: (page: Page, pageId: string, close: () => Promise<void>) => Promise<T>,
  ): Promise<T> {
    return this.semaphore.run(async () => {
      const resolved = this.resolvePage(sessionKey, pageId);
      try {
        return await withTimeout(operation(resolved.page, resolved.pageId, resolved.close), PAGE_TIMEOUT_MS);
      } catch (error) {
        if (error instanceof OperationTimeout) {
          await this.timeoutEvidence(resolved.page);
          await resolved.close();
          throw new ApiError('TOOL_ERROR', 'Page operation timed out after 60s; page closed and screenshot saved');
        }
        if (error instanceof ApiError) throw error;
        throw new ApiError('TOOL_ERROR', error instanceof Error ? error.message : 'Browser operation failed');
      }
    });
  }

  async open(sessionKey: string, args: { url: string }): Promise<Record<string, unknown>> {
    const url = await assertUrlAllowed(args.url, this.options.allowPrivateNetwork);
    return this.semaphore.run(async () => {
      const context = await this.ensureContext();
      const page = await context.newPage();
      const pageId = newId('page');
      page.setDefaultTimeout(PAGE_TIMEOUT_MS);
      try {
        await withTimeout(page.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS }), PAGE_TIMEOUT_MS);
        const session = this.session(sessionKey);
        session.pages.set(pageId, page);
        session.current = pageId;
        while (session.pages.size > 3) {
          const oldest = session.pages.keys().next().value;
          if (oldest === undefined) break;
          const oldPage = session.pages.get(oldest);
          session.pages.delete(oldest);
          await oldPage?.close().catch(() => undefined);
        }
        if (this.sessions.size > 50) {
          const oldestKey = [...this.sessions.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]?.[0];
          if (oldestKey !== undefined && oldestKey !== sessionKey) {
            const old = this.sessions.get(oldestKey);
            this.sessions.delete(oldestKey);
            for (const oldPage of old?.pages.values() ?? []) await oldPage.close().catch(() => undefined);
          }
        }
        return { pageId, url: page.url(), title: await page.title() };
      } catch (error) {
        await page.close().catch(() => undefined);
        if (error instanceof ApiError) throw error;
        throw new ApiError('TOOL_ERROR', error instanceof Error ? error.message : 'browser_open failed');
      }
    });
  }

  async snapshot(sessionKey: string, args: { pageId?: string; format: 'png' | 'text' }): Promise<Record<string, unknown>> {
    return this.runOnPage(sessionKey, args.pageId, async (page, pageId) => {
      if (args.format === 'png') {
        const target = this.files.screenshotPath();
        await fs.mkdir(path.dirname(target.absolute), { recursive: true });
        await page.screenshot({ path: target.absolute, fullPage: false, timeout: PAGE_TIMEOUT_MS });
        return { pageId, format: 'png', path: target.absolute, mimeType: 'image/png' };
      }
      const text = await page.locator('body').innerText({ timeout: PAGE_TIMEOUT_MS });
      return { pageId, format: 'text', text: text.slice(0, 30_000), truncated: text.length > 30_000 };
    });
  }

  async click(sessionKey: string, args: { pageId?: string; selector?: string; description?: string }): Promise<Record<string, unknown>> {
    return this.runOnPage(sessionKey, args.pageId, async (page, pageId) => {
      if (args.selector !== undefined) {
        await page.locator(args.selector).first().click({ timeout: PAGE_TIMEOUT_MS });
      } else if (args.description !== undefined) {
        await page.getByText(args.description, { exact: false }).first().click({ timeout: PAGE_TIMEOUT_MS });
      } else {
        throw new ApiError('VALIDATION_FAILED', 'selector or description is required');
      }
      return { pageId, clicked: true };
    });
  }

  async fill(sessionKey: string, args: { pageId?: string; selector: string; value: string }): Promise<Record<string, unknown>> {
    return this.runOnPage(sessionKey, args.pageId, async (page, pageId) => {
      await page.locator(args.selector).first().fill(args.value, { timeout: PAGE_TIMEOUT_MS });
      return { pageId, filled: true };
    });
  }

  async submit(sessionKey: string, args: { pageId?: string; selector: string; confirm: true }): Promise<Record<string, unknown>> {
    return this.runOnPage(sessionKey, args.pageId, async (page, pageId) => {
      await page.locator(args.selector).first().evaluate((element) => {
        const form = element instanceof HTMLFormElement ? element : element.closest('form');
        if (form instanceof HTMLFormElement) form.requestSubmit();
        else if (element instanceof HTMLElement) element.click();
        else throw new Error('Element cannot be submitted');
      }, { timeout: PAGE_TIMEOUT_MS });
      await page.waitForTimeout(500);
      await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
      return { pageId, submitted: true, url: page.url(), title: await page.title() };
    });
  }

  async scroll(sessionKey: string, args: { pageId?: string; direction: 'up' | 'down'; pages?: number }): Promise<Record<string, unknown>> {
    return this.runOnPage(sessionKey, args.pageId, async (page, pageId) => {
      const pages = args.pages ?? 1;
      await page.evaluate(({ direction, pages: count }) => {
        window.scrollBy(0, (direction === 'down' ? 1 : -1) * window.innerHeight * count);
      }, { direction: args.direction, pages });
      return { pageId, scrolled: true, direction: args.direction, pages };
    });
  }

  async close(sessionKey: string, args: { pageId?: string }): Promise<Record<string, unknown>> {
    return this.runOnPage(sessionKey, args.pageId, async (_page, pageId, close) => {
      await close();
      return { pageId, closed: true };
    });
  }

  async shutdown(): Promise<void> {
    if (this.context !== undefined) {
      await this.context.close().catch(() => undefined);
      this.context = undefined;
    }
    this.sessions.clear();
  }
}
