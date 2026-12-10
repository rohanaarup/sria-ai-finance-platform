/**
 * Usage metering and budgets (G2-04).
 *
 * Every model call costs money and time. This module:
 *  - records ONE line per request (tokens in/out, latency, cost estimate, prompt id/version/hash,
 *    model, redaction counts, outcome) — never the prompt or the answer;
 *  - enforces budgets BEFORE a call: a token budget per run and per tenant per day, so a bug or an
 *    abusive loop cannot run up an unbounded bill.
 *
 * The cost figure is an ESTIMATE: tokens × the price per million tokens set in configuration
 * (AI_PRICE_IN_PER_MTOK / AI_PRICE_OUT_PER_MTOK). With no price configured it is 0 (and a USD cap can then
 * never trigger: the token caps are the only guard in that case).
 *
 * Caps stop a run PART-WAY: the check runs before EVERY model call (the first call, each repair, the planner's
 * call). Besides the money already spent, the check also looks at what the next call could cost at most
 * (input tokens + the full output allowance), so a call that could push the run over its cap is not started.
 * A refusal is a BudgetCapError (code BUDGET_EXCEEDED) whose message names the cap in plain language.
 */
import type { UsageRecord } from './types.ts';
import { LLMError } from './types.ts';

export interface MeterOptions {
  priceInPerMTok: number;
  priceOutPerMTok: number;
  maxTokensPerRun: number;
  maxTokensPerTenantDay: number;
  maxCostUsdPerRun?: number;
  maxCostUsdPerTenantDay?: number;
  /** where records go besides memory (for example the ModelCalls table) */
  sink?: (r: UsageRecord) => Promise<void> | void;
  now?: () => Date;
}

/** Which cap stopped the call (the run engine turns this into a user-readable failure naming the cap). */
export type BudgetCap = 'run_tokens' | 'tenant_day_tokens' | 'run_cost' | 'tenant_day_cost';

/** BUDGET_EXCEEDED that says WHICH cap was hit. Messages are safe to show to a user (no text from any prompt). */
export class BudgetCapError extends LLMError {
  readonly cap: BudgetCap;
  constructor(cap: BudgetCap, message: string) { super('BUDGET_EXCEEDED', message); this.cap = cap; }
}

export const estimateCostUsd = (inTok: number, outTok: number, priceIn: number, priceOut: number) =>
  Math.round(((inTok * priceIn + outTok * priceOut) / 1_000_000) * 1e6) / 1e6;

export class UsageMeter {
  private readonly o: MeterOptions;
  readonly records: UsageRecord[] = [];
  private readonly perRun = new Map<string, number>();
  private readonly perTenantDay = new Map<string, number>();
  private readonly perRunCost = new Map<string, number>();
  private readonly perTenantDayCost = new Map<string, number>();

  constructor(options: MeterOptions) { this.o = options; }

  private day() { return (this.o.now ?? (() => new Date()))().toISOString().slice(0, 10); }

  /**
   * Throws BudgetCapError (BUDGET_EXCEEDED) when the next call may not start. `expectedTokens` is a conservative
   * guess for the call; `expected` (input tokens and the maximum output tokens) lets the USD caps look ahead:
   * spent so far + the most this call could cost must stay within the cap. `pending` is what the SAME request has
   * already used in earlier calls (the first attempt of a repair) and is not recorded until the request finishes.
   */
  checkBudget(
    tenant: string,
    runId: string | undefined,
    expectedTokens: number,
    expected?: { inputTokens: number; outputTokens: number },
    pending?: { inputTokens: number; outputTokens: number }
  ): void {
    const pendTokens = pending ? pending.inputTokens + pending.outputTokens : 0;
    const pendCost = pending ? estimateCostUsd(pending.inputTokens, pending.outputTokens, this.o.priceInPerMTok, this.o.priceOutPerMTok) : 0;
    const run = (runId ? this.perRun.get(runId) ?? 0 : 0) + pendTokens;
    if (runId && run + expectedTokens > this.o.maxTokensPerRun) {
      throw new BudgetCapError('run_tokens', `The token budget for this run (${this.o.maxTokensPerRun}) is used up.`);
    }
    const day = (this.perTenantDay.get(`${tenant}|${this.day()}`) ?? 0) + pendTokens;
    if (day + expectedTokens > this.o.maxTokensPerTenantDay) {
      throw new BudgetCapError('tenant_day_tokens', `The daily token budget for this organisation (${this.o.maxTokensPerTenantDay}) is used up.`);
    }
    const next = expected ? estimateCostUsd(expected.inputTokens, expected.outputTokens, this.o.priceInPerMTok, this.o.priceOutPerMTok) : 0;
    if (runId && this.o.maxCostUsdPerRun !== undefined) {
      const rCost = (this.perRunCost.get(runId) ?? 0) + pendCost;
      if (rCost >= this.o.maxCostUsdPerRun || rCost + next > this.o.maxCostUsdPerRun) {
        throw new BudgetCapError('run_cost', `The cost cap for this run ($${this.o.maxCostUsdPerRun.toFixed(2)}) has been reached, so the run was stopped before the next model call.`);
      }
    }
    if (this.o.maxCostUsdPerTenantDay !== undefined) {
      const dCost = (this.perTenantDayCost.get(`${tenant}|${this.day()}`) ?? 0) + pendCost;
      if (dCost >= this.o.maxCostUsdPerTenantDay || dCost + next > this.o.maxCostUsdPerTenantDay) {
        throw new BudgetCapError('tenant_day_cost', `The daily cost cap for this organisation ($${this.o.maxCostUsdPerTenantDay.toFixed(2)}) has been reached, so the run was stopped before the next model call.`);
      }
    }
  }

