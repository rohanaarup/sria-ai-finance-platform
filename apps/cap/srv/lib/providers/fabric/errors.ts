/**
 * Typed errors for the Fabric adapter (G2-12). Same taxonomy as the S/4HANA adapter (RETRYABLE,
 * ThrottledError) so the data product and the agent recover from every source the same way.
 *
 * Messages are written by us. Driver / server error text is NEVER copied into an error: it can
 * contain host names, login names or object names. Only the classification survives.
 */
import { AdapterError } from '../adapter-contract.ts';
import { ThrottledError } from '../s4hana/errors.ts';

export { RETRYABLE, isRetryable, ThrottledError } from '../s4hana/errors.ts';

export type SqlErrorKind = 'AUTH' | 'TIMEOUT' | 'UNAVAILABLE' | 'THROTTLED' | 'NOT_FOUND' | 'BAD_QUERY' | 'SOURCE_ERROR';

/** Raised by a transport; converted to an AdapterError by `toAdapterError`. */
export class SqlTransportError extends Error {
  readonly kind: SqlErrorKind;
  readonly retryAfterMs?: number;
  constructor(kind: SqlErrorKind, message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'SqlTransportError';
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}

const MESSAGES: Record<SqlErrorKind, string> = {
  AUTH: 'Fabric rejected the connection\'s credentials or permissions. Check the application registration, its secret, the tenant settings that allow service principals, and its role on the workspace.',
  TIMEOUT: 'Fabric did not answer in time.',
  UNAVAILABLE: 'Fabric is temporarily unavailable.',
  THROTTLED: 'Fabric is throttling requests.',
  NOT_FOUND: 'The Fabric endpoint, database or gold view was not found, or the SQL driver is not installed. See docs/data/PLATFORM-CONNECTIVITY-RUNBOOK.md.',
  BAD_QUERY: 'Fabric rejected the query. A column or view in the gold contract may not exist in this lakehouse.',
  SOURCE_ERROR: 'Fabric reported an internal error.'
};

export function toAdapterError(e: unknown): AdapterError {
  if (e instanceof AdapterError) return e;
  if (e instanceof SqlTransportError) {
    if (e.kind === 'THROTTLED') return new ThrottledError(MESSAGES.THROTTLED, e.retryAfterMs);
    return new AdapterError(e.kind, MESSAGES[e.kind]);
  }
  return new AdapterError('SOURCE_ERROR', 'Unexpected failure while calling Fabric.');
}

/**
 * CANDIDATE classification of driver errors (SQL Server / Azure SQL family numbers and Node codes).
 * Fabric's engine may report different numbers: refine from the live evidence in
 * docs/data/FABRIC-FIELD-EVIDENCE.md. Unknown errors are SOURCE_ERROR (retryable, bounded).
 */
export function classifyDriverError(e: unknown): SqlTransportError {
  const err = e as { number?: unknown; code?: unknown; name?: unknown } | undefined;
  const num = typeof err?.number === 'number' ? err.number : undefined;
  const code = typeof err?.code === 'string' ? err.code : undefined;
  if (code === 'ETIMEOUT' || code === 'ESOCKETTIMEDOUT' || code === 'ETIMEDOUT') return new SqlTransportError('TIMEOUT', MESSAGES.TIMEOUT);
  if (code === 'ELOGIN' || num === 18456 || num === 18452) return new SqlTransportError('AUTH', MESSAGES.AUTH);
  if (num === 229 || num === 262) return new SqlTransportError('AUTH', MESSAGES.AUTH);        // permission denied
  if (num === 40501 || num === 10928 || num === 10929) return new SqlTransportError('THROTTLED', MESSAGES.THROTTLED);
  if (num === 40613 || num === 40197 || num === 40540 || code === 'ESOCKET' || code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'ENOTFOUND') return new SqlTransportError('UNAVAILABLE', MESSAGES.UNAVAILABLE);
  if (num === 208 || num === 4060) return new SqlTransportError('NOT_FOUND', MESSAGES.NOT_FOUND);
  if (num === 207 || num === 102 || num === 156) return new SqlTransportError('BAD_QUERY', MESSAGES.BAD_QUERY);
  return new SqlTransportError('SOURCE_ERROR', MESSAGES.SOURCE_ERROR);
}
