/**
 * Server-Side Execution Budgets & Stop Conditions (G2-05).
 *
 * All budgets are enforced strictly on the backend. Exceeding any budget
 * stops the run with FAILED(BUDGET_*) and a user-readable reason.
 */
import type { RunBudget, RunBudgetUsage, RunFailureCode } from '@sria/contracts';
import { RunBudgetSchema } from '@sria/contracts';

export class BudgetExceededError extends Error {
  readonly failureCode: RunFailureCode;
  constructor(failureCode: RunFailureCode, message: string) {
    super(message);
    this.name = 'BudgetExceededError';
    this.failureCode = failureCode;
  }
}

export const DEFAULT_RUN_BUDGET: RunBudget = RunBudgetSchema.parse({});

export class BudgetTracker {
  readonly limits: RunBudget;
  private readonly _startedMs: number;
  private readonly _now: () => number;
  private _steps = 0;
  private _toolCalls = 0;
  private _replans = 0;
  private _modelCalls = 0;
  private _tokens = 0;

  constructor(limits: Partial<RunBudget> = {}, now: () => number = Date.now, startedMs?: number) {
    this.limits = RunBudgetSchema.parse(limits);
    this._now = now;
    this._startedMs = startedMs ?? now();
  }

  static fromUsage(limits: Partial<RunBudget>, usage: Partial<RunBudgetUsage>, now: () => number = Date.now): BudgetTracker {
    const t = new BudgetTracker(limits, now, now() - (usage.elapsedMs ?? 0));
    t._steps = usage.steps ?? 0;
    t._toolCalls = usage.toolCalls ?? 0;
    t._replans = usage.replans ?? 0;
    t._modelCalls = usage.modelCalls ?? 0;
    t._tokens = usage.tokens ?? 0;
    return t;
  }

  elapsedMs(): number {
    return Math.max(0, this._now() - this._startedMs);
  }

  remainingWallMs(): number {
    return Math.max(0, this.limits.runTimeoutMs - this.elapsedMs());
  }

  snapshot(): RunBudgetUsage {
    return {
      steps: this._steps,
      toolCalls: this._toolCalls,
      replans: this._replans,
      modelCalls: this._modelCalls,
      tokens: this._tokens,
      elapsedMs: this.elapsedMs()
    };
  }

  checkWallClock(): void {
    if (this.elapsedMs() >= this.limits.runTimeoutMs) {
      throw new BudgetExceededError(
        'BUDGET_TIME',
        `Run exceeded the wall-clock limit of ${Math.round(this.limits.runTimeoutMs / 1000)}s.`
      );
    }
  }

  checkPlanSteps(stepCount: number): void {
    if (stepCount > this.limits.maxSteps) {
      throw new BudgetExceededError(
        'BUDGET_STEPS',
        `Plan has ${stepCount} steps, which exceeds the maximum of ${this.limits.maxSteps} steps per run.`
      );
    }
  }

  consumeStep(): void {
    this.checkWallClock();
    if (this._steps + 1 > this.limits.maxSteps) {
      throw new BudgetExceededError(
        'BUDGET_STEPS',
        `Run reached the step budget (${this.limits.maxSteps} steps).`
      );
    }
    this._steps += 1;
  }

  consumeToolCall(): void {
    this.checkWallClock();
    if (this._toolCalls + 1 > this.limits.maxToolCalls) {
      throw new BudgetExceededError(
        'BUDGET_TOOL_CALLS',
        `Run reached the tool-call budget (${this.limits.maxToolCalls} tool calls).`
      );
    }
    this._toolCalls += 1;
  }

  consumeReplan(): void {
    this.checkWallClock();
    if (this._replans + 1 > this.limits.maxReplans) {
      throw new BudgetExceededError(
        'BUDGET_REPLANS',
        `Run reached the replanning limit (${this.limits.maxReplans} revisions).`
      );
    }
    this._replans += 1;
  }

  checkAndRecordModelCall(tokensInOut: number): void {
    this.checkWallClock();
    if (this._modelCalls + 1 > this.limits.maxModelCalls) {
      throw new BudgetExceededError(
        'BUDGET_MODEL_CALLS',
        `Run reached the model-call budget (${this.limits.maxModelCalls} calls).`
      );
    }
    if (this._tokens + tokensInOut > this.limits.maxTokens) {
      throw new BudgetExceededError(
        'BUDGET_TOKENS',
        `Run reached the token budget (${this.limits.maxTokens} tokens).`
      );
    }
    this._modelCalls += 1;
    this._tokens += Math.max(0, tokensInOut);
  }

  checkTokensBeforeModelCall(estimatedTokens = 0): void {
    this.checkWallClock();
    if (this._modelCalls >= this.limits.maxModelCalls) {
      throw new BudgetExceededError(
        'BUDGET_MODEL_CALLS',
        `Run reached the model-call budget (${this.limits.maxModelCalls} calls).`
      );
    }
    if (this._tokens + estimatedTokens > this.limits.maxTokens) {
      throw new BudgetExceededError(
        'BUDGET_TOKENS',
        `Run reached the token budget (${this.limits.maxTokens} tokens).`
      );
    }
  }
}

