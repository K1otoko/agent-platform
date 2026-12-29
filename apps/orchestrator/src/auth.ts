import { randomUUID, timingSafeEqual, scryptSync } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ApiError, verifyUserToken } from '@agent-platform/shared';

export function secureEqual(actual: string | undefined, expected: string): boolean {
  if (actual === undefined) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function verifyPassword(password: string, expectedPlain: string | undefined, expectedHash: string | undefined): boolean {
  if (expectedHash !== undefined && expectedHash.startsWith('scrypt$')) {
    const parts = expectedHash.split('$');
    if (parts.length < 3) return false;
    const salt = parts[1] ?? '';
    const expected = parts[2] ?? '';
    if (salt === '' || expected === '') return false;
    const computed = scryptSync(password, Buffer.from(salt, 'hex'), 32).toString('hex');
    return secureEqual(computed, expected);
  }
  if (expectedPlain !== undefined) return secureEqual(password, expectedPlain);
  return false;
}

export function hashPassword(password: string): string {
  const salt = Buffer.from(randomUUID().replace(/-/g, ''), 'hex');
  const hash = scryptSync(password, salt, 32).toString('hex');
  return `scrypt$${salt.toString('hex')}$${hash}$`;
}

export function requireInternal(expected: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!secureEqual(req.header('x-internal-token'), expected)) {
      next(new ApiError('UNAUTHORIZED', 'Valid X-Internal-Token is required'));
      return;
    }
    next();
  };
}

export function requireApprovalVerifyToken(expected: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!secureEqual(req.header('x-approval-verify-token'), expected)) {
      next(new ApiError('UNAUTHORIZED', 'Valid X-Approval-Verify-Token is required'));
      return;
    }
    next();
  };
}

export function requireUser(jwtSecret: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const header = req.header('authorization') ?? '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (token === '') throw new ApiError('UNAUTHORIZED', 'Bearer token is required');
      const { userId } = await verifyUserToken(token, jwtSecret);
      res.locals.userId = userId;
      next();
    } catch (error) {
      next(error instanceof ApiError ? error : new ApiError('UNAUTHORIZED', 'Invalid user token'));
    }
  };
}
