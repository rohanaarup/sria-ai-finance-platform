/**
 * Governed Tool Registry v2 (G2-06, §11).
 *
 * Replaces the Phase 7 single-tool name map with a manifest-enforcing registry:
 *  - Every registered tool MUST pass full §11 manifest validation (missing field = startup failure)
 *  - Explicit denial of outward/unapproved tools (`share_dashboard`) until G2-08 approvals exist
 *  - Runtime enforcement of: caller role permissions, argument size/depth/prototype bounds,
 *    Zod input schema, per-tool AbortController timeout, Zod output schema, allowlisted digests,
 *    and metadata-only AuditEvents logging.
 */
import type { z } from 'zod';
import type { ToolManifestSummary } from '@sria/contracts';
import {
  assertValidManifest,
  extractAllowlistedDigest,
  formatDigestForModelContext,
  summarizeManifest,
  validateToolArguments,
  type ToolManifest
} from '../agent/tools/manifest.ts';

export interface ExecutionContext {
  organizationId: string;
  userId: string;
  userRoles: string[];
  destinationName?: string;
  /** Per-run reuse of data-product results keyed by query hash (memory only). */
  runCache?: Map<string, any>;
  /** Cancellation for in-flight execution. */
  signal?: AbortSignal;
  /** Optional open dashboard context for follow-ups (`modify_dashboard`). */
  currentSpec?: unknown;
  /** Optional runId when invoked inside RunEngine (`get_run_status` / audit linkage). */
  runId?: string;
}

/**
 * Compatibility facade preserving `paramSchema` and `description` getters while
 * guaranteeing the full §11 `ToolManifest` contract.
 */
export type RegisteredTool<TParams = unknown, TResult = unknown> = ToolManifest<TParams, TResult> & {
  readonly description: string;
  readonly paramSchema: z.ZodType<TParams>;
};

export type ToolAuditSink = (entry: {
  organizationId: string;
  userId: string;
  action: string;
  targetId: string;
  details: Record<string, unknown>;
}) => Promise<void> | void;

const PERMANENTLY_BLOCKED_TOOLS = new Set([
  'send_email',
  'post_webhook',
  'external_export',
  'sap_write_back',
  'post_journal_entry',
  'post_accounting_document',
  'write_sap_ledger',
  'update_ledger',
  'delete_ledger',
  'modify_erp'
]);

const WRITE_BACK_NAME_RE = /^(?:post|write|update|patch|insert|book|reverse)_|(?:_sap_|sap_write|sap_ledger|_ledger$|_erp$)/i;

export class ToolAuthorizationError extends Error {
  readonly code = 'AUTHZ_DENIED';
  constructor(message: string) {
    super(message);
    this.name = 'ToolAuthorizationError';
  }
}

export class ToolRegistry {
  private readonly _tools = new Map<string, RegisteredTool<any, any>>();
  private readonly _auditSink?: ToolAuditSink;

  constructor(opts: { auditSink?: ToolAuditSink } = {}) {
    this._auditSink = opts.auditSink;
  }

  register<TParams, TResult>(manifest: ToolManifest<TParams, TResult>): this {
    assertValidManifest(manifest);

    if (PERMANENTLY_BLOCKED_TOOLS.has(manifest.name) || WRITE_BACK_NAME_RE.test(manifest.name)) {
      throw new Error(
        `[ToolRegistry] Tool "${manifest.name}" is prohibited by Phase 2 policy (no SAP write-back or unapproved external egress).`
      );
    }
    if (this._tools.has(manifest.name)) {
      throw new Error(`[ToolRegistry] Tool "${manifest.name}" is already registered.`);
    }

    const wrapped: RegisteredTool<TParams, TResult> = {
      ...manifest,
      get description() {
        return manifest.purpose;
      },
      get paramSchema() {
        return manifest.input;
      }
    };

    this._tools.set(manifest.name, wrapped);
    return this;
  }

  get<TParams = unknown, TResult = unknown>(name: string): RegisteredTool<TParams, TResult> | undefined {
    return this._tools.get(name);
  }

  has(name: string): boolean {
    return this._tools.has(name);
  }

  listToolNames(): string[] {
    return Array.from(this._tools.keys());
  }

  listManifests(): ToolManifestSummary[] {
    return Array.from(this._tools.values()).map((t) => summarizeManifest(t));
  }

