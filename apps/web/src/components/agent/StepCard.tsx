import React from 'react';
import type { AgentStepView } from '@sria/contracts';
import { ToolCard } from './ToolCard';

interface StepCardProps {
  step: AgentStepView;
  argsRedacted?: Record<string, unknown> | null;
  canInspectDetails?: boolean;
}

export const StepCard: React.FC<StepCardProps> = ({
  step,
  argsRedacted,
  canInspectDetails = true,
}) => {
  return (
    <ToolCard
      step={step}
      argsRedacted={argsRedacted}
      canInspectDetails={canInspectDetails}
    />
  );
};
