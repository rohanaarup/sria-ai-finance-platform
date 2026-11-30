import React from 'react';
import { ArrowDownRight, ArrowUpRight, Minus, Scale } from 'lucide-react';
import type { ComparisonResult } from '@sria/contracts';

export interface ComparisonViewProps {
  comparison: ComparisonResult;
}

export const ComparisonView: React.FC<ComparisonViewProps> = ({ comparison }) => {
  return (
    <div
      data-testid="agent-comparison-view"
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
          <Scale size={14} style={{ color: 'var(--accent)' }} />
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
            {comparison.kind === 'entities' ? 'Entity Comparison' : 'Period Comparison'}: {comparison.baselineLabel} vs {comparison.targetLabel}
          </span>
        </div>
        <div className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
          {comparison.fiscalYear ? `FY ${comparison.fiscalYear} · ` : ''}{comparison.currency}{comparison.isSynthetic ? ' · Synthetic Fixture' : ''}
        </div>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-strong)', textAlign: 'left', color: 'var(--text-secondary)' }}>
              <th style={{ padding: '6px 8px' }}>Metric</th>
              <th style={{ padding: '6px 8px', textAlign: 'right' }}>{comparison.baselineLabel}</th>
              <th style={{ padding: '6px 8px', textAlign: 'right' }}>{comparison.targetLabel}</th>
              <th style={{ padding: '6px 8px', textAlign: 'right' }}>Abs. Change</th>
              <th style={{ padding: '6px 8px', textAlign: 'right' }}>% Change</th>
              <th style={{ padding: '6px 8px', textAlign: 'center' }}>Direction</th>
            </tr>
          </thead>
          <tbody>
            {comparison.rows.map((row) => {
              const isUp = row.direction === 'UP';
              const isDown = row.direction === 'DOWN';
              const color = isUp ? 'var(--positive)' : isDown ? 'var(--negative)' : 'var(--text-tertiary)';
              return (
                <tr key={row.metricId} style={{ borderBottom: '1px solid var(--border)' }}>
                  <td style={{ padding: '7px 8px', fontWeight: 600, color: 'var(--text-primary)' }}>{row.label}</td>
                  <td className="font-mono" style={{ padding: '7px 8px', textAlign: 'right' }}>{row.baselineText}</td>
                  <td className="font-mono" style={{ padding: '7px 8px', textAlign: 'right' }}>{row.targetText}</td>
                  <td className="font-mono" style={{ padding: '7px 8px', textAlign: 'right', color, fontWeight: 650 }}>
                    {row.absoluteDeltaText}
                  </td>
                  <td className="font-mono" style={{ padding: '7px 8px', textAlign: 'right', color }}>
                    {row.percentChangeText}
                  </td>
                  <td style={{ padding: '7px 8px', textAlign: 'center' }}>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                        fontSize: 10.5,
                        fontWeight: 650,
                        color,
                      }}
                    >
                      {isUp ? <ArrowUpRight size={12} /> : isDown ? <ArrowDownRight size={12} /> : <Minus size={12} />}
                      {row.direction}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

