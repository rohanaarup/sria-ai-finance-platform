import React from 'react';
import { BookOpen, Database, GitBranch, ShieldCheck, X } from 'lucide-react';
import type { AgentRunView, ProvenanceV2 } from '@sria/contracts';

export interface ExplainDrawerProps {
  open: boolean;
  onClose: () => void;
  run: AgentRunView | null;
}

export const ExplainDrawer: React.FC<ExplainDrawerProps> = ({ open, onClose, run }) => {
  if (!open || !run) return null;

  const provArtifact = run.artifacts?.['provenance'] as { provenance?: ProvenanceV2; citation?: string } | undefined;
  const provenance =
    provArtifact?.provenance ??
    (run.artifacts?.['comparison'] as { provenance?: ProvenanceV2 } | undefined)?.provenance ??
    (run.artifacts?.['variance'] as { provenance?: ProvenanceV2 } | undefined)?.provenance ??
    (run.artifacts?.['trend'] as { provenance?: ProvenanceV2 } | undefined)?.provenance;

  const metricDef = run.artifacts?.['metricDefinition'] as { metricId?: string; explanation?: string } | undefined;

  return (
    <div
      data-testid="agent-explain-drawer"
      role="dialog"
      aria-modal="true"
      aria-label="Explain how this result was produced"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: 'rgba(15, 23, 42, 0.42)',
        display: 'flex',
        justifyContent: 'flex-end',
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(520px, 95vw)',
          height: '100%',
          background: 'var(--surface)',
          borderLeft: '1px solid var(--border-strong)',
          boxShadow: 'var(--shadow-lg, 0 20px 40px rgba(0,0,0,0.2))',
          padding: '18px 20px',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--border)', paddingBottom: 10 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
              How This Result Was Produced
            </h3>
            <div className="font-mono" style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
              run {run.runId} · trace {run.traceId}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close explanation drawer"
            style={{
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border)',
              borderRadius: 6,
              padding: 6,
              cursor: 'pointer',
              color: 'var(--text-secondary)',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Governed Tools Used */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
            <ShieldCheck size={14} style={{ color: 'var(--accent)' }} />
            <span>Governed Tools Invoked ({run.steps.length})</span>
          </div>
          {run.steps.map((s) => (
            <div
              key={`${s.revision}-${s.stepId}`}
              style={{
                padding: '8px 10px',
                borderRadius: 7,
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border)',
                fontSize: 11.5,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 650 }}>
                <span className="font-mono">{s.tool}</span>
                <span className="font-mono" style={{ color: 'var(--text-tertiary)' }}>
                  {s.family ?? 'governed'}{s.priority ? ` · ${s.priority}` : ''}{s.risk ? ` · ${s.risk}` : ''} · {s.status}
                </span>
              </div>
              <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{s.purpose}</div>
              {s.durationMs !== null && s.durationMs !== undefined && (
                <div className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)', marginTop: 2 }}>
                  Duration: {s.durationMs}ms · Attempts: {s.attempt}
                </div>
              )}
            </div>
          ))}
        </section>

        {/* Provenance & Calculation Lineage */}
        {provenance && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
              <Database size={14} style={{ color: 'var(--info)' }} />
              <span>Data Provenance & Lineage</span>
            </div>
            <div
              className="font-mono"
              style={{
                padding: '9px 10px',
                borderRadius: 7,
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border)',
                fontSize: 11,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                color: 'var(--text-secondary)',
              }}
            >
              <div>Source: {provenance.sourceSystem} ({provenance.sourceType})</div>
              <div>Environment Tier: {provenance.environmentTier} · API: {provenance.apiName} {provenance.apiVersion}</div>
              <div>Retrieved At: {provenance.retrievedAt} (TTL {provenance.freshness.ttlSeconds}s)</div>
              <div>Query Hash: {provenance.queryHash}</div>
              <div>Synthetic Fixture: {provenance.isSynthetic ? 'YES (non-production)' : 'No'}</div>
              {provenance.metricVersions && Object.keys(provenance.metricVersions).length > 0 && (
                <div>Metric Versions: {Object.entries(provenance.metricVersions).map(([k, v]) => `${k}=${v}`).join(', ')}</div>
              )}
            </div>
          </section>
        )}

        {/* Metric Definition Context */}
        {metricDef?.explanation && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
              <BookOpen size={14} style={{ color: 'var(--accent)' }} />
              <span>Metric Governance Definition</span>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              {metricDef.explanation}
            </p>
          </section>
        )}

        {/* Plan Revisions */}
        {run.revisions.length > 0 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--warning)' }}>
              <GitBranch size={14} />
              <span>Bounded Plan Revisions ({run.revisions.length})</span>
            </div>
            {run.revisions.map((r) => (
              <div key={r.revision} style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                #{r.revision}: {r.reason}
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
};
