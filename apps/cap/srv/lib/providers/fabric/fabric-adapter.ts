/**
 * Fabric lakehouse source adapter (G2-12, ADR-023). READ-ONLY: it only ever runs validated SELECTs
 * against the gold view through a SqlTransport.
 *
 * Every read goes: typed QueryPlan → templated statement → policy validation → transport. If any step
 * refuses, nothing is sent. Behaviour matches the S/4HANA adapter so the data product and the agent
 * recover from every source the same way:
 *  - transient failures (timeout, throttling, unavailable, source error) are retried with exponential
 *    backoff and jitter (honouring Retry-After); a circuit breaker stops hammering a failing platform;
 *  - permanent failures (auth, bad query, malformed) are not retried and do not trip the breaker;
 *  - nothing ever falls back to mock data;
 *  - every statement is audited: tenant, user, platform, view, template, plan hash, rows, duration,
 *    outcome, attempts, correlation id — never row values.
 * The tenant comes only from the verified request context, and every returned row is checked to carry it.
 */
import { createHash } from 'node:crypto';
import type { AdapterCapabilities, QualityFlag, QueryPlan, PlanVersion } from '@sria/contracts';
import { GOLD_MAX_PAGE } from '@sria/contracts';
import { AdapterError } from '../adapter-contract.ts';
import type { FinanceSourceAdapter, AdapterQuery, AdapterPage, AdapterContext } from '../adapter-contract.ts';
import type { FinanceRecord } from '@sria/contracts';
import { makePlan } from '../../../dataproduct/platform/query-plan.ts';
import { buildStatement, buildPing, VIEW_PATTERN } from '../../../dataproduct/platform/query-builder.ts';
import type { BuiltStatement, Dialect } from '../../../dataproduct/platform/query-builder.ts';
import { validateStatement, QueryPolicyError } from '../../../dataproduct/platform/query-validator.ts';
import { flagsFromFindings } from '../../../dataproduct/platform/gold-quality.ts';
import type { RowFinding, UnbalancedFinding } from '../../../dataproduct/platform/gold-quality.ts';
import { mapGoldRow } from './mapper.ts';
import { isRetryable, ThrottledError, toAdapterError } from './errors.ts';
import type { SqlTransport, SqlRow } from './sql-transport.ts';

export interface PlatformAuditEvent {
  tenant: string; userId: string; platform: 'fabric'; view: string; template: string; queryHash: string;
  rowCount: number; durationMs: number; outcome: 'OK' | string; attempts: number; correlationId?: string;
}

export interface FabricAdapterOptions {
  transport: SqlTransport;
  /** The allowlisted gold view (configuration, never a request value). */
  view: string;
  /** G2-13: the allowlisted plan view and whether this connection may serve plan versions (off unless proven). */
  planView?: string;
  planVersions?: boolean;
  dialect?: Dialect;
  maxPageSize?: number;
  callTimeoutMs?: number;
  retry?: { maxAttempts: number; baseDelayMs: number; maxDelayMs: number };
  breaker?: { failureThreshold: number; openMs: number };
  /** Run the document balance check on the first page (needs complete journal documents in the gold view). */
  documentBalanceCheck?: boolean;
  /** 'flag' excludes and flags postings with an invalid period; 'refuse' fails the read. */
  badRowPolicy?: 'flag' | 'refuse';
  /** Force the synthetic label (simulators always are). */
  isSynthetic?: boolean;
  freshnessTtlSeconds?: number;
  audit?: (e: PlatformAuditEvent) => Promise<void> | void;
  correlationId?: () => string | undefined;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
  healthTtlMs?: number;
}

const defaultSleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(new AdapterError('ABORTED', 'The request was cancelled.'));
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new AdapterError('ABORTED', 'The request was cancelled.')); }, { once: true });
});

const BALANCE_CAP = 1000;

export class FabricLakehouseAdapter implements FinanceSourceAdapter {
  private readonly o: FabricAdapterOptions & Required<Pick<FabricAdapterOptions, 'maxPageSize' | 'callTimeoutMs' | 'retry' | 'breaker' | 'healthTtlMs' | 'dialect' | 'freshnessTtlSeconds'>>;
  private failures = 0;
  private openUntil = 0;
  private healthy: { at: number; ok: boolean } | null = null;

  constructor(options: FabricAdapterOptions) {
    this.o = {
      dialect: options.transport.dialect ?? 'tsql', maxPageSize: 1000, callTimeoutMs: 15_000, retry: { maxAttempts: 3, baseDelayMs: 200, maxDelayMs: 5000 },
      breaker: { failureThreshold: 5, openMs: 30_000 }, healthTtlMs: 30_000, freshnessTtlSeconds: 900, ...options
    };
    if (this.o.maxPageSize > GOLD_MAX_PAGE) throw new Error(`maxPageSize may not exceed ${GOLD_MAX_PAGE}`);
    if (this.o.planVersions && !VIEW_PATTERN.test(this.o.planView ?? 'gold.fin_plan_line')) throw new Error('planView is not an allowlisted identifier');
  }

