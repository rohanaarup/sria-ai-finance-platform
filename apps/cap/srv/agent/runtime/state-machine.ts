/**
 * Persisted Run State Machine (G2-05, ADR-008/009).
 *
 * Enforces legal state transitions across the 13 run lifecycle states.
 * Every transition records timestamp and reason; illegal transitions throw
 * InvalidRunTransitionError.
 */
import type { RunState } from '@sria/contracts';
import { TERMINAL_RUN_STATES } from '@sria/contracts';

export interface RunTransition {
  from: RunState;
  to: RunState;
  timestamp: string;
  reason: string;
}

export class InvalidRunTransitionError extends Error {
  readonly from: RunState;
  readonly to: RunState;
  constructor(from: RunState, to: RunState) {
    super(`[RunStateMachine] Illegal transition from "${from}" to "${to}".`);
    this.name = 'InvalidRunTransitionError';
    this.from = from;
    this.to = to;
  }
}

export const VALID_RUN_TRANSITIONS: Record<RunState, readonly RunState[]> = {
  CREATED: ['UNDERSTANDING', 'PLANNING', 'FAILED', 'CANCELLED'],
  UNDERSTANDING: ['AWAITING_USER', 'PLANNING', 'RESPONDING', 'FAILED', 'CANCELLED'],
  AWAITING_USER: ['UNDERSTANDING', 'FAILED', 'CANCELLED'],
  PLANNING: ['AWAITING_APPROVAL', 'ACTING', 'PAUSED', 'RESPONDING', 'FAILED', 'CANCELLED'],
  AWAITING_APPROVAL: ['PLANNING', 'ACTING', 'RESPONDING', 'FAILED', 'CANCELLED'],
  ACTING: ['OBSERVING', 'AWAITING_APPROVAL', 'PAUSED', 'FAILED', 'CANCELLED'],
  OBSERVING: ['ACTING', 'REPLANNING', 'AWAITING_USER', 'AWAITING_APPROVAL', 'PAUSED', 'RESPONDING', 'FAILED', 'CANCELLED'],
  REPLANNING: ['AWAITING_APPROVAL', 'ACTING', 'PAUSED', 'RESPONDING', 'FAILED', 'CANCELLED'],
  PAUSED: ['PLANNING', 'ACTING', 'OBSERVING', 'AWAITING_APPROVAL', 'FAILED', 'CANCELLED'],
  RESPONDING: ['COMPLETED', 'FAILED', 'CANCELLED'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: []
};

export class RunStateMachine {
  private _state: RunState;
  private readonly _transitions: RunTransition[];

  constructor(initial: RunState = 'CREATED', transitions: RunTransition[] = []) {
    this._state = initial;
    this._transitions = [...transitions];
  }

  static restore(state: RunState, transitions: RunTransition[] = []): RunStateMachine {
    return new RunStateMachine(state, transitions);
  }

  get state(): RunState {
    return this._state;
  }

  get isTerminal(): boolean {
    return TERMINAL_RUN_STATES.has(this._state);
  }

  get transitions(): readonly RunTransition[] {
    return this._transitions;
  }

  canTransitionTo(next: RunState): boolean {
    return VALID_RUN_TRANSITIONS[this._state]?.includes(next) ?? false;
  }

  transitionTo(next: RunState, reason: string, now: () => string = () => new Date().toISOString()): RunTransition {
    if (!this.canTransitionTo(next)) {
      throw new InvalidRunTransitionError(this._state, next);
    }
    const tr: RunTransition = {
      from: this._state,
      to: next,
      timestamp: now(),
      reason: reason || `Transitioned to ${next}`
    };
    this._transitions.push(tr);
    this._state = next;
    return tr;
  }
}

