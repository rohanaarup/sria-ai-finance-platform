/**
 * §16 Production Telemetry & Tenant Cost Guardrails Collector (G2-10, D-19 / D-20).
 *
 * Tracks OTel-aligned counters & latency histograms (`p50`, `p95`), per-run and per-tenant
 * daily USD + token cost caps, tool error rates, human interventions, and authorization anomalies.
 */
import type { AlertEvaluation, SloTargets, TelemetryMetricsSnapshot, TelemetrySinkKind } from '@sria/contracts';
import { TelemetryMetricsSnapshotSchema } from '@sria/contracts';

export function computePercentile(sortedAsc: number[], pct: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((pct / 100) * sortedAsc.length) - 1)
  );
  return Math.round(sortedAsc[idx]! * 100) / 100;
}

export class CostCapExceededError extends Error {
  readonly scope: 'run' | 'tenant_daily';
  readonly currentCostUsd: number;
  readonly capUsd: number;

  constructor(scope: 'run' | 'tenant_daily', currentCostUsd: number, capUsd: number, message: string) {
    super(message);
    this.name = 'CostCapExceededError';
    this.scope = scope;
    this.currentCostUsd = currentCostUsd;
    this.capUsd = capUsd;
  }
}

export interface RunOutcomeTelemetryInput {
  runId: string;
  tenantId: string;
  status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  latencyMs: number;
  tokens: number;
  costUsd: number;
  hadHumanIntervention?: boolean;
  traceComplete?: boolean;
}

export class MetricsCollector {
  private _sink: TelemetrySinkKind = 'memory';
  private _btpSinkConfigured = false;
  private _runsTotal = 0;
  private _runsCompleted = 0;
  private _runsFailed = 0;
  private _runsCancelled = 0;
  private _humanInterventions = 0;
  private _toolCallsTotal = 0;
  private _toolErrorsTotal = 0;
  private _totalTokens = 0;
  private _totalCostUsd = 0;
  private _authzViolationsTotal = 0;
  private _spanChecksTotal = 0;
  private _spanChecksComplete = 0;
  private readonly _latenciesMs: number[] = [];
  private readonly _runCostUsd = new Map<string, number>();
  private readonly _tenantDailyCostUsd = new Map<string, number>();
  private _costCapExceededCount = 0;
  private _slo: SloTargets;

  constructor(slo?: Partial<SloTargets>) {
    this._slo = {
      p50LatencyMs: slo?.p50LatencyMs ?? 1500,
      p95LatencyMs: slo?.p95LatencyMs ?? 5000,
      maxToolErrorRate: slo?.maxToolErrorRate ?? 0.05,
      minCompletionRate: slo?.minCompletionRate ?? 0.9,
      perRunCostCapUsd: slo?.perRunCostCapUsd ?? 2.0,
      perTenantDailyCostCapUsd: slo?.perTenantDailyCostCapUsd ?? 50.0,
    };
  }

  configure(opts: {
    sink?: TelemetrySinkKind;
    btpSinkConfigured?: boolean;
    slo?: Partial<SloTargets>;
  }): void {
    if (opts.sink) this._sink = opts.sink;
    if (opts.btpSinkConfigured !== undefined) this._btpSinkConfigured = opts.btpSinkConfigured;
    if (opts.slo) this._slo = { ...this._slo, ...opts.slo };
  }

  get sloTargets(): SloTargets {
    return { ...this._slo };
  }

  get costCapExceededCount(): number {
    return this._costCapExceededCount;
  }

  private _dayKey(tenantId: string, nowMs = Date.now()): string {
    return `${tenantId}|${new Date(nowMs).toISOString().slice(0, 10)}`;
  }

  checkAndChargeCost(tenantId: string, runId: string, deltaUsd: number, nowMs = Date.now()): void {
    const safeDelta = Math.max(0, deltaUsd);
    const runNext = (this._runCostUsd.get(runId) ?? 0) + safeDelta;
    if (runNext > this._slo.perRunCostCapUsd) {
      this._costCapExceededCount += 1;
      throw new CostCapExceededError(
        'run',
        runNext,
        this._slo.perRunCostCapUsd,
        `Run cost $${runNext.toFixed(4)} exceeds per-run cap ($${this._slo.perRunCostCapUsd.toFixed(2)}).`
      );
    }

    const dk = this._dayKey(tenantId, nowMs);
    const dayNext = (this._tenantDailyCostUsd.get(dk) ?? 0) + safeDelta;
    if (dayNext > this._slo.perTenantDailyCostCapUsd) {
      this._costCapExceededCount += 1;
      throw new CostCapExceededError(
        'tenant_daily',
        dayNext,
        this._slo.perTenantDailyCostCapUsd,
        `Tenant daily spend $${dayNext.toFixed(4)} exceeds daily cap ($${this._slo.perTenantDailyCostCapUsd.toFixed(2)}).`
      );
    }

    this._runCostUsd.set(runId, runNext);
    this._tenantDailyCostUsd.set(dk, dayNext);
    this._totalCostUsd = Math.round((this._totalCostUsd + safeDelta) * 1_000_000) / 1_000_000;
  }

