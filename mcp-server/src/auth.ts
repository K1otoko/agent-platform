import type { Request } from 'express';
import { ApiError, verifyCapabilityToken, type Capability } from '@agent-platform/shared';

export type McpAuthContext =
  | { kind: 'worker'; runId: string; allowedTools: string[] }
  | { kind: 'executor'; approvalId?: string };

export async function authenticateRequest(req: Request, secret: string): Promise<McpAuthContext> {
  const header = req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (token === '') throw new ApiError('UNAUTHORIZED', 'Bearer capability token is required');
  const capability: Capability = await verifyCapabilityToken(token, secret);
  if (capability.kind === 'worker') {
    return { kind: 'worker', runId: capability.runId, allowedTools: capability.allowedTools };
  }
  const headerApprovalId = req.header('x-approval-id') ?? undefined;
  if (capability.approvalId !== undefined && headerApprovalId !== undefined && capability.approvalId !== headerApprovalId) {
    throw new ApiError('UNAUTHORIZED', 'x-approval-id does not match capability token');
  }
  const approvalId = capability.approvalId ?? headerApprovalId;
  return approvalId === undefined ? { kind: 'executor' } : { kind: 'executor', approvalId };
}
