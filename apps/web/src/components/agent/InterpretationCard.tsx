import React from 'react';
import { Sparkles, Building2, Calendar, BarChart3, HelpCircle, CheckCircle2 } from 'lucide-react';
import type { AgentGoal } from '@sria/contracts';

interface InterpretationCardProps {
  goal: AgentGoal | Record<string, unknown> | null | undefined;
  state?: string;
  onSubmitClarification?: (answer: string) => void;
}

const TASK_LABELS: Record<string, string> = {
  create_dashboard: 'Create Dashboard',
  answer_question: 'Answer Question',
  compare: 'Compare Entities / Periods',
  analyze_variance: 'Analyze Variance',
  explain_metric: 'Explain Metric',
  modify_dashboard: 'Modify Dashboard',
  unsupported: 'Unsupported Request',
  general_chat: 'Conversation',
};

export const InterpretationCard: React.FC<InterpretationCardProps> = ({
  goal,
  state,
  onSubmitClarification,
}) => {
  const [reply, setReply] = React.useState('');

  if (!goal) return null;
  const g = goal as AgentGoal;
  const entities = Array.isArray(g.entities) ? g.entities : [];
  const metrics = Array.isArray(g.metrics) ? g.metrics : [];
  const missing = Array.isArray(g.missingInformation) ? g.missingInformation : [];
  const fy = g.period?.fiscalYear;
  const pFrom = g.period?.periodFrom;
  const pTo = g.period?.periodTo;

  const periodLabel = fy
    ? pFrom && pTo && pFrom !== pTo
      ? `FY ${fy} P${pFrom}–P${pTo}`
      : pFrom
        ? `FY ${fy} P${pFrom}`
        : `FY ${fy}`
    : 'Not specified';

  return (
    <div
      data-testid="agent-interpretation-card"
      style={{
        background: 'var(--surface-subtle)',
        border: '1px solid var(--border)',
        borderRadius: 10,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Sparkles size={14} style={{ color: 'var(--accent)' }} />
          <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
            Understood Intent
          </span>
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: '2px 8px',
              borderRadius: 999,
              background: g.taskType === 'unsupported' ? 'var(--negative-subtle)' : 'var(--accent-subtle)',
              color: g.taskType === 'unsupported' ? 'var(--negative)' : 'var(--accent)',
              border: `1px solid ${g.taskType === 'unsupported' ? 'var(--negative-border)' : 'var(--accent-border)'}`,
            }}
          >
            {TASK_LABELS[g.taskType] ?? g.taskType}
          </span>
        </div>
        <span className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
          Goal v{g.goalVersion ?? '1'}
        </span>
      </div>

      {g.rationale && (
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
          {g.rationale}
        </p>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11.5,
            padding: '3px 9px',
            borderRadius: 6,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            color: 'var(--text-primary)',
          }}
        >
          <Building2 size={12} style={{ color: 'var(--text-tertiary)' }} />
          Companies: {entities.length > 0 ? entities.join(', ') : 'Unspecified'}
        </span>

        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11.5,
            padding: '3px 9px',
            borderRadius: 6,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            color: 'var(--text-primary)',
          }}
        >
          <Calendar size={12} style={{ color: 'var(--text-tertiary)' }} />
          Period: {periodLabel}
        </span>

        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11.5,
            padding: '3px 9px',
            borderRadius: 6,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            color: 'var(--text-primary)',
          }}
        >
          <BarChart3 size={12} style={{ color: 'var(--text-tertiary)' }} />
          Metrics: {metrics.length > 0 ? metrics.join(', ') : 'Unspecified'}
        </span>
      </div>

      {state === 'AWAITING_USER' && missing.length > 0 && (
        <div
          style={{
            marginTop: 4,
            padding: '10px 12px',
            borderRadius: 8,
            background: 'var(--warning-subtle)',
            border: '1px solid var(--warning-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 650, color: 'var(--warning)' }}>
            <HelpCircle size={14} />
            <span>Clarification Needed to Continue</span>
          </div>
          {missing.map((m, i) => (
            <div key={`${m.parameter}-${i}`} style={{ fontSize: 12, color: 'var(--text-primary)' }}>
              <div>{m.question}</div>
              {Array.isArray(m.options) && m.options.length > 0 && onSubmitClarification && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                  {m.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => onSubmitClarification(`${m.parameter}: ${opt}`)}
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        padding: '4px 10px',
                        borderRadius: 6,
                        background: 'var(--surface)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                      }}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
          {onSubmitClarification && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!reply.trim()) return;
                onSubmitClarification(reply.trim());
                setReply('');
              }}
              style={{ display: 'flex', gap: 8, marginTop: 2 }}
            >
              <input
                type="text"
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                placeholder="Type your clarification (e.g. FY 2026, company 1000)..."
                aria-label="Clarification answer"
                style={{
                  flex: 1,
                  fontSize: 12,
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--surface)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="submit"
                disabled={!reply.trim()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 12,
                  fontWeight: 650,
                  padding: '6px 12px',
                  borderRadius: 6,
                  border: 'none',
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                  cursor: reply.trim() ? 'pointer' : 'not-allowed',
                  opacity: reply.trim() ? 1 : 0.6,
                }}
              >
                <CheckCircle2 size={13} />
                <span>Resume Run</span>
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
};

