import type { AgentEvent, AgentRunView, RunState } from '@sria/contracts';

/**
 * Pure helper: appends new events in strictly increasing `seq` order, ignoring duplicates.
 */
export function mergeUniqueEvents(
  existing: readonly AgentEvent[],
  incoming: readonly AgentEvent[]
): AgentEvent[] {
  const bySeq = new Map<number, AgentEvent>();
  for (const e of existing) bySeq.set(e.seq, e);
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * Pure helper: derives optimistic state updates on an AgentRunView purely from
 * structured server events so UI transitions remain strictly server-driven.
 */
export function reduceRunFromEvent(
  prev: AgentRunView | null,
  event: AgentEvent
): AgentRunView | null {
  if (!prev || prev.runId !== event.runId) return prev;

  let nextState: RunState = prev.state;
  switch (event.type) {
    case 'run.started':
      nextState = 'CREATED';
      break;
    case 'goal.understood':
      nextState = 'UNDERSTANDING';
      break;
    case 'clarification.requested':
      nextState = 'AWAITING_USER';
      break;
    case 'plan.created':
      nextState = 'PLANNING';
      break;
    case 'approval.requested':
      nextState = 'AWAITING_APPROVAL';
      break;
    case 'run.paused':
      nextState = 'PAUSED';
      break;
    case 'step.started':
    case 'tool.selected':
      nextState = 'ACTING';
      break;
    case 'tool.result':
    case 'observation.evaluated':
      nextState = 'OBSERVING';
      break;
    case 'plan.revised':
      nextState = 'REPLANNING';
      break;
    case 'response.composed':
      nextState = 'RESPONDING';
      break;
    case 'run.completed':
      nextState = 'COMPLETED';
      break;
    case 'run.failed':
      nextState = 'FAILED';
      break;
    case 'run.cancelled':
      nextState = 'CANCELLED';
      break;
  }

  let nextSteps = prev.steps;
  if (event.stepId) {
    const idx = prev.steps.findIndex((s) => s.stepId === event.stepId);
    if (idx >= 0) {
      const target = prev.steps[idx]!;
      const updated = { ...target };
      if (event.type === 'step.started') {
        updated.status = 'RUNNING';
      } else if (event.type === 'tool.result') {
        updated.durationMs = event.tool?.durationMs ?? updated.durationMs;
        updated.attempt = event.tool?.attempt ?? updated.attempt;
        if (event.outputDigest) updated.outputDigest = event.outputDigest;
      } else if (event.type === 'observation.evaluated') {
        const v = String(event.outputDigest?.verdict ?? event.status);
        updated.verdict = v;
        updated.verdictReason = event.summary;
        if (v === 'CONTINUE' || v === 'FINISH') updated.status = 'COMPLETED';
        else if (v === 'FAIL') updated.status = 'FAILED';
      }
      nextSteps = [...prev.steps.slice(0, idx), updated, ...prev.steps.slice(idx + 1)];
    }
  }

  return {
    ...prev,
    state: nextState,
    usage: event.budget,
    steps: nextSteps,
    ...(event.type === 'response.composed' && !prev.finalAnswer ? { finalAnswer: event.summary } : {}),
    ...(event.type === 'run.failed' ? { failureReason: event.summary } : {}),
  };
}

