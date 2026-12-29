import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '@agent-platform/shared';

function secureEqual(actual: string | undefined, expected: string): boolean {
  if (actual === undefined) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function requireInternal(expected: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const header = req.header('x-internal-token');
    if (!secureEqual(header, expected)) {
      next(new ApiError('UNAUTHORIZED', 'Valid X-Internal-Token is required'));
      return;
    }
    next();
  };
}

export function requireMainToken(expected: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const header = req.header('x-main-token');
    if (!secureEqual(header, expected)) {
      next(new ApiError('FORBIDDEN_ACTOR', 'Only Main may write memory'));
      return;
    }
    next();
  };
}
