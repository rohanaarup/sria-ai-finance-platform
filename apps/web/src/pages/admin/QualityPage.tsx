import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  DollarSign,
  FileCheck2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { AdminQualitySnapshot, AuditCompletenessReport } from '@sria/contracts';
import { Badge } from '../../components/ui/Badge';
import { ApiAuthError, ApiClient } from '../../services/api-client';
import {
  alertTone,
  filterEvalGates,
  formatPercent,
  formatUsd,
  isAdminViewer,
  summarizeTelemetryHealth,
  type QualityGateCategoryFilter,
} from './quality-helpers';

export interface QualityPageProps {
  maxVisibility: string;
  organizationId: string;
}

export const QualityPage: React.FC<QualityPageProps> = ({ maxVisibility, organizationId }) => {
  const adminAllowed = isAdminViewer(maxVisibility);
  const [snapshot, setSnapshot] = useState<AdminQualitySnapshot | null>(null);
  const [auditOverride, setAuditOverride] = useState<AuditCompletenessReport | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<QualityGateCategoryFilter>('all');
  const [loading, setLoading] = useState(false);
  const [scanningAudit, setScanningAudit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    if (!adminAllowed) return;
    setLoading(true);
    setError(null);
    try {
      const data = await ApiClient.getAdminQualityMetrics();
      setSnapshot(data);
      setAuditOverride(data.auditCompleteness);
    } catch (err) {
      if (err instanceof ApiAuthError) {
        setError('TenantAdmin role is required to inspect production quality & telemetry metrics.');
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setLoading(false);
    }
  }, [adminAllowed]);

  const runAuditScan = useCallback(async () => {
    if (!adminAllowed) return;
    setScanningAudit(true);
    setError(null);
    try {
      const report = await ApiClient.checkAuditCompleteness(100);
      setAuditOverride(report);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningAudit(false);
    }
  }, [adminAllowed]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  if (!adminAllowed) {
    return (
      <section className="page-container" aria-labelledby="quality-forbidden-heading" style={{ maxWidth: 840, margin: '32px auto' }}>
        <div className="panel" role="alert" style={{ padding: 24, display: 'flex', gap: 16, alignItems: 'flex-start' }}>
          <ShieldAlert size={24} style={{ color: 'var(--negative)', flexShrink: 0 }} />
          <div>
            <h1 id="quality-forbidden-heading" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
              Restricted to TenantAdmin
            </h1>
            <p style={{ margin: '6px 0 0', fontSize: 14, color: 'var(--text-secondary)' }}>
              Quality evaluation baselines, cost caps, and operational telemetry for tenant <strong>{organizationId}</strong> are read-only TenantAdmin views. Your current visibility ceiling is <code>{maxVisibility}</code>.
            </p>
          </div>
        </div>
      </section>
    );
  }

  const telemetry = snapshot?.telemetry;
  const audit = auditOverride ?? snapshot?.auditCompleteness;
  const health = summarizeTelemetryHealth(snapshot);
  const filteredGates = filterEvalGates(snapshot, categoryFilter);

  return (
    <section
      className="page-container"
      data-testid="admin-quality-page"
      aria-labelledby="quality-page-title"
      style={{ maxWidth: 1220, margin: '0 auto', padding: '20px 24px 48px', display: 'flex', flexDirection: 'column', gap: 20 }}
    >
      {/* Honest Header & Environment Badges */}
      <header
        className="panel"
        style={{ padding: '18px 20px', display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <Activity size={20} style={{ color: 'var(--brand-accent)' }} />
            <h1 id="quality-page-title" style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
              Quality, Telemetry &amp; Reliability Gate (§16)
            </h1>
            <Badge tone={health.triggeredAlerts > 0 || health.failingGates > 0 ? 'warning' : 'positive'} dot>
              {health.statusLabel}
            </Badge>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
            <Badge tone="neutral">Read-Only Admin View</Badge>
            <Badge tone={snapshot?.isSynthetic ? 'warning' : 'info'}>
              {snapshot?.isSynthetic ? 'Synthetic / Local Tier' : `Tier: ${snapshot?.environmentTier ?? 'unknown'}`}
            </Badge>
            <Badge tone={telemetry?.btpSinkConfigured ? 'positive' : 'warning'}>
              {telemetry?.btpSinkConfigured
                ? `Telemetry Sink: ${telemetry.sink}`
                : `Local Telemetry (${telemetry?.sink ?? 'memory'}) · BTP D-19 Pending`}
            </Badge>
            <span style={{ color: 'var(--text-muted)' }}>
              Tenant: <strong>{organizationId}</strong>
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => void runAuditScan()}
            disabled={scanningAudit}
            aria-label="Run 100% audit completeness scan"
          >
            <FileCheck2 size={15} />
            <span>{scanningAudit ? 'Scanning Audit...' : 'Verify Audit Completeness'}</span>
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void loadSnapshot()}
            disabled={loading}
            aria-label="Refresh telemetry and quality metrics"
          >
            <RefreshCw size={15} />
            <span>{loading ? 'Refreshing...' : 'Refresh Snapshot'}</span>
          </button>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="panel"
          style={{ padding: 14, borderColor: 'var(--negative)', color: 'var(--negative)', fontSize: 13 }}
        >
          <strong>Telemetry Error:</strong> {error}
        </div>
      )}

      {/* Top §16 Production Telemetry KPI Grid */}
      <div
        role="region"
        aria-label="Key telemetry indicators"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 14 }}
      >
        <article className="panel" style={{ padding: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
            <span>Run Completion Rate</span>
            <CheckCircle2 size={15} />
          </div>
          <div style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>
            {telemetry ? formatPercent(telemetry.runSuccessRate) : '—'}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            {telemetry
              ? `${telemetry.runsCompleted} completed / ${telemetry.runsTotal} total (${telemetry.runsFailed} failed)`
              : 'Loading run counters'}
          </div>
        </article>

        <article className="panel" style={{ padding: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
            <span>Latency P50 / P95</span>
            <Activity size={15} />
          </div>
          <div style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>
            {telemetry ? `${Math.round(telemetry.p50LatencyMs)} / ${Math.round(telemetry.p95LatencyMs)} ms` : '—'}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            {telemetry
              ? `SLO Target: <= ${telemetry.sloTargets.p50LatencyMs} / ${telemetry.sloTargets.p95LatencyMs} ms`
              : 'Awaiting latency percentiles'}
          </div>
        </article>

        <article className="panel" style={{ padding: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
            <span>Cost &amp; Guardrail Caps</span>
            <DollarSign size={15} />
          </div>
          <div style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>
            {telemetry ? formatUsd(telemetry.costPerCompletedTaskUsd) : '—'}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            {telemetry
              ? `Total ${formatUsd(telemetry.totalCostUsd)} · Cap $${telemetry.sloTargets.perRunCostCapUsd}/run, $${telemetry.sloTargets.perTenantDailyCostCapUsd}/day`
              : 'Awaiting token cost ledger'}
          </div>
        </article>

        <article className="panel" style={{ padding: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
            <span>Security &amp; Audit Completeness</span>
            <ShieldCheck size={15} />
          </div>
          <div style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>
            {audit ? formatPercent(audit.completenessRate) : '—'}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            {telemetry && audit
              ? `${audit.completeRuns}/${audit.totalRunsChecked} traced · Authz denials logged: ${telemetry.authzViolationsTotal}`
              : 'Awaiting audit checker'}
          </div>
        </article>
      </div>

      {/* Operational Alerts & Audit Completeness Row */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 16 }}>
        <section className="panel" aria-labelledby="alerts-panel-heading" style={{ padding: 18 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h2 id="alerts-panel-heading" style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
              Operational Alerts (6 Rules)
            </h2>
            <Badge tone={health.triggeredAlerts > 0 ? 'negative' : 'positive'}>
              {health.triggeredAlerts} Active
            </Badge>
          </div>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {(telemetry?.alerts ?? []).map((a) => (
              <li
                key={a.ruleId}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--surface-subtle)',
                  fontSize: 12.5,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{a.name}</div>
                  <div style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>{a.message}</div>
                </div>
                <Badge tone={alertTone(a.severity, a.triggered)}>
                  {a.triggered ? `TRIGGERED (${a.severity})` : 'OK'}
                </Badge>
              </li>
            ))}
            {(!telemetry || telemetry.alerts.length === 0) && (
              <li style={{ fontSize: 13, color: 'var(--text-muted)' }}>No alert rules evaluated yet.</li>
            )}
          </ul>
        </section>

        <section className="panel" aria-labelledby="audit-completeness-heading" style={{ padding: 18 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h2 id="audit-completeness-heading" style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
              Audit Trace Completeness Checker
            </h2>
            <Badge tone={!audit || audit.gaps.length === 0 ? 'positive' : 'negative'}>
              {audit ? `${audit.gaps.length} Gap(s)` : 'Pending'}
            </Badge>
          </div>
          {audit ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
              <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
                Scanned <strong>{audit.totalRunsChecked}</strong> recent run(s):{' '}
                <strong>{audit.completeRuns}</strong> have complete trace, tenant ownership, goal, and event streams ({formatPercent(audit.completenessRate)}).
              </p>
              {audit.gaps.length > 0 ? (
                <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--negative)', fontSize: 12 }}>
                  {audit.gaps.slice(0, 8).map((g) => (
                    <li key={g.runId}>
                      <AlertTriangle size={12} style={{ marginRight: 4 }} />
                      <code>{g.runId}</code>: missing {g.missingFields.join(', ')}
                    </li>
                  ))}
                </ul>
              ) : (
                <div style={{ padding: 10, borderRadius: 8, background: 'var(--surface-subtle)', color: 'var(--text-secondary)', fontSize: 12 }}>
                  100% audit completeness verified — zero orphan runs, zero missing span chains.
                </div>
              )}
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>Run audit completeness scan to inspect traces.</p>
          )}
        </section>
      </div>

      {/* §16 Evaluation Metrics & Ratcheting CI Gate Table */}
      <section className="panel" aria-labelledby="eval-gates-heading" style={{ padding: 18 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 14 }}>
          <div>
            <h2 id="eval-gates-heading" style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
              §16 Evaluation Metrics &amp; Ratcheting CI Gates
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
              Commit baselines for datasets D1–D10; CI fails if any metric regresses below baseline.
            </p>
          </div>
          <div role="group" aria-label="Filter metrics by category" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(['all', 'quality', 'safety', 'cost', 'perf', 'ux'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`btn btn--sm ${categoryFilter === cat ? 'btn--primary' : 'btn--secondary'}`}
                aria-pressed={categoryFilter === cat}
              >
                {cat === 'all' ? 'All' : cat.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)', fontSize: 12 }}>
                <th style={{ padding: '8px 10px' }}>ID</th>
                <th style={{ padding: '8px 10px' }}>Metric</th>
                <th style={{ padding: '8px 10px' }}>Dataset</th>
                <th style={{ padding: '8px 10px' }}>Measured</th>
                <th style={{ padding: '8px 10px' }}>Baseline</th>
                <th style={{ padding: '8px 10px' }}>Gate Rule</th>
                <th style={{ padding: '8px 10px' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredGates.map((g) => (
                <tr key={g.metricId} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '9px 10px', fontWeight: 600 }}><code>{g.metricId}</code></td>
                  <td style={{ padding: '9px 10px' }}>
                    <div style={{ fontWeight: 500 }}>{g.name}</div>
                    {g.note && <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{g.note}</div>}
                  </td>
                  <td style={{ padding: '9px 10px', color: 'var(--text-secondary)' }}>{g.dataset}</td>
                  <td style={{ padding: '9px 10px', fontWeight: 600 }}>{g.measuredValue}</td>
                  <td style={{ padding: '9px 10px', color: 'var(--text-secondary)' }}>
                    {g.baselineValue !== null ? g.baselineValue : '—'}
                  </td>
                  <td style={{ padding: '9px 10px', fontSize: 12, color: 'var(--text-secondary)' }}>{g.gateRule}</td>
                  <td style={{ padding: '9px 10px' }}>
                    <Badge tone={g.passed ? 'positive' : 'negative'}>
                      {g.passed ? 'PASS' : 'FAIL'}
                    </Badge>
                  </td>
                </tr>
              ))}
              {filteredGates.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ padding: 16, textAlign: 'center', color: 'var(--text-muted)' }}>
                    No evaluation gates loaded for this category.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  );
};

