import React from 'react';
import { AlertTriangle, Cpu, FlaskConical, History, Info, Radio, ShieldAlert } from 'lucide-react';
import type { AgentEvent, AgentRunView } from '@sria/contracts';
import {
  deriveFailureNotice,
  deriveModelBadge,
  deriveSafeModeBanner,
  type ModelBadgeMode,
} from './workspace-format';

/**
 * G2-16 presentation pieces. Every string is rendered as a React text node (never HTML),
 * and every meaning is carried by words and shape (icon + border style), not colour alone.
 */

const MODE_ICON: Record<ModelBadgeMode, React.ReactNode> = {
  mock: <FlaskConical size={12} aria-hidden="true" />,
  replay: <History size={12} aria-hidden="true" />,
  live: <Radio size={12} aria-hidden="true" />,
  unknown: <Info size={12} aria-hidden="true" />,
};

export interface ModelBadgeProps {
  run: Pick<AgentRunView, 'modelInfo'> | null | undefined;
  /** compact hides the description sentence (used in tight headers). */
  compact?: boolean;
}

/** MOCK / REPLAY / LIVE badge with provider, model names, cost estimate and tokens. */
export const ModelBadge: React.FC<ModelBadgeProps> = ({ run, compact = false }) => {
  const view = deriveModelBadge(run);
  return (
    <div
      data-testid="model-badge"
      data-model-mode={view.mode}
      role="group"
      aria-label={view.ariaLabel}
      className={`sria-model-badge sria-model-badge--${view.mode}`}
    >
      <div className="sria-model-badge__row">
        <span className="sria-model-badge__pill" data-testid="model-badge-label">
          {MODE_ICON[view.mode]}
          <span>{view.label}</span>
        </span>
        {view.provider && (
          <span className="sria-model-badge__meta" data-testid="model-badge-provider">
            <Cpu size={11} aria-hidden="true" /> Provider: <strong>{view.provider}</strong>
          </span>
        )}
      </div>
      {(view.goalModel || view.plannerModel) && (
        <div className="sria-model-badge__models font-mono" data-testid="model-badge-models">
          {view.goalModel && <span>Goal model: {view.goalModel}</span>}
          {view.plannerModel && <span>Planner model: {view.plannerModel}</span>}
        </div>
      )}
      {(view.costText || view.tokensText) && (
        <div className="sria-model-badge__usage font-mono" data-testid="model-badge-cost">
          {view.costText && <span>Run cost: {view.costText}</span>}
          {view.tokensText && <span>{view.tokensText}</span>}
        </div>
      )}
      {!compact && (
        <div className="sria-model-badge__desc" data-testid="model-badge-desc">
          {view.description}
        </div>
      )}
    </div>
  );
};

export interface SafeModeBannerProps {
  run: Pick<AgentRunView, 'modelInfo'> | null | undefined;
  events?: readonly AgentEvent[];
}

/** Polite live-region banner: the planner fell back to the rule-based template planner. */
export const SafeModeBanner: React.FC<SafeModeBannerProps> = ({ run, events }) => {
  const banner = deriveSafeModeBanner(run, events);
  if (!banner) return null;
  return (
    <div
      data-testid="safe-mode-banner"
      role="status"
      aria-live="polite"
      className="sria-safe-mode-banner"
    >
      <AlertTriangle size={15} aria-hidden="true" className="sria-safe-mode-banner__icon" />
      <div>
        <strong>Safe mode.</strong> <span data-testid="safe-mode-message">{banner.message}</span>
      </div>
    </div>
  );
};

export interface StepRationaleProps {
  text: string | null | undefined;
  stepLabel?: string;
}

/** Secondary "Why" line under a step. Plain text, labelled for assistive tech; absent text renders nothing. */
export const StepRationale: React.FC<StepRationaleProps> = ({ text, stepLabel }) => {
  if (!text) return null;
  return (
    <p
      data-testid="step-rationale"
      className="sria-step-rationale"
      aria-label={stepLabel ? `Why this step (${stepLabel})` : 'Why this step'}
    >
      <span className="sria-step-rationale__label" aria-hidden="true">Why:</span> <span>{text}</span>
    </p>
  );
};

export interface RunFailureNoticeProps {
  run: Pick<AgentRunView, 'state' | 'failureCode' | 'failureReason'> | null | undefined;
}

/** Failed/cancelled notice showing the backend's readable reason (including cost/usage-cap stops). */
export const RunFailureNotice: React.FC<RunFailureNoticeProps> = ({ run }) => {
  const view = deriveFailureNotice(run);
  if (!view || !run) return null;
  const cancelled = run.state === 'CANCELLED';
  return (
    <div
      role="alert"
      data-testid="run-failure-notice"
      className={`sria-failure-notice ${cancelled ? 'sria-failure-notice--cancelled' : ''}`}
    >
      {cancelled ? (
        <AlertTriangle size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
      ) : (
        <ShieldAlert size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
      )}
      <div style={{ flex: 1 }}>
        <div style={{ fontWeight: 700 }}>{view.title}</div>
        <div style={{ marginTop: 2 }}>{view.reason}</div>
        {view.hint && (
          <div data-testid="run-failure-hint" style={{ marginTop: 4, fontSize: 11.5 }}>
            {view.hint}
          </div>
        )}
      </div>
    </div>
  );
};
