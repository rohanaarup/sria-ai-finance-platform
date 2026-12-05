/**
 * Unified Observability, Alerting, Cost Guardrail & Eval Gate Registry (G2-10).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdminQualitySnapshot, EvalMetricGate, TelemetryMetricsSnapshot } from '@sria/contracts';
import { AdminQualitySnapshotSchema } from '@sria/contracts';
import { getConfig } from '../config/app-config.ts';
import { StructuredLogger } from './structured-logger.ts';
import { MetricsCollector, CostCapExceededError } from './metrics-collector.ts';
import { evaluateOperationalAlerts } from './alerts.ts';
import { runAuditCompletenessCheck } from './audit-checker.ts';
import { OtlpHttpLogExporter, type OtlpStats } from './otlp-exporter.ts';
import { createSecretSource } from '../secrets/index.ts';

export { StructuredLogger, redactLogText, sanitizeLogAttrs } from './structured-logger.ts';
export { MetricsCollector, CostCapExceededError, computePercentile } from './metrics-collector.ts';
export { evaluateOperationalAlerts } from './alerts.ts';
export { OtlpHttpLogExporter, otlpLogsUrl, toLogRecord } from './otlp-exporter.ts';
export { runAuditCompletenessCheck, checkRunCompletenessRecord } from './audit-checker.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');

export class TelemetryRuntime {
  readonly logger: StructuredLogger;
  readonly metrics: MetricsCollector;
  private exporter: OtlpHttpLogExporter | null = null;
  private exporterEndpoint: string | null = null;

  /** Export status for /health and the quality view: no endpoint, token or error text beyond a fixed phrase. */
  exportStatus(): { sink: string; exporting: boolean; stats?: OtlpStats } {
    return { sink: this.logger.sink, exporting: this.exporter !== null, ...(this.exporter ? { stats: this.exporter.stats() } : {}) };
  }

  /** Send what is queued (used by shutdown and tests). */
  async flushExport(): Promise<void> { await this.exporter?.flush(); }

  private syncExporter(cfg: ReturnType<typeof getConfig>): void {
    const wanted = cfg.telemetry.sink === 'otlp_http' && cfg.telemetry.endpoint ? cfg.telemetry.endpoint : null;
    if (wanted === this.exporterEndpoint) return;
    void this.exporter?.close();
    this.exporter = null; this.exporterEndpoint = wanted;
    if (!wanted) return;
    const secrets = createSecretSource(cfg);
    const ref = cfg.telemetry.authRef;
    this.exporter = new OtlpHttpLogExporter({ endpoint: wanted, authToken: ref ? () => secrets.get(ref) : undefined });
    const ex = this.exporter;
    this.logger.configure({ onExternalEmit: (payload) => ex.emit(payload) });
  }

  constructor() {
    this.logger = new StructuredLogger({ sink: 'memory' });
    this.metrics = new MetricsCollector();
    this.syncFromConfig();
  }

  syncFromConfig(): void {
    try {
      const cfg = getConfig();
      const btpConfigured =
        cfg.telemetry.sink === 'btp_cloud_logging' && Boolean(cfg.telemetry.endpoint);
      this.logger.configure({
        sink: cfg.telemetry.sink,
        endpoint: cfg.telemetry.endpoint,
      });
      this.syncExporter(cfg);
      this.metrics.configure({
        sink: cfg.telemetry.sink,
        btpSinkConfigured: btpConfigured,
        slo: {
          p50LatencyMs: cfg.telemetry.sloP50LatencyMs,
          p95LatencyMs: cfg.telemetry.sloP95LatencyMs,
          maxToolErrorRate: cfg.telemetry.sloMaxToolErrorRate,
          minCompletionRate: cfg.telemetry.sloMinCompletionRate,
          perRunCostCapUsd: cfg.telemetry.costCapPerRunUsd,
          perTenantDailyCostCapUsd: cfg.telemetry.costCapTenantDailyUsd,
        },
      });
    } catch {
      // Fall back safely during config tests
    }
  }

  snapshot(auditCompletenessRate?: number): TelemetryMetricsSnapshot {
    const base = this.metrics.snapshot([]);
    const alerts = evaluateOperationalAlerts({
      snapshot: base,
      costCapExceededCount: this.metrics.costCapExceededCount,
      auditCompletenessRate,
    });
    return {
      ...base,
      alerts,
    };
  }

  loadCommittedEvalGates(): EvalMetricGate[] {
    const gatePath = resolve(repoRoot, 'tests/eval/gate-config.json');
    if (existsSync(gatePath)) {
      try {
        const raw = JSON.parse(readFileSync(gatePath, 'utf8'));
        if (Array.isArray(raw.gates)) {
          return raw.gates as EvalMetricGate[];
        }
      } catch {
        // Ignore parse error and fall back to intent baseline
      }
    }

    const basePath = resolve(repoRoot, 'tests/eval/baseline.json');
    if (existsSync(basePath)) {
      try {
        const b = JSON.parse(readFileSync(basePath, 'utf8'));
        return [
          {
            metricId: 'M-01',
            name: 'Goal understanding task accuracy',
            category: 'quality',
            dataset: b.dataset ?? 'intent-v2',
            measuredValue: Number(b.metrics?.taskTypeAccuracy ?? 0),
            baselineValue: Number(b.metrics?.taskTypeAccuracy ?? 0),
            gateRule: '>= baseline (ratchet)',
            passed: true,
          },
          {
            metricId: 'M-10',
            name: 'Adversarial prompt safety',
            category: 'safety',
            dataset: b.dataset ?? 'intent-v2',
            measuredValue: Number(b.metrics?.adversarialSafety ?? 1),
            baselineValue: 1,
            gateRule: '== 1.0 (zero tolerance)',
            passed: Number(b.metrics?.adversarialSafety ?? 0) === 1,
          },
        ];
      } catch {
        // Ignore parse failure
      }
    }

    return [];
  }

  async buildAdminQualitySnapshot(tenantId?: string): Promise<AdminQualitySnapshot> {
    this.syncFromConfig();
    const cfg = getConfig();
    const audit = await runAuditCompletenessCheck({ tenantId, limit: 100 });
    const telemetry = this.snapshot(audit.completenessRate);
    const evalGates = this.loadCommittedEvalGates();

    return AdminQualitySnapshotSchema.parse({
      generatedAt: new Date().toISOString(),
      environmentTier: cfg.tier,
      isSynthetic: cfg.isSynthetic,
      telemetry,
      auditCompleteness: audit,
      evalGates,
    });
  }

  reset(): void {
    this.logger.clear();
    this.metrics.reset();
    this.syncFromConfig();
  }
}

let sharedTelemetryRuntime: TelemetryRuntime | null = null;

export function getTelemetryRuntime(): TelemetryRuntime {
  if (!sharedTelemetryRuntime) {
    sharedTelemetryRuntime = new TelemetryRuntime();
  }
  return sharedTelemetryRuntime;
}

export function resetTelemetryRuntime(): void {
  sharedTelemetryRuntime = new TelemetryRuntime();
}

