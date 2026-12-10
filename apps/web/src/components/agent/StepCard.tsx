import React from 'react';
import type { AgentStepView } from '@sria/contracts';
import { ToolCard } from './ToolCard';

interface StepCardProps {
  step: AgentStepView;
  argsRedacted?: Record<string, unknown> | null;
  canInspectDetails?: boolean;
  /** G2-16: redacted, display-only 'why' for this step. */
  rationale?: string | null;
}

export const StepCard: React.FC<StepCardProps> = ({
  step,
  argsRedacted,
  canInspectDetails = true,
  rationale = null,
}) => {
  return (
    <ToolCard
      step={step}
      argsRedacted={argsRedacted}
      canInspectDetails={canInspectDetails}
      rationale={rationale}
    />
  );
};
