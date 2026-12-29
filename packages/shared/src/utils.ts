import { createHash, randomBytes } from 'node:crypto';
import { customAlphabet } from 'nanoid';

const idAlphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
const makeId = customAlphabet(idAlphabet, 18);

export function newId(prefix: string): string {
  return `${prefix}_${makeId()}`;
}

export function newTraceId(): string {
  return `tr_${makeId()}`;
}

function normalizeForHash(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => normalizeForHash(item));
  const record = value as Record<string, unknown>;
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const item = record[key];
    if (item !== undefined) normalized[key] = normalizeForHash(item);
  }
  return normalized;
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(normalizeForHash(value));
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

export function hashToolArgs(args: unknown): string {
  return sha256Hex(stableStringify(args));
}

export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const char of text) {
    tokens += /[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u.test(char) ? 1 : 0.25;
  }
  return Math.ceil(tokens);
}

export function truncateToTokens(
  text: string,
  maxTokens: number,
): { text: string; truncated: boolean } {
  if (estimateTokens(text) <= maxTokens) return { text, truncated: false };
  const suffix = '\n…[truncated]';
  const budget = Math.max(0, maxTokens - estimateTokens(suffix));
  let used = 0;
  let output = '';
  for (const char of text) {
    const cost = /[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u.test(char) ? 1 : 0.25;
    if (used + cost > budget) break;
    used += cost;
    output += char;
  }
  return { text: output + suffix, truncated: true };
}

const stopWords = new Set([
  '的', '了', '和', '是', '我', '你', '他', '她', '在', '有', '就', '不', '都', '也', '很', '还',
  '吗', '呢', '啊', '请', '帮', '给', '把', '被', '让', '与', '及', '或', '一个', '这个', '那个',
  'the', 'a', 'an', 'of', 'to', 'and', 'or', 'is', 'are', 'in', 'on', 'for',
]);

export function extractKeywords(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return [];
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
  const keywords: string[] = [];
  const seen = new Set<string>();
  for (const part of segmenter.segment(normalized)) {
    if (!part.isWordLike) continue;
    const token = part.segment.trim();
    if (token.length === 0 || stopWords.has(token)) continue;
    if (/^\d+$/u.test(token) && token.length < 2) continue;
    if (!seen.has(token)) {
      seen.add(token);
      keywords.push(token);
    }
    if (keywords.length >= 12) break;
  }
  return keywords;
}

const sensitiveKeyPattern = /pass(word|wd)?|secret|token|authorization|cookie|card|cvv|验证码|密码/i;

export function redactSensitive(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item));
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    result[key] = sensitiveKeyPattern.test(key) ? '***' : redactSensitive(item);
  }
  return result;
}

export function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function optionalEnv(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const value = env[name];
  return value === undefined || value.trim() === '' ? fallback : value;
}

export function intEnv(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min?: number,
  max?: number,
): number {
  const raw = env[name];
  const parsed = raw === undefined || raw.trim() === '' ? fallback : Number.parseInt(raw, 10);
  const value = Number.isFinite(parsed) ? parsed : fallback;
  if (min !== undefined && value < min) return min;
  if (max !== undefined && value > max) return max;
  return value;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomNonce(): string {
  return randomBytes(16).toString('hex');
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
