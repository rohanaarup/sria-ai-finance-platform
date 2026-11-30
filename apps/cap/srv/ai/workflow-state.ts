import type { RunState } from '@sria/contracts';

/**
 * Legacy Workflow State Machine & Transition Types (Phase 7).
 *
 * Replaced at runtime by the persisted 13-state `RunStateMachine` in
 * `srv/agent/runtime/state-machine.ts` when `AGENT_RUNTIME=on` (G2-05).
 * Retained for legacy fallback (`AGENT_RUNTIME=off`) and trace compatibility.
 */

export type WorkflowState =
  | 'INITIALIZED'
  | 'INTERPRETING'
  | 'VALIDATING_REQUEST'
  | 'PLANNING'
  | 'AUTHORIZING_PLAN'
  | 'EXECUTING_TOOLS'
  | 'VALIDATING_RESULTS'
  | 'COMPLETED'
  | 'FAILED';

export interface StateTransition {
  from: WorkflowState;
  to: WorkflowState;
  timestamp: string;
  reason?: string;
}

export class WorkflowStateMachine {
  private _currentState: WorkflowState = 'INITIALIZED';
  private readonly _transitions: StateTransition[] = [];

  get currentState(): WorkflowState {
    return this._currentState;
  }

  get transitions(): readonly StateTransition[] {
    return this._transitions;
  }

  /**
   * Maps G2-05 RunState values onto legacy WorkflowState names for backwards-compatible traces.
   */
  static mapRunState(state: RunState): WorkflowState {
    switch (state) {
      case 'CREATED':
        return 'INITIALIZED';
      case 'UNDERSTANDING':
      case 'AWAITING_USER':
        return 'INTERPRETING';
      case 'PLANNING':
      case 'REPLANNING':
        return 'PLANNING';
      case 'AWAITING_APPROVAL':
        return 'AUTHORIZING_PLAN';
      case 'ACTING':
      case 'PAUSED':
        return 'EXECUTING_TOOLS';
      case 'OBSERVING':
      case 'RESPONDING':
        return 'VALIDATING_RESULTS';
      case 'COMPLETED':
        return 'COMPLETED';
      case 'FAILED':
      case 'CANCELLED':
        return 'FAILED';
    }
  }

  transitionTo(nextState: WorkflowState, reason?: string): void {
    const validTransitions: Record<WorkflowState, WorkflowState[]> = {
      INITIALIZED: ['INTERPRETING', 'PLANNING', 'FAILED'],
      INTERPRETING: ['VALIDATING_REQUEST', 'FAILED'],
      VALIDATING_REQUEST: ['PLANNING', 'FAILED'],
      PLANNING: ['AUTHORIZING_PLAN', 'FAILED'],
      AUTHORIZING_PLAN: ['EXECUTING_TOOLS', 'FAILED'],
      EXECUTING_TOOLS: ['VALIDATING_RESULTS', 'FAILED'],
      VALIDATING_RESULTS: ['COMPLETED', 'FAILED'],
      COMPLETED: [],
      FAILED: []
    };

    const allowed = validTransitions[this._currentState] || [];
    if (!allowed.includes(nextState)) {
      throw new Error(
        `[WorkflowStateMachine] Invalid transition from "${this._currentState}" to "${nextState}". ` +
        `Allowed next states: [${allowed.join(', ')}]`
      );
    }

    const transition: StateTransition = {
      from: this._currentState,
      to: nextState,
      timestamp: new Date().toISOString(),
      reason
    };

    this._transitions.push(transition);
    this._currentState = nextState;
  }
}