  capabilities(): AdapterCapabilities {
    return {
      adapterId: 'fabric-lakehouse-sql', sourceType: 'fabric', sourceSystem: `MICROSOFT_FABRIC_LAKEHOUSE (${this.o.transport.describe()})`,
      apiName: `gold view ${this.o.view}`, apiVersion: 'gold-contract-v1',
      isSynthetic: this.o.transport.simulated || this.o.isSynthetic === true,
      dimensions: ['company_code', 'fiscal_period', 'business_unit'], pushdownFilters: ['companyCodes', 'fiscalYear', 'periodRange', 'businessUnit'],
      maxPageSize: this.o.maxPageSize, supportsAbort: true, freshnessTtlSeconds: this.o.freshnessTtlSeconds,
      queryLanguage: 'tsql', dataVersions: this.o.planVersions ? ['actual', 'budget', 'forecast', 'scenario'] : ['actual'],
      ...(this.o.planVersions ? { planApiName: `gold view ${this.o.planView ?? 'gold.fin_plan_line'}` } : {})
    };
  }

  /** Real reachability check through the constant ping statement. Cached briefly; never throws. */
  async isAvailable(): Promise<boolean> {
    const now = (this.o.now ?? Date.now)();
    if (this.healthy && now - this.healthy.at < this.o.healthTtlMs) return this.healthy.ok;
    let ok = false;
    try {
      const stmt = buildPing(this.o.dialect);
      validateStatement(stmt, { expectedTenant: '', allowedView: this.o.view });
      await this.request(stmt, undefined);
      ok = true;
    } catch { ok = false; }
    this.healthy = { at: now, ok };
    return ok;
  }

  async fetchPage(q: AdapterQuery, ctx: AdapterContext, opts: { cursor?: string; pageSize: number; signal?: AbortSignal }): Promise<AdapterPage> {
    // ---- refuse anything malformed BEFORE any network activity ----
    if (!(opts.pageSize > 0)) throw new AdapterError('BAD_QUERY', 'pageSize must be positive');
    if (opts.pageSize > this.o.maxPageSize) throw new AdapterError('BAD_QUERY', `pageSize ${opts.pageSize} exceeds the adapter maximum ${this.o.maxPageSize}`);
    if (!q.companyCodes.length) throw new AdapterError('BAD_QUERY', 'At least one company code is required');
    if (opts.cursor !== undefined && !/^o:\d{1,8}$/.test(opts.cursor)) throw new AdapterError('BAD_QUERY', `Invalid cursor "${opts.cursor}"`);
    const offset = opts.cursor ? Number(opts.cursor.slice(2)) : 0;
    if (opts.signal?.aborted) throw new AdapterError('ABORTED', 'The request was cancelled.');
    // G2-13: a plan version is read from the plan view only, and only if this connection is allowed to; never answered with actuals
    const version = q.dataVersion ?? 'actual';
    const isPlan = version !== 'actual';
    if (isPlan && !this.o.planVersions) throw new AdapterError('BAD_QUERY', `The data version "${version}" is not available from this source.`);
    const view = isPlan ? (this.o.planView ?? 'gold.fin_plan_line') : this.o.view;
    const plan = this.plan(isPlan ? 'plan_lines' : 'journal_lines', q, ctx, { offset, pageSize: opts.pageSize });
    const stmt = this.statement(plan, ctx, view);

    const raw = await this.execute(stmt, ctx, opts.signal);
    if (raw.length > opts.pageSize + 1) throw new AdapterError('MALFORMED', 'The platform returned more rows than requested.');
    const hasMore = raw.length > opts.pageSize;
    const rows = raw.slice(0, opts.pageSize);

    const records: FinanceRecord[] = [];
    const findings: RowFinding[] = [];
    let invalid = 0;
    for (const row of rows) {
      const m = mapGoldRow(row, { tenant: ctx.tenant, ...(isPlan ? { dataVersion: version as PlanVersion } : {}) });
      findings.push(...m.findings);
      if (m.record) records.push(m.record); else invalid++;
    }
    if (invalid && this.o.badRowPolicy === 'refuse') throw new AdapterError('MALFORMED', 'The gold view contains postings with an invalid fiscal period and the bad-row policy is "refuse".');

    // ---- optional document balance check, once per read (first page) ----
    const unbalanced: UnbalancedFinding[] = [];
    if (this.o.documentBalanceCheck && offset === 0 && !isPlan) {
      const bplan = this.plan('unbalanced_documents', q, ctx, { offset: 0, pageSize: BALANCE_CAP });
      const braw = await this.execute(this.statement(bplan, ctx), ctx, opts.signal);
      const atLeast = braw.length > BALANCE_CAP;
      const per = new Map<string, Set<string>>();
      for (const r of braw.slice(0, BALANCE_CAP)) {
        const cc = String(r['company_code'] ?? ''), doc = String(r['document_id'] ?? '');
        if (!/^[A-Za-z0-9_]{1,10}$/.test(cc)) throw new AdapterError('MALFORMED', 'The balance check returned an invalid company code.');
        if (!per.has(cc)) per.set(cc, new Set());
        per.get(cc)!.add(doc);
      }
      for (const [companyCode, docs] of per) unbalanced.push({ companyCode, documentCount: docs.size, ...(atLeast ? { atLeast: true } : {}) });
    }

    const flags: QualityFlag[] = flagsFromFindings(findings, unbalanced);
    return {
      records,
      ...(hasMore ? { nextCursor: `o:${offset + opts.pageSize}` } : {}),
      ...(flags.length ? { qualityFlags: flags } : {})
    };
  }

