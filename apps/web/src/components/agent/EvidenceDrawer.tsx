import React, { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Database,
  FileCheck2,
  GitBranch,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AgentRunView } from '@sria/contracts';
import { extractEvidenceSummary } from './workspace-format';
import { WORKSPACE_STRINGS } from '../../i18n/en';

export interface EvidenceDrawerProps {
  open: boolean;
  onClose: () => void;
  run: AgentRunView | null;
}

/**
 * G2-09 Evidence & Provenance Drawer:
 * Accessible slide-over dialog presenting Provenance v2 lineage, calculation & metric
 * versions, data freshness, quality flags, numeric grounding checks, and plan revisions.
 */
export const EvidenceDrawer: React.FC<EvidenceDrawerProps> = ({ open, onClose, run }) => {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open || !run) return null;

  const summary = extractEvidenceSummary(run);
  const metricDef = run.artifacts?.['metricDefinition'] as
    | { metricId?: string; explanation?: string; formula?: string }
    | undefined;
  const provCitation = (run.artifacts?.['provenance'] as { citation?: string } | undefined)?.citation;

  return (
    <div
      data-testid="agent-evidence-drawer"
      role="dialog"
      aria-modal="true"
      aria-labelledby="evidence-drawer-title"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 160,
        background: 'rgba(15, 23, 42, 0.48)',
        display: 'flex',
        justifyContent: 'flex-end',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(540px, 95vw)',
          height: '100%',
          background: 'var(--surface)',
          borderLeft: '1px solid var(--border-strong)',
          boxShadow: 'var(--shadow-lg)',
          padding: '20px 22px',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1px solid var(--border)',
            paddingBottom: 12,
          }}
        >
          <div>
            <h2
              id="evidence-drawer-title"
              style={{ margin: 0, fontSize: 16, fontWeight: 750, color: 'var(--text-primary)' }}
            >
              Evidence, Lineage &amp; Verification
            </h2>
            <div className="font-mono" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
              Run {run.runId.slice(0, 8)} · Visibility: {run.visibilityLevel ?? 'user'}
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            data-testid="evidence-drawer-close"
            onClick={onClose}
            aria-label="Close evidence drawer"
            style={{
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border-strong)',
              borderRadius: 7,
              padding: 7,
              color: 'var(--text-primary)',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Numeric Grounding & Quality Checks */}
        <section
          aria-label="Verification checks"
          style={{
            padding: '11px 13px',
            borderRadius: 9,
            background: summary.groundingVerified ? 'var(--positive-subtle)' : 'var(--surface-subtle)',
            border: `1px solid ${summary.groundingVerified ? 'var(--positive-border)' : 'var(--border)'}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
            {summary.groundingVerified ? (
              <CheckCircle2 size={15} style={{ color: 'var(--positive)' }} />
            ) : (
              <FileCheck2 size={15} style={{ color: 'var(--text-secondary)' }} />
            )}
            <span>
              {summary.groundingVerified
                ? 'Deterministic Numeric Grounding Passed'
                : 'Execution Verification Status'}
            </span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {summary.stepsCompleted} of {summary.totalSteps} governed steps completed.{' '}
            {WORKSPACE_STRINGS.visibility.cotNotice}
          </div>
        </section>

        {/* Provenance v2 Lineage */}
        <section aria-label="Data Provenance" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
            <Database size={14} style={{ color: 'var(--accent)' }} />
            <span>Data Provenance ({summary.provenances.length} source record sets)</span>
          </div>

          {provCitation && (
            <div
              style={{
                fontSize: 12,
                padding: '8px 10px',
                borderRadius: 7,
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border)',
                color: 'var(--text-primary)',
              }}
            >
              {provCitation}
            </div>
          )}

          {summary.provenances.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Metadata-only or workspace-only execution (no SAP financial records read).
            </div>
          ) : (
            summary.provenances.map((p, idx) => (
              <div
                key={idx}
                style={{
                  padding: '9px 11px',
                  borderRadius: 8,
                  background: 'var(--surface-subtle)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  fontSize: 11.5,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ color: 'var(--text-primary)' }}>{p.sourceSystem}</strong>
                  <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                    {p.isSynthetic ? 'SYNTHETIC' : 'LIVE'} · tier:{p.environmentTier}
                  </span>
                </div>
                <div className="font-mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  API: {p.apiName} ({p.apiVersion}) · Records: {p.recordCount} · Freshness: {p.freshness.stale ? 'stale' : `${p.freshness.ageSeconds}s age`}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  Retrieved: {new Date(p.retrievedAt).toLocaleString()}
                </div>
              </div>
            ))
          )}
        </section>

        {/* Metric Versions & Formula Definitions */}
        {(summary.metricVersions.length > 0 || metricDef?.explanation) && (
          <section aria-label="Metric Versions" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
              <BookOpen size={14} style={{ color: 'var(--accent)' }} />
              <span>Governed Semantic Definitions</span>
            </div>
            {summary.metricVersions.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {summary.metricVersions.map((m) => (
                  <span
                    key={m.metricId}
                    className="font-mono"
                    style={{
                      fontSize: 11,
                      padding: '3px 8px',
                      borderRadius: 6,
                      background: 'var(--surface-subtle)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {m.metricId} v{m.version}
                  </span>
                ))}
              </div>
            )}
            {metricDef?.explanation && (
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {metricDef.explanation}
              </div>
            )}
          </section>
        )}

        {/* Data Quality Flags */}
        {summary.qualityFlags.length > 0 && (
          <section aria-label="Data Quality Warnings" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: 'var(--warning)' }}>
              <AlertTriangle size={14} />
              <span>Data Quality Flags ({summary.qualityFlags.length})</span>
            </div>
            {summary.qualityFlags.map((qf, i) => (
              <div
                key={i}
                style={{
                  fontSize: 11.5,
                  padding: '7px 10px',
                  borderRadius: 7,
                  background: 'var(--warning-subtle)',
                  border: '1px solid var(--warning-border)',
                  color: 'var(--text-primary)',
                }}
              >
                <strong className="font-mono">{qf.code}</strong> ({qf.severity}): {qf.message}
              </div>
            ))}
          </section>
        )}

        {/* Governed Tools Executed */}
        <section aria-label="Governed Tools" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
            <ShieldCheck size={14} style={{ color: 'var(--accent)' }} />
            <span>Governed Tools ({run.steps.length})</span>
          </div>
          {run.steps.map((s) => (
            <div
              key={`${s.revision}-${s.stepId}`}
              style={{
                padding: '7px 10px',
                borderRadius: 7,
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border)',
                fontSize: 11.5,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span className="font-mono" style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                  #{s.stepNumber} {s.tool}
                </span>
                <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                  {s.status}{s.durationMs !== null ? ` · ${s.durationMs}ms` : ''}
                </span>
              </div>
              <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{s.purpose}</div>
            </div>
          ))}
        </section>

        {/* Plan Revisions */}
        {run.revisions.length > 0 && (
          <section aria-label="Plan Revisions" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: 'var(--warning)' }}>
              <GitBranch size={14} />
              <span>Revisions ({run.revisions.length})</span>
            </div>
            {run.revisions.map((rv) => (
              <div
                key={rv.revision}
                style={{
                  fontSize: 11.5,
                  padding: '7px 10px',
                  borderRadius: 7,
                  background: 'var(--surface-subtle)',
                  border: '1px solid var(--border)',
                }}
              >
                <strong>Rev #{rv.revision}:</strong> {rv.reason}
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
};
