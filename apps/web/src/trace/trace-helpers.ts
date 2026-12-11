/**
 * G2-19 trace viewer helpers (pure). A recorded trace lists ordered events with no figures; each event type is explained with the file
 * that does the work and the system it belongs to. Learn mode shows that label; the captions are plain language.
 */
import { AgentEventTypeEnum } from '@sria/contracts';

export type SystemLabel = 'AI' | 'SAP and data' | 'Security' | 'UI' | 'AI runtime';
export interface TraceEvent { type: string; stepId?: string; status?: string; tool?: string }
export interface TraceRecord { scenario: string; title: string; request: string; source: string; state: string; steps: Array<{ stepId: string; tool: string; status: string }>; events: TraceEvent[] }
export interface EventExplanation { system: SystemLabel; file: string; caption: string }

export const EVENT_EXPLANATIONS: Record<string, EventExplanation> = {
  'run.started': { system: 'Security', file: 'apps/cap/srv/agent/agent-service.ts', caption: 'The request reaches the backend. Your login, role and company are checked before anything else happens.' },
  'goal.understood': { system: 'AI', file: 'apps/cap/srv/ai/goal/goal-service.ts', caption: 'The sentence is turned into a structured goal: what you want, for which company and period.' },
  'plan.created': { system: 'AI', file: 'apps/cap/srv/agent/planner/template-planner.ts', caption: 'A plan of steps is proposed, then checked by the plan validator and the policy engine.' },
  'step.started': { system: 'AI runtime', file: 'apps/cap/srv/agent/runtime/run-engine.ts', caption: 'The run engine starts the next step under its time and budget limits.' },
  'tool.selected': { system: 'Security', file: 'apps/cap/srv/agent/policy/decision-point.ts', caption: 'A tool is chosen. The policy engine has already decided from trusted facts that this tool may run.' },
  'tool.result': { system: 'SAP and data', file: 'apps/cap/srv/agent/runtime/executor.ts', caption: 'The tool ran and returned numbers from deterministic code. The model never calculates.' },
  'observation.evaluated': { system: 'AI runtime', file: 'apps/cap/srv/agent/runtime/observer.ts', caption: 'The observer checks the result: enough records, the right company, the right metric?' },
  'plan.revised': { system: 'AI runtime', file: 'apps/cap/srv/agent/runtime/replanner.ts', caption: 'The result was not good enough, so the plan was revised (a limited number of times).' },
  'approval.requested': { system: 'Security', file: 'apps/cap/srv/agent/approvals/approval-service.ts', caption: 'A person must approve this exact action before it can run.' },
  'approval.resolved': { system: 'Security', file: 'apps/cap/srv/agent/approvals/binding.ts', caption: 'The approval was decided; it only counts if it matches the exact arguments.' },
  'clarification.requested': { system: 'AI', file: 'apps/cap/srv/ai/goal/goal-service.ts', caption: 'Something is missing (for example the year), so the run asks you instead of guessing.' },
  'run.paused': { system: 'AI runtime', file: 'apps/cap/srv/agent/runtime/run-engine.ts', caption: 'The run was paused at a step boundary.' },
  'run.cancelled': { system: 'AI runtime', file: 'apps/cap/srv/agent/runtime/run-engine.ts', caption: 'The run was stopped by a person or a timeout.' },
  'response.composed': { system: 'Security', file: 'apps/cap/srv/agent/composer/grounding-verifier.ts', caption: 'The answer is written, and every figure in it is checked against a tool result.' },
  'run.completed': { system: 'AI runtime', file: 'apps/cap/srv/agent/runtime/run-engine.ts', caption: 'The run finished and the answer is shown with its evidence.' },
  'run.failed': { system: 'AI runtime', file: 'apps/cap/srv/agent/runtime/run-engine.ts', caption: 'The run stopped with a typed reason that is shown to you.' }
};

export const KNOWN_EVENT_TYPES: readonly string[] = AgentEventTypeEnum.options;

export function explain(e: TraceEvent): EventExplanation {
  return EVENT_EXPLANATIONS[e.type] ?? { system: 'AI runtime', file: 'apps/cap/srv/agent/runtime/run-engine.ts', caption: 'An event the viewer has no explanation for.' };
}
export function stepLabel(e: TraceEvent): string { return e.tool ? `${e.type} (${e.tool})` : e.stepId ? `${e.type} (${e.stepId})` : e.type; }
/** index clamp for next/previous */
export function moveIndex(i: number, delta: number, length: number): number { return Math.max(0, Math.min(Math.max(0, length - 1), i + delta)); }
export function systemsUsed(t: TraceRecord): SystemLabel[] { return [...new Set(t.events.map((e) => explain(e).system))]; }
