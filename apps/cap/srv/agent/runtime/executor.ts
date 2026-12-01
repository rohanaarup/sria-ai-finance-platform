/**
 * Bounded Step Executor (G2-05).
 *
 * Executes ONE validated step attempt at a time with:
 *  - Idempotency lookup (in-memory + persisted AgentSteps across retries, replans, restarts)
 *  - Server-side tool-call budget check
 *  - Per-call AbortController bound to toolTimeoutMs, run wall-clock deadline, and user cancel signal
 *  - Deterministic error classification (transient/timeout vs permanent auth/validation)
 *  - Digest-only output extraction (never persists raw SAP rows)
 */
import type { PlanStep } from '@sria/contracts';
import type { ToolRegistry, ExecutionContext } from '../../ai/tool-registry.ts';
import { loadConfig } from '../../lib/config/app-config.ts';
import { BudgetTracker } from './budgets.ts';
import { IdempotencyStore, computeIdempotencyKey } from './idempotency.ts';
import { extractAllowlistedDigest } from '../tools/manifest.ts';
import { PolicyDecisionPoint, getPolicyDecisionPoint } from '../policy/decision-point.ts';
import { ApprovalService, getApprovalService } from '../approvals/approval-service.ts';

export type ToolErrorClass =
  | 'ABORTED'
  | 'TOOL_TIMEOUT'
  | 'TRANSIENT'
  | 'AUTHZ_DENIED'
  | 'VALIDATION_ERROR'
  | 'UNRECOVERABLE';

export interface StepAttemptResult {
  status: 'SUCCESS' | 'FAILED' | 'CANCELLED';
  idempotencyKey: string;
  fromIdempotencyCache: boolean;
  result?: unknown;
  outputDigest: Record<string, unknown> | null;
  durationMs: number;
  errorClass?: ToolErrorClass;
  errorCode?: string;
  errorMessage?: string;
  retryable: boolean;
}

export function classifyToolError(err: unknown, abortedByUser: boolean, abortedByTimeout: boolean): {
  errorClass: ToolErrorClass;
  errorCode: string;
  message: string;
} {
  if (abortedByUser) {
    return { errorClass: 'ABORTED', errorCode: 'CANCELLED', message: 'Step cancelled by user.' };
  }
  if (abortedByTimeout) {
    return {
      errorClass: 'TOOL_TIMEOUT',
      errorCode: 'TOOL_TIMEOUT',
      message: err instanceof Error && err.message ? err.message : 'Tool execution timed out.'
    };
  }
  const e = err as { code?: string; name?: string; message?: string } | undefined;
  const code = String(e?.code ?? '').toUpperCase();
  const name = String(e?.name ?? '');
  const msg = String(e?.message ?? 'Tool execution failed.');

  if (code === 'ABORTED' || name === 'AbortError') {
    return { errorClass: 'ABORTED', errorCode: 'ABORTED', message: msg };
  }
  if (code === 'TIMEOUT' || code === 'TOOL_TIMEOUT' || code === 'ETIMEDOUT' || /timed?\s*out/i.test(msg)) {
    return { errorClass: 'TOOL_TIMEOUT', errorCode: 'TOOL_TIMEOUT', message: msg };
  }
  if (
    code === 'THROTTLED' ||
    code === 'RATE_LIMITED' ||
    code === 'UNAVAILABLE' ||
    code === 'SOURCE_UNAVAILABLE' ||
    code === 'SERVER_ERROR' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    /\b(429|502|503|504|transient|temporar)/i.test(msg)
  ) {
    return { errorClass: 'TRANSIENT', errorCode: code || 'TRANSIENT_ERROR', message: msg };
  }
  if (
    code === 'AUTH' ||
    code === 'ACCESS_DENIED' ||
    code === 'AUTHZ_DENIED' ||
    /\b(401|403|unauthorized|forbidden|not permitted|permission)\b/i.test(msg)
  ) {
    return { errorClass: 'AUTHZ_DENIED', errorCode: code || 'AUTHZ_DENIED', message: msg };
  }
  if (
    name === 'ZodError' ||
    name === 'DataQualityError' ||
    name === 'MetricNotExecutableError' ||
    code === 'BAD_QUERY' ||
    code === 'BOUNDS' ||
    code === 'METRIC_NOT_EXECUTABLE' ||
    code === 'TRUNCATION_REFUSED' ||
    code === 'BAD_SOURCE_DATA' ||
    /Disallowed tool|invalid|validation/i.test(msg)
  ) {
    return { errorClass: 'VALIDATION_ERROR', errorCode: code || 'VALIDATION_ERROR', message: msg };
  }
  return { errorClass: 'UNRECOVERABLE', errorCode: code || 'TOOL_ERROR', message: msg };
}

