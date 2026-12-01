/**
 * Pure formatting & gate evaluation helpers for the TenantAdmin Quality & Telemetry View (G2-10).
 */
import type { AdminQualitySnapshot, AlertSeverity } from '@sria/contracts';

export type QualityGateCategoryFilter = 'all' | 'quality' | 'safety' | 'cost' | 'perf' | 'ux';

export function isAdminViewer(maxVisibility?: string | null): boolean {
  return maxVisibility === 'admin';
}

export function formatPercent(rate: number, decimals = 1): string {
  const clamped = Number.isFinite(rate) ? Math.max(0, Math.min(1, rate)) : 0;
  return `${(clamped * 100).toFixed(decimals)}%`;
}

export function formatUsd(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return `$${safe.toFixed(4)}`;
}

export function alertTone(severity: AlertSeverity, triggered: boolean): 'positive' | 'warning' | 'negative' {
  if (!triggered) return 'positive';
  return severity === 'critical' ? 'negative' : 'warning';
}

export function filterEvalGates(
  snapshot: AdminQualitySnapshot | null,
  category: QualityGateCategoryFilter
) {
  if (!snapshot) return [];
  if (category === 'all') return snapshot.evalGates;
  return snapshot.evalGates.filter((g) => g.category === category);
}

export function summarizeTelemetryHealth(snapshot: AdminQualitySnapshot | null): {
  triggeredAlerts: number;
  failingGates: number;
  statusLabel: string;
} {
  if (!snapshot) {
    return { triggeredAlerts: 0, failingGates: 0, statusLabel: 'Awaiting Snapshot' };
  }
  const triggeredAlerts = snapshot.telemetry.alerts.filter((a) => a.triggered).length;
  const failingGates = snapshot.evalGates.filter((g) => !g.passed).length;
  if (triggeredAlerts > 0 || failingGates > 0) {
    return {
      triggeredAlerts,
      failingGates,
      statusLabel: `${triggeredAlerts} Alert(s), ${failingGates} Gate(s) Attention`,
    };
  }
  return { triggeredAlerts: 0, failingGates: 0, statusLabel: 'Healthy Within SLOs' };
}