  describeForModel(): Array<{
    name: string;
    version: string;
    family: string;
    priority: string;
    purpose: string;
    idempotency: string;
    risk: string;
    digestFields: string[];
  }> {
    return Array.from(this._tools.values()).map((t) => ({
      name: t.name,
      version: t.version,
      family: t.family,
      priority: t.priority,
      purpose: t.purpose,
      idempotency: t.idempotency,
      risk: t.risk,
      digestFields: [...t.digestFields]
    }));
  }

  getDigest(name: string, result: unknown, allowedIdentifiers?: readonly string[]): Record<string, unknown> {
    const tool = this._tools.get(name);
    if (!tool) {
      throw new Error(`[ToolRegistry] Unknown tool "${name}".`);
    }
    return extractAllowlistedDigest(tool, result, allowedIdentifiers);
  }

  formatDigestForModel(name: string, result: unknown, allowedIdentifiers?: readonly string[]): string {
    const tool = this._tools.get(name);
    if (!tool) {
      throw new Error(`[ToolRegistry] Unknown tool "${name}".`);
    }
    return formatDigestForModelContext(tool, result, allowedIdentifiers);
  }

  /**
   * Executes a manifest-governed tool cleanly:
   *  1. Verify tool exists
   *  2. Enforce server-side caller identity & per-tool role permissions
   *  3. Enforce argument size/depth/prototype bounds + Zod input validation
   *  4. Run under bounded timeout + combined AbortSignal
   *  5. Validate output against tool's Zod output schema
   *  6. Emit metadata-only audit event if sink configured
   */
  async execute(name: string, rawParams: unknown, ctx: ExecutionContext): Promise<unknown> {
    const tool = this._tools.get(name);
    if (!tool) {
      throw new Error(`[ToolRegistry] Disallowed tool "${name}". Tool is not in approved registry.`);
    }

    if (!ctx?.organizationId?.trim() || !ctx?.userId?.trim()) {
      throw new ToolAuthorizationError(`[${tool.name}] Missing verified tenant or user context.`);
    }

    const hasPerm = ctx.userRoles?.some(
      (r) => tool.permissions.includes(r as any) || r === 'TenantAdmin'
    );
    if (!hasPerm) {
      throw new ToolAuthorizationError(
        `[${tool.name}] Access denied: requires one of [${tool.permissions.join(', ')}].`
      );
    }

    const parsedParams = validateToolArguments(tool, rawParams);

    const timeoutCtl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutCtl.abort(Object.assign(new Error(`Tool "${tool.name}" timed out after ${tool.timeoutMs}ms.`), { code: 'TOOL_TIMEOUT' }));
    }, tool.timeoutMs);

    const combinedSignal = ctx.signal
      ? AbortSignal.any([ctx.signal, timeoutCtl.signal])
      : timeoutCtl.signal;

    const toolCtx: ExecutionContext = { ...ctx, signal: combinedSignal };

    try {
      const rawOut = await new Promise<unknown>((resolve, reject) => {
        if (combinedSignal.aborted) {
          reject(combinedSignal.reason ?? Object.assign(new Error('Aborted'), { code: 'ABORTED' }));
          return;
        }
        const onAbort = () =>
          reject(
            timedOut
              ? Object.assign(new Error(`Tool "${tool.name}" timed out after ${tool.timeoutMs}ms.`), { code: 'TOOL_TIMEOUT' })
              : (combinedSignal.reason ?? Object.assign(new Error('Aborted'), { code: 'ABORTED' }))
          );
        combinedSignal.addEventListener('abort', onAbort, { once: true });

        Promise.resolve()
          .then(() => tool.execute(parsedParams, toolCtx, combinedSignal))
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

      const outCheck = tool.output.safeParse(rawOut);
      if (!outCheck.success) {
        const msg = outCheck.error.issues.map((i) => `${i.path.join('.') || 'output'}: ${i.message}`).join('; ');
        throw new Error(`[${tool.name}] Output contract violation: ${msg}`);
      }

      if (this._auditSink) {
        const digest = extractAllowlistedDigest(tool, outCheck.data);
        const auditDetails: Record<string, unknown> = { tool: tool.name, version: tool.version };
        for (const f of tool.audit.fields) {
          if (f in digest) auditDetails[f] = digest[f];
          else if (parsedParams && typeof parsedParams === 'object' && f in (parsedParams as Record<string, unknown>)) {
            auditDetails[f] = (parsedParams as Record<string, unknown>)[f];
          }
        }
        await this._auditSink({
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          action: tool.audit.action,
          targetId: ctx.runId || tool.name,
          details: auditDetails
        });
      }

      return outCheck.data;
    } finally {
      clearTimeout(timer);
    }
  }
}