export function backoffDelayMs(attempt: number, baseMs = 150, maxMs = 2000, random: () => number = Math.random): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = Math.floor(random() * exp * 0.4);
  return Math.min(maxMs, exp + jitter);
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('Aborted'), { code: 'ABORTED' }));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { code: 'ABORTED' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class StepExecutor {
  private readonly _registry: ToolRegistry;
  private readonly _idempotency: IdempotencyStore;
  private readonly _pdp: PolicyDecisionPoint;
  private readonly _approvals: ApprovalService;

  constructor(
    registry: ToolRegistry,
    idempotency = new IdempotencyStore(),
    pdp = getPolicyDecisionPoint(),
    approvals = getApprovalService()
  ) {
    this._registry = registry;
    this._idempotency = idempotency;
    this._pdp = pdp;
    this._approvals = approvals;
  }

  get idempotencyStore(): IdempotencyStore {
    return this._idempotency;
  }

  async executeAttempt(params: {
    runId: string;
    step: PlanStep;
    ctx: ExecutionContext;
    budgets: BudgetTracker;
    runSignal?: AbortSignal;
    nowMs?: number;
  }): Promise<StepAttemptResult> {
    const { runId, step, ctx, budgets, runSignal, nowMs } = params;
    const toolDef = this._registry.get(step.tool);
    const idempotencyMode = toolDef?.idempotency ?? 'pure';
    const isPure = idempotencyMode === 'pure';
    const idempotencyKey = computeIdempotencyKey(runId, step.stepId, step.tool, step.args);

    if (runSignal?.aborted) {
      return {
        status: 'CANCELLED',
        idempotencyKey,
        fromIdempotencyCache: false,
        outputDigest: null,
        durationMs: 0,
        errorClass: 'ABORTED',
        errorCode: 'CANCELLED',
        errorMessage: 'Run was cancelled.',
        retryable: false
      };
    }

    // 0. Policy Decision Point & Cryptographic Approval Binding Guard (G2-08.1 .. G2-08.4)
    const cfg = loadConfig();
    if (cfg.policyEngine) {
      const stepPolicy = this._pdp.evaluateStep(step, toolDef, {
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        userRoles: ctx.userRoles,
        runId
      });
      await this._pdp.auditDecisions([stepPolicy.record], {
        organizationId: ctx.organizationId,
        userId: ctx.userId
      });

      if (stepPolicy.decision === 'DENY') {
        return {
          status: 'FAILED',
          idempotencyKey,
          fromIdempotencyCache: false,
          outputDigest: null,
          durationMs: 0,
          errorClass:
            stepPolicy.reasonCode === 'DENY_ROLE_INSUFFICIENT' ||
            stepPolicy.reasonCode === 'DENY_ENTITY_UNAUTHORIZED'
              ? 'AUTHZ_DENIED'
              : 'UNRECOVERABLE',
          errorCode: stepPolicy.reasonCode,
          errorMessage: stepPolicy.reason,
          retryable: false
        };
      }

      if (stepPolicy.decision === 'REQUIRE_APPROVAL') {
        const verified = await this._approvals.verifyForExecution({
          tenantId: ctx.organizationId,
          runId,
          stepId: step.stepId,
          tool: step.tool,
          args: step.args,
          requesterId: ctx.userId,
          nowMs
        });
        if (!verified.valid) {
          return {
            status: 'FAILED',
            idempotencyKey,
            fromIdempotencyCache: false,
            outputDigest: null,
            durationMs: 0,
            errorClass: 'UNRECOVERABLE',
            errorCode: 'APPROVAL_REQUIRED',
            errorMessage: `[${verified.check.reasonCode}] ${verified.check.reason}`,
            retryable: false
          };
        }
      }
    }

    // 1. Idempotency cache check (no budget or provider call if already completed)
    if (idempotencyMode !== 'unsafe') {
      const hit = await this._idempotency.lookup(runId, step.stepId, step.tool, step.args, isPure);
      if (hit) {
        // Cached records already hold the allowlisted digest (never raw rows); avoid re-running raw-shape formatters on digests.
        const digest =
          toolDef && !toolDef.output.safeParse(hit.result).success && hit.result && typeof hit.result === 'object'
            ? (hit.result as Record<string, unknown>)
            : this._buildDigest(toolDef, hit.result);
        return {
          status: 'SUCCESS',
          idempotencyKey: hit.idempotencyKey,
          fromIdempotencyCache: true,
          result: hit.result,
          outputDigest: digest,
          durationMs: 0,
          retryable: false
        };
      }
    }

    // 2. Enforce tool-call and wall-clock budgets before execution
    budgets.consumeToolCall();

    const started = Date.now();
    const effectiveLimit = Math.min(
      budgets.limits.toolTimeoutMs,
      toolDef?.timeoutMs ?? budgets.limits.toolTimeoutMs
    );
    const toolTimeoutMs = Math.max(
      50,
      Math.min(effectiveLimit, Math.max(50, budgets.remainingWallMs()))
    );
    const timeoutCtl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutCtl.abort(new Error(`Tool "${step.tool}" timed out after ${toolTimeoutMs}ms.`));
    }, toolTimeoutMs);

    const combinedSignal = runSignal
      ? AbortSignal.any([runSignal, timeoutCtl.signal])
      : timeoutCtl.signal;

    const stepCtx: ExecutionContext = {
      ...ctx,
      signal: combinedSignal
    };

    try {
      // Race tool execution against abort signal so even non-cooperative tools abort at timeout/cancel.
      const result = await new Promise<unknown>((resolve, reject) => {
        if (combinedSignal.aborted) {
          reject(combinedSignal.reason ?? new Error('Aborted'));
          return;
        }
        const onAbort = () => reject(combinedSignal.reason ?? new Error('Aborted'));
        combinedSignal.addEventListener('abort', onAbort, { once: true });
        this._registry
          .execute(step.tool, step.args, stepCtx)
          .then(
            (val) => {
              combinedSignal.removeEventListener('abort', onAbort);
              resolve(val);
            },
            (err) => {
              combinedSignal.removeEventListener('abort', onAbort);
              reject(err);
            }
          );
      });

      const durationMs = Math.max(0, Date.now() - started);
      const digest = this._buildDigest(toolDef, result);
      if (idempotencyMode !== 'unsafe') {
        // Persist digest (never raw SAP ledger rows) in idempotency store
        this._idempotency.record(runId, step.stepId, step.tool, step.args, digest, durationMs, isPure);
      }

      return {
        status: 'SUCCESS',
        idempotencyKey,
        fromIdempotencyCache: false,
        result,
        outputDigest: digest,
        durationMs,
        retryable: false
      };
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - started);
      const abortedByUser = Boolean(runSignal?.aborted);
      const classified = classifyToolError(err, abortedByUser, !abortedByUser && timedOut);
      const retryAllowedByManifest =
        toolDef?.retry ? toolDef.retry.on.includes(classified.errorClass as any) : true;
      const retryable =
        idempotencyMode !== 'unsafe' &&
        retryAllowedByManifest &&
        (classified.errorClass === 'TOOL_TIMEOUT' || classified.errorClass === 'TRANSIENT');

      return {
        status: classified.errorClass === 'ABORTED' ? 'CANCELLED' : 'FAILED',
        idempotencyKey,
        fromIdempotencyCache: false,
        outputDigest: null,
        durationMs,
        errorClass: classified.errorClass,
        errorCode: classified.errorCode,
        errorMessage: classified.message,
        retryable
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private _buildDigest(toolDef: ReturnType<ToolRegistry['get']>, result: unknown): Record<string, unknown> {
    if (toolDef) {
      return extractAllowlistedDigest(toolDef, result);
    }
    if (result && typeof result === 'object' && !Array.isArray(result)) {
      return result as Record<string, unknown>;
    }
    return { value: result };
  }
}

