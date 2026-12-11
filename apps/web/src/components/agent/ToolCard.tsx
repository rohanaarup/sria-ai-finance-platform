import React from 'react';
import {
  CheckCircle2,
  XCircle,
  Loader2,
  Clock,
  RefreshCw,
  Ban,
  Eye,
  ChevronDown,
  ChevronRight,
  ShieldCheck,
} from 'lucide-react';
import type { AgentStepView } from '@sria/contracts';
import { StepRationale } from './ModelInfoPanel';
import { CitationChips } from './CitationChips';

export interface ToolCardProps {
  step: AgentStepView;
  argsRedacted?: Record<string, unknown> | null;
  canInspectDetails?: boolean;
  /** G2-16: redacted, display-only 'why' for this step (plain text). */
  rationale?: string | null;
}

const STATUS_STYLE: Record<
  AgentStepView['status'],
  { label: string; color: string; bg: string; border: string }
> = {
  PENDING: { label: 'Pending', color: 'var(--text-tertiary)', bg: 'var(--bg-subtle)', border: 'var(--border)' },
  RUNNING: { label: 'Running', color: 'var(--accent)', bg: 'var(--accent-subtle)', border: 'var(--accent-border)' },
  COMPLETED: { label: 'Completed', color: 'var(--positive)', bg: 'var(--positive-subtle)', border: 'var(--positive-border)' },
  FAILED: { label: 'Failed', color: 'var(--negative)', bg: 'var(--negative-subtle)', border: 'var(--negative-border)' },
  CANCELLED: { label: 'Cancelled', color: 'var(--warning)', bg: 'var(--warning-subtle)', border: 'var(--warning-border)' },
  SKIPPED: { label: 'Skipped', color: 'var(--text-tertiary)', bg: 'var(--surface-subtle)', border: 'var(--border)' },
};

function renderStatusIcon(status: AgentStepView['status']) {
  switch (status) {
    case 'COMPLETED':
      return <CheckCircle2 size={15} style={{ color: 'var(--positive)' }} />;
    case 'FAILED':
      return <XCircle size={15} style={{ color: 'var(--negative)' }} />;
    case 'RUNNING':
      return <Loader2 size={15} className="animate-spin" style={{ color: 'var(--accent)' }} />;
    case 'CANCELLED':
      return <Ban size={15} style={{ color: 'var(--warning)' }} />;
    default:
      return <Clock size={15} style={{ color: 'var(--text-tertiary)' }} />;
  }
}

