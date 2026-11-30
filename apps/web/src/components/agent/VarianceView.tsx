import React from 'react';
import { CheckCircle2, TrendingDown, TrendingUp } from 'lucide-react';
import type { ExplainVarianceResult } from '@sria/contracts';

export interface VarianceViewProps {
  variance: ExplainVarianceResult;
}

export const VarianceView: React.FC<VarianceViewProps> = ({ variance }) => {
  const maxAbs = Math.max(
    1,
    ...variance.drivers.map((d) => Math.abs(d.delta))
  );
  const up = variance.direction === 'INCREASE';

  return (
    <div
      data-testid="agent-variance-view"
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--border-strong)',
        borderRadius: 10,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          {up ? (
            <TrendingUp size={15} style={{ color: 'var(--positive)' }} />
          ) : (
            <TrendingDown size={15} style={{ color: 'var(--negative)' }} />
          )}
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
            Variance Attribution: {variance.metricLabel} (Company {variance.entity})
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="font-mono" style={{ fontSize: 11.5, fontWeight: 700, color: up ? 'var(--positive)' : 'var(--negative)' }}>
            {variance.totalDeltaText} ({variance.percentChangeText})
          </span>
          {variance.grounded && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 10,
                padding: '2px 7px',
                borderRadius: 999,
                background: 'var(--positive-subtle)',
                color: 'var(--positive)',
                border: '1px solid var(--positive-border)',
              }}
            >
              <CheckCircle2 size={10} />
              Deterministic & Grounded
            </span>
          )}
        </div>
      </div>

      <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
        {variance.baselinePeriodLabel} ({variance.baselineValue.toLocaleString()}) → {variance.targetPeriodLabel} ({variance.targetValue.toLocaleString()}) · Grouped by <span className="font-mono">{variance.breakdownDimension}</span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        {variance.drivers.map((drv) => {
          const pctWidth = Math.min(100, Math.max(4, Math.round((Math.abs(drv.delta) / maxAbs) * 100)));
          const positive = drv.delta >= 0;
          return (
            <div key={drv.driverKey} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{drv.driverLabel}</span>
                <span className="font-mono" style={{ color: positive ? 'var(--positive)' : 'var(--negative)', fontWeight: 650 }}>
                  {drv.deltaText}{drv.contributionPercent !== null ? ` (${drv.contributionPercent}% share)` : ''}
                </span>
              </div>
              <div style={{ height: 6, borderRadius: 4, background: 'var(--bg-subtle)', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${pctWidth}%`,
                    height: '100%',
                    borderRadius: 4,
                    background: positive ? 'var(--positive)' : 'var(--negative)',
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>

      <p style={{ margin: 0, fontSize: 12, lineHeight: 1.45, color: 'var(--text-secondary)' }}>
        {variance.narrative}
      </p>
    </div>
  );
};