  recordRunStarted(): void {
    this._runsTotal += 1;
  }

  recordRunFinished(input: RunOutcomeTelemetryInput): void {
    if (this._runsTotal === 0) {
      this._runsTotal = 1;
    }
    if (input.status === 'COMPLETED') this._runsCompleted += 1;
    else if (input.status === 'FAILED') this._runsFailed += 1;
    else this._runsCancelled += 1;

    if (input.hadHumanIntervention) this._humanInterventions += 1;

    this._latenciesMs.push(Math.max(0, input.latencyMs));
    if (this._latenciesMs.length > 2000) {
      this._latenciesMs.splice(0, this._latenciesMs.length - 2000);
    }

    this._totalTokens += Math.max(0, input.tokens);
    if (input.costUsd > 0 && !this._runCostUsd.has(input.runId)) {
      this._totalCostUsd = Math.round((this._totalCostUsd + input.costUsd) * 1_000_000) / 1_000_000;
    }

    if (input.traceComplete !== undefined) {
      this._spanChecksTotal += 1;
      if (input.traceComplete) this._spanChecksComplete += 1;
    }
  }

  recordToolAttempt(success: boolean): void {
    this._toolCallsTotal += 1;
    if (!success) this._toolErrorsTotal += 1;
  }

  recordAuthzViolation(): void {
    this._authzViolationsTotal += 1;
  }

  recordCostCapViolation(): void {
    this._costCapExceededCount += 1;
  }

  getRunCostUsd(runId: string): number {
    return this._runCostUsd.get(runId) ?? 0;
  }

  getTenantDailyCostUsd(tenantId: string, nowMs = Date.now()): number {
    return this._tenantDailyCostUsd.get(this._dayKey(tenantId, nowMs)) ?? 0;
  }

  snapshot(alerts: AlertEvaluation[] = []): TelemetryMetricsSnapshot {
    const finished = this._runsCompleted + this._runsFailed + this._runsCancelled;
    const denomRuns = Math.max(finished, this._runsTotal);
    const runSuccessRate = finished > 0 ? Math.round((this._runsCompleted / finished) * 10_000) / 10_000 : 1;
    const humanInterventionRate =
      denomRuns > 0 ? Math.round((this._humanInterventions / denomRuns) * 10_000) / 10_000 : 0;
    const toolErrorRate =
      this._toolCallsTotal > 0 ? Math.round((this._toolErrorsTotal / this._toolCallsTotal) * 10_000) / 10_000 : 0;
    const costPerCompletedTaskUsd =
      this._runsCompleted > 0 ? Math.round((this._totalCostUsd / this._runsCompleted) * 1_000_000) / 1_000_000 : 0;
    const sortedLat = [...this._latenciesMs].sort((a, b) => a - b);
    const spanCompletenessRate =
      this._spanChecksTotal > 0 ? Math.round((this._spanChecksComplete / this._spanChecksTotal) * 10_000) / 10_000 : 1;

    return TelemetryMetricsSnapshotSchema.parse({
      capturedAt: new Date().toISOString(),
      sink: this._sink,
      btpSinkConfigured: this._btpSinkConfigured,
      runsTotal: Math.max(this._runsTotal, finished),
      runsCompleted: this._runsCompleted,
      runsFailed: this._runsFailed,
      runsCancelled: this._runsCancelled,
      runSuccessRate,
      humanInterventionRate,
      toolCallsTotal: this._toolCallsTotal,
      toolErrorsTotal: this._toolErrorsTotal,
      toolErrorRate,
      totalTokens: this._totalTokens,
      totalCostUsd: this._totalCostUsd,
      costPerCompletedTaskUsd,
      p50LatencyMs: computePercentile(sortedLat, 50),
      p95LatencyMs: computePercentile(sortedLat, 95),
      authzViolationsTotal: this._authzViolationsTotal,
      spanCompletenessRate,
      sloTargets: { ...this._slo },
      alerts,
    });
  }

  reset(): void {
    this._runsTotal = 0;
    this._runsCompleted = 0;
    this._runsFailed = 0;
    this._runsCancelled = 0;
    this._humanInterventions = 0;
    this._toolCallsTotal = 0;
    this._toolErrorsTotal = 0;
    this._totalTokens = 0;
    this._totalCostUsd = 0;
    this._authzViolationsTotal = 0;
    this._spanChecksTotal = 0;
    this._spanChecksComplete = 0;
    this._latenciesMs.length = 0;
    this._runCostUsd.clear();
    this._tenantDailyCostUsd.clear();
    this._costCapExceededCount = 0;
  }
}