  /** Record a finished request (successful or not) and charge its tokens to the budgets. */
  async record(r: Omit<UsageRecord, 'at' | 'costEstimateUsd'>): Promise<UsageRecord> {
    const full: UsageRecord = {
      ...r, at: (this.o.now ?? (() => new Date()))().toISOString(),
      costEstimateUsd: estimateCostUsd(r.inputTokens, r.outputTokens, this.o.priceInPerMTok, this.o.priceOutPerMTok)
    };
    const tokens = r.inputTokens + r.outputTokens;
    if (r.runId) {
      this.perRun.set(r.runId, (this.perRun.get(r.runId) ?? 0) + tokens);
      this.perRunCost.set(r.runId, (this.perRunCost.get(r.runId) ?? 0) + full.costEstimateUsd);
    }
    const k = `${r.tenant}|${this.day()}`;
    this.perTenantDay.set(k, (this.perTenantDay.get(k) ?? 0) + tokens);
    this.perTenantDayCost.set(k, (this.perTenantDayCost.get(k) ?? 0) + full.costEstimateUsd);
    this.records.push(full);
    if (this.records.length > 5000) this.records.splice(0, this.records.length - 5000);
    try { await this.o.sink?.(full); } catch { /* a failing log sink must never fail a user request */ }
    return full;
  }

  tokensUsedByRun(runId: string): number { return this.perRun.get(runId) ?? 0; }
  /** Estimated USD spent by a run so far (deterministic: tokens x configured price). 0 when no price is configured. */
  costUsdByRun(runId: string): number { return this.perRunCost.get(runId) ?? 0; }
  tokensUsedByTenantToday(tenant: string): number { return this.perTenantDay.get(`${tenant}|${this.day()}`) ?? 0; }
}

/** Rough token estimate (about 4 characters per token) used only for budget pre-checks. */
export const roughTokens = (text: string) => Math.ceil(text.length / 4);

/** Persist a usage record to the ModelCalls table in its own transaction (no bodies). */
export async function persistModelCall(r: UsageRecord): Promise<void> {
  const cds = (await import('@sap/cds')).default as any;
  if (!cds.db) return;
  const row = {
    tenantId: r.tenant, userId: r.userId, runId: r.runId ?? null, task: r.task, promptId: r.promptId, promptVersion: r.promptVersion,
    promptHash: r.promptHash, provider: r.provider, mode: r.mode, model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens,
    latencyMs: r.latencyMs, costEstimateUsd: r.costEstimateUsd, attempts: r.attempts, repairs: r.repairs,
    redactionCounts: JSON.stringify(r.redactionCounts), outcome: r.outcome,
    requestHash: r.requestHash ?? null, responseHash: r.responseHash ?? null
  };
  // Inside a request, join its transaction (one connection); outside one (scripts), use a privileged transaction of our own.
  if (cds.context) await cds.db.run(INSERT.into('sria.finance.ModelCalls').entries(row));
  else await cds.db.tx({ user: new cds.User.Privileged() }, (tx: any) => tx.run(INSERT.into('sria.finance.ModelCalls').entries(row)));
}