  private plan(template: 'journal_lines' | 'unbalanced_documents' | 'plan_lines', q: AdapterQuery, ctx: AdapterContext, page: { offset: number; pageSize: number }): QueryPlan {
    try {
      return makePlan(template, q, ctx.tenant, page);
    } catch (e) {
      // field paths only: never echo the offending values
      const paths = (e as { issues?: Array<{ path: Array<string | number> }> }).issues?.map((i) => i.path.join('.') || '(plan)') ?? ['(plan)'];
      throw new AdapterError('BAD_QUERY', `The request is outside the allowed query shape (fields: ${[...new Set(paths)].join(', ')}).`);
    }
  }

  private statement(plan: QueryPlan, ctx: AdapterContext, view: string = this.o.view): BuiltStatement {
    try {
      const stmt = buildStatement(plan, { dialect: this.o.dialect, view });
      validateStatement(stmt, { expectedTenant: ctx.tenant, allowedView: view, plan, maxLimit: this.o.maxPageSize > BALANCE_CAP ? this.o.maxPageSize : BALANCE_CAP });
      return stmt;
    } catch (e) {
      if (e instanceof QueryPolicyError) throw new AdapterError('BAD_QUERY', `The statement was refused by the query policy (rule: ${e.rule}).`);
      throw new AdapterError('BAD_QUERY', 'The statement could not be built from the plan.');
    }
  }

  /** One audited statement execution. */
  private async execute(stmt: BuiltStatement, ctx: AdapterContext, signal: AbortSignal | undefined): Promise<SqlRow[]> {
    const started = (this.o.now ?? Date.now)();
    let attempts = 0, rowCount = 0, outcome: string = 'OK';
    try {
      const rows = await this.request(stmt, signal, (n) => { attempts = n; });
      rowCount = rows.length;
      return rows;
    } catch (e) {
      const err = toAdapterError(e);
      outcome = err.code;
      throw err;
    } finally {
      const queryHash = stmt.planHash || createHash('sha256').update(stmt.text).digest('hex');
      const ev: PlatformAuditEvent = {
        tenant: ctx.tenant, userId: ctx.userId, platform: 'fabric', view: stmt.view, template: stmt.template, queryHash,
        rowCount, durationMs: (this.o.now ?? Date.now)() - started, outcome, attempts, ...(this.o.correlationId?.() ? { correlationId: this.o.correlationId() } : {})
      };
      try { await this.o.audit?.(ev); } catch { /* an audit failure must not mask the data result; the sink reports its own failures */ }
    }
  }

  /** One logical call with retry/backoff/jitter and the circuit breaker. */
  private async request(stmt: BuiltStatement, signal: AbortSignal | undefined, onAttempt?: (n: number) => void): Promise<SqlRow[]> {
    const now = this.o.now ?? Date.now;
    if (now() < this.openUntil) throw new AdapterError('UNAVAILABLE', 'Fabric calls are paused after repeated failures (circuit open); try again shortly.');
    const { maxAttempts, baseDelayMs, maxDelayMs } = this.o.retry;
    const sleep = this.o.sleep ?? defaultSleep;
    const rnd = this.o.random ?? Math.random;
    let lastError: AdapterError = new AdapterError('SOURCE_ERROR', 'Unexpected failure while calling Fabric.');
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      onAttempt?.(attempt);
      try {
        const rows = await this.o.transport.query(stmt, { signal, timeoutMs: this.o.callTimeoutMs });
        this.failures = 0;
        return rows;
      } catch (e) {
        const err = toAdapterError(e);
        lastError = err;
        if (err.code === 'ABORTED') throw err;
        // permanent failures (auth, bad query, not found, malformed) are not the platform being down: no retry, no breaker
        if (!isRetryable(err)) throw err;
        if (attempt === maxAttempts) break;
        const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
        const jitter = Math.floor(rnd() * exp * 0.5);
        const wait = err instanceof ThrottledError && err.retryAfterMs !== undefined ? Math.min(maxDelayMs, err.retryAfterMs) : exp + jitter;
        await sleep(wait, signal);
      }
    }
    this.failures += 1;
    if (this.failures >= this.o.breaker.failureThreshold) { this.openUntil = now() + this.o.breaker.openMs; this.failures = 0; }
    throw lastError;
  }

  toJSON() { return '[fabric adapter]'; }
}
