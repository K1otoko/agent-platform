export const ERROR_HTTP_STATUS = {
  VALIDATION_FAILED: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN_ACTOR: 403,
  PATH_FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  APPROVAL_EXPIRED: 410,
  APPROVAL_NOT_PENDING: 409,
  APPROVAL_REQUIRED: 428,
  WORKER_LIMIT: 429,
  TOOL_ERROR: 500,
  INTERNAL_ERROR: 500,
  PROVIDER_ERROR: 502,
  MCP_UNAVAILABLE: 503,
  MEMORY_UNAVAILABLE: 503,
  WORKER_TIMEOUT: 504,
} as const;

export type ErrorCode = keyof typeof ERROR_HTTP_STATUS;

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status ?? ERROR_HTTP_STATUS[code];
    this.details = details;
  }
}

export interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
}

export function errorBody(code: ErrorCode, message: string, details?: unknown): ErrorBody {
  return details === undefined ? { error: { code, message } } : { error: { code, message, details } };
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof Error) return new ApiError('INTERNAL_ERROR', error.message);
  return new ApiError('INTERNAL_ERROR', 'Unknown error');
}
