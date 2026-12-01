import React from 'react';
import { Ban, Pause, Play, RotateCcw } from 'lucide-react';
import type { AgentRunView } from '@sria/contracts';
import { TERMINAL_RUN_STATES } from '@sria/contracts';
import { buildWaitingAnnouncement } from './hitl-format';

export interface RunControlsProps {
  run: AgentRunView;
  onPause?: (runId: string) => void;
  onResume?: (runId: string) => void;
  onCancel?: (runId: string) => void;
  onRetry?: (runId: string) => void;
  onRetryStep?: (runId: string, stepId: string) => void;
}

/**
 * Accessible HITL Run Controls + Live Status Announcer (G2-08.5 / G2-08.7).
 */
export const RunControls: React.FC<RunControlsProps> = ({
  run,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onRetryStep,
}) => {
  const isTerminal = TERMINAL_RUN_STATES.has(run.state);
  const canPause = !isTerminal && run.state !== 'PAUSED' && run.state !== 'AWAITING_APPROVAL' && run.state !== 'AWAITING_USER';
  const canResume = run.state === 'PAUSED';
  const failedStep = run.steps.find((s) => s.status === 'FAILED');
  const waitingAnnouncement = buildWaitingAnnouncement(run);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        role="toolbar"
        aria-label="Run execution controls"
        style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
      >
        {canPause && onPause && (
          <button
            type="button"
            data-testid="run-pause-btn"
            aria-label="Pause run at step boundary"
            onClick={() => onPause(run.runId)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11.5,
              fontWeight: 650,
              padding: '4px 10px',
              borderRadius: 6,
              background: 'var(--warning-subtle)',
              color: 'var(--warning)',
              border: '1px solid var(--warning-border)',
              cursor: 'pointer',
            }}
          >
            <Pause size={12} />
            <span>Pause</span>
          </button>
        )}

        {canResume && onResume && (
          <button
            type="button"
            data-testid="run-resume-btn"
            aria-label="Resume paused run"
            onClick={() => onResume(run.runId)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11.5,
              fontWeight: 650,
              padding: '4px 10px',
              borderRadius: 6,
              background: 'var(--accent)',
              color: 'var(--accent-contrast)',
              border: 'none',
              cursor: 'pointer',
            }}
          >
            <Play size={12} />
            <span>Resume</span>
          </button>
        )}

        {!isTerminal && onCancel && (
          <button
            type="button"
            data-testid="run-cancel-btn"
            aria-label="Cancel active run"
            onClick={() => onCancel(run.runId)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11.5,
              fontWeight: 650,
              padding: '4px 10px',
              borderRadius: 6,
              background: 'var(--negative-subtle)',
              color: 'var(--negative)',
              border: '1px solid var(--negative-border)',
              cursor: 'pointer',
            }}
          >
            <Ban size={12} />
            <span>Cancel Run</span>
          </button>
        )}

        {failedStep && onRetryStep && (
          <button
            type="button"
            data-testid="run-retry-step-btn"
            aria-label={`Retry failed step ${failedStep.stepId}`}
            onClick={() => onRetryStep(run.runId, failedStep.stepId)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11.5,
              fontWeight: 650,
              padding: '4px 10px',
              borderRadius: 6,
              background: 'var(--surface-subtle)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border)',
              cursor: 'pointer',
            }}
          >
            <RotateCcw size={12} />
            <span>Retry Step ({failedStep.tool})</span>
          </button>
        )}

        {(run.state === 'FAILED' || run.state === 'CANCELLED') && onRetry && (
          <button
            type="button"
            data-testid="run-retry-btn"
            aria-label="Retry run"
            onClick={() => onRetry(run.runId)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11.5,
              fontWeight: 650,
              padding: '4px 10px',
              borderRadius: 6,
              background: 'var(--accent)',
              color: 'var(--accent-contrast)',
              border: 'none',
              cursor: 'pointer',
            }}
          >
            <RotateCcw size={12} />
            <span>Retry Run</span>
          </button>
        )}
      </div>

      {/* Screen-reader live region announcing HITL pause/approval states */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="run-waiting-live-region"
        style={
          waitingAnnouncement
            ? {
                padding: '7px 11px',
                borderRadius: 7,
                background: 'var(--warning-subtle)',
                border: '1px solid var(--warning-border)',
                color: 'var(--warning)',
                fontSize: 12,
                fontWeight: 600,
              }
            : { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0,0,0,0)' }
        }
      >
        {waitingAnnouncement}
      </div>
    </div>
  );
};