export const ToolCard: React.FC<ToolCardProps> = ({
  step,
  argsRedacted,
  canInspectDetails = true,
  rationale = null,
}) => {
  const [expanded, setExpanded] = React.useState(false);
  const style = STATUS_STYLE[step.status] ?? STATUS_STYLE.PENDING;
  const retries = Math.max(0, (step.attempt ?? 1) - 1);
  const hasDetails =
    canInspectDetails &&
    ((argsRedacted && Object.keys(argsRedacted).length > 0) ||
      (step.outputDigest && Object.keys(step.outputDigest).length > 0));

  return (
    <div
      data-testid={`agent-step-card-${step.stepId}`}
      style={{
        background: 'var(--surface)',
        border: `1px solid ${step.status === 'FAILED' ? 'var(--negative-border)' : step.status === 'RUNNING' ? 'var(--accent-border)' : 'var(--border)'}`,
        borderRadius: 9,
        padding: '10px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', minWidth: 0 }}>
          {renderStatusIcon(step.status)}
          <span className="font-mono" style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-primary)' }}>
            #{step.stepNumber} · {step.tool}
          </span>
          {step.family && (
            <span
              className="font-mono"
              style={{
                fontSize: 10,
                padding: '1px 6px',
                borderRadius: 4,
                background: 'var(--surface-subtle)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border)',
              }}
            >
              {step.family}{step.priority ? ` · ${step.priority}` : ''}
            </span>
          )}
          {step.risk && (
            <span
              title={`Tool risk: ${step.risk}${step.dataClass ? ` · data: ${step.dataClass}` : ''}`}
              className="font-mono"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                fontSize: 10,
                padding: '1px 6px',
                borderRadius: 4,
                background: step.risk === 'high' ? 'var(--negative-subtle)' : 'var(--info-subtle)',
                color: step.risk === 'high' ? 'var(--negative)' : 'var(--info)',
                border: `1px solid ${step.risk === 'high' ? 'var(--negative-border)' : 'var(--info-border)'}`,
              }}
            >
              <ShieldCheck size={10} />
              {step.risk}
            </span>
          )}
          {step.revision > 0 && (
            <span
              className="font-mono"
              style={{
                fontSize: 10,
                padding: '1px 6px',
                borderRadius: 4,
                background: 'var(--info-subtle)',
                color: 'var(--info)',
                border: '1px solid var(--info-border)',
              }}
            >
              rev {step.revision}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {retries > 0 && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 10.5,
                padding: '2px 7px',
                borderRadius: 999,
                background: 'var(--warning-subtle)',
                color: 'var(--warning)',
                border: '1px solid var(--warning-border)',
              }}
            >
              <RefreshCw size={10} />
              {retries} {retries === 1 ? 'retry' : 'retries'}
            </span>
          )}
          {step.durationMs !== null && step.durationMs !== undefined && (
            <span className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
              {step.durationMs}ms
            </span>
          )}
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 650,
              padding: '2px 8px',
              borderRadius: 999,
              background: style.bg,
              color: style.color,
              border: `1px solid ${style.border}`,
            }}
          >
            {style.label}
          </span>
        </div>
      </div>

      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
        {step.purpose}
      </div>

      <StepRationale text={rationale} stepLabel={`step ${step.stepNumber}, ${step.tool}`} />

      {step.verdict && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)' }}>
          <Eye size={12} style={{ color: 'var(--info)', flexShrink: 0 }} />
          <span className="font-mono" style={{ fontWeight: 650, color: 'var(--info)' }}>
            Observer: {step.verdict}
          </span>
          {step.verdictReason && <span>— {step.verdictReason}</span>}
        </div>
      )}

      {step.errorMessage && (
        <div
          style={{
            fontSize: 11.5,
            color: 'var(--negative)',
            background: 'var(--negative-subtle)',
            border: '1px solid var(--negative-border)',
            borderRadius: 6,
            padding: '5px 8px',
          }}
        >
          {step.errorCode ? `[${step.errorCode}] ` : ''}
          {step.errorMessage}
        </div>
      )}

      <CitationChips digest={step.outputDigest} />

      {hasDetails && (
        <div>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              background: 'none',
              border: 'none',
              padding: 0,
              fontSize: 11,
              color: 'var(--text-tertiary)',
              cursor: 'pointer',
            }}
          >
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>Inputs & output digest</span>
          </button>
          {expanded && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
              {argsRedacted && Object.keys(argsRedacted).length > 0 && (
                <div>
                  <div className="font-mono" style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 2 }}>
                    Redacted Inputs
                  </div>
                  <pre
                    className="font-mono"
                    style={{
                      margin: 0,
                      padding: '6px 8px',
                      fontSize: 10.5,
                      background: 'var(--surface-subtle)',
                      borderRadius: 6,
                      border: '1px solid var(--border)',
                      overflowX: 'auto',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {JSON.stringify(argsRedacted, null, 2)}
                  </pre>
                </div>
              )}
              {step.outputDigest && Object.keys(step.outputDigest).length > 0 && (
                <div>
                  <div className="font-mono" style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 2 }}>
                    Allowlisted Output Digest
                  </div>
                  <pre
                    className="font-mono"
                    style={{
                      margin: 0,
                      padding: '6px 8px',
                      fontSize: 10.5,
                      background: 'var(--surface-subtle)',
                      borderRadius: 6,
                      border: '1px solid var(--border)',
                      overflowX: 'auto',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {JSON.stringify(step.outputDigest, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

