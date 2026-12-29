import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import { ApiError } from './errors.js';

const encoder = new TextEncoder();
const ISSUER = 'agent-platform';
const AUDIENCE = 'agent-platform';

function key(secret: string): Uint8Array {
  if (secret.length < 16) throw new Error('Signing secret must be at least 16 characters');
  return encoder.encode(secret);
}

async function sign(
  claims: Record<string, unknown>,
  subject: string,
  secret: string,
  ttlSeconds: number,
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(subject)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key(secret));
}

async function verifyPayload(token: string, secret: string): Promise<Record<string, unknown>> {
  try {
    const verified = await jwtVerify(token, key(secret), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['HS256'],
    });
    return verified.payload as Record<string, unknown>;
  } catch {
    throw new ApiError('UNAUTHORIZED', 'Invalid or expired token');
  }
}

export async function signUserToken(
  userId: string,
  secret: string,
  ttlSeconds = 7 * 24 * 3600,
): Promise<string> {
  return sign({ kind: 'user', userId }, userId, secret, ttlSeconds);
}

export async function verifyUserToken(token: string, secret: string): Promise<{ userId: string }> {
  const payload = await verifyPayload(token, secret);
  if (payload.kind !== 'user' || typeof payload.userId !== 'string' || payload.userId.length === 0) {
    throw new ApiError('UNAUTHORIZED', 'Not a user token');
  }
  return { userId: payload.userId };
}

export interface WorkerCapability {
  kind: 'worker';
  runId: string;
  allowedTools: string[];
}

export async function signWorkerCapability(
  runId: string,
  allowedTools: string[],
  secret: string,
  ttlSeconds = 300,
): Promise<string> {
  return sign({ kind: 'worker', runId, allowedTools }, runId, secret, ttlSeconds);
}

export interface ExecutorCapability {
  kind: 'executor';
  approvalId?: string;
}

export async function signExecutorToken(
  secret: string,
  approvalId?: string,
  ttlSeconds = 120,
): Promise<string> {
  return sign(
    approvalId === undefined ? { kind: 'executor' } : { kind: 'executor', approvalId },
    'orchestrator',
    secret,
    ttlSeconds,
  );
}

const capabilitySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('worker'), runId: z.string().min(1), allowedTools: z.array(z.string()) }),
  z.object({ kind: z.literal('executor'), approvalId: z.string().optional() }),
]);

export type Capability = WorkerCapability | ExecutorCapability;

export async function verifyCapabilityToken(token: string, secret: string): Promise<Capability> {
  const payload = await verifyPayload(token, secret);
  const parsed = capabilitySchema.safeParse(payload);
  if (!parsed.success) throw new ApiError('UNAUTHORIZED', 'Invalid capability token');
  return parsed.data;
}

export async function signOpaqueToken(payload: Record<string, unknown>, secret: string, ttlSeconds: number): Promise<string> {
  return sign(payload, 'internal', secret, ttlSeconds);
}

export async function verifyOpaqueToken(token: string, secret: string): Promise<Record<string, unknown>> {
  return verifyPayload(token, secret);
}

export interface MainToolsCapability {
  kind: 'main-tools';
  userId: string;
  conversationId: string;
  traceId: string;
}

const mainToolsSchema = z.object({
  kind: z.literal('main-tools'),
  userId: z.string().min(1),
  conversationId: z.string().min(1),
  traceId: z.string().min(1),
});

export async function signMainToolsToken(
  userId: string,
  conversationId: string,
  traceId: string,
  secret: string,
  ttlSeconds = 1800,
): Promise<string> {
  return sign(
    { kind: 'main-tools', userId, conversationId, traceId },
    `${userId}:${conversationId}`,
    secret,
    ttlSeconds,
  );
}

export async function verifyMainToolsToken(token: string, secret: string): Promise<MainToolsCapability> {
  const payload = await verifyPayload(token, secret);
  const parsed = mainToolsSchema.safeParse(payload);
  if (!parsed.success) throw new ApiError('UNAUTHORIZED', 'Invalid main tools token');
  return parsed.data;
}
