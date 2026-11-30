/**
 * G2-05 State Machine, Server-Side Budgets, PlanValidator, & Planner Tests.
 *
 * Covers:
 *  - G2-05.1: All 13 run states, transition log with timestamp & reason, illegal transition rejection
 *  - G2-05.2: All 6 server-side budgets (steps, toolCalls, replans, wallTime, modelCalls, tokens)
 *  - PlanValidator checks: schema, tool allowlist, role authz, entity authz, DAG acyclicity, duplicates, policy hook
 *  - LLMPlanner proposal + validation + fallback to TemplatePlanner
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
  RunStateEnum,
  TERMINAL_RUN_STATES,
  type AgentPlan
} from '@sria/contracts';
import {
  RunStateMachine,
  InvalidRunTransitionError
} from '../../apps/cap/srv/agent/runtime/state-machine.ts';
import {
  BudgetTracker,
  BudgetExceededError
} from '../../apps/cap/srv/agent/runtime/budgets.ts';
import {
  PlanValidator,
  PlanValidationError
} from '../../apps/cap/srv/agent/runtime/plan-validator.ts';
import { TemplatePlanner } from '../../apps/cap/srv/agent/planner/template-planner.ts';
import { LLMPlanner } from '../../apps/cap/srv/agent/planner/llm-planner.ts';
import { RunEngine } from '../../apps/cap/srv/agent/runtime/run-engine.ts';
import { ToolRegistry } from '../../apps/cap/srv/ai/tool-registry.ts';
import { createGetFinanceMetricsTool } from '../../apps/cap/srv/ai/tools/get-finance-metrics.ts';
import { MockFinanceDataProvider } from '../../apps/cap/srv/lib/providers/mock-finance-data-provider.ts';
import { ensureSemanticLoaded } from '../../apps/cap/srv/semantic/runtime.ts';

const ANALYST_CTX = {
  organizationId: 'TENANT_A',
  userId: 'analyst',
  userRoles: ['FinanceAnalyst']
};

describe('G2-05.1 Persisted Run State Machine', () => {
  it('supports every valid lifecycle path and records timestamp + reason', () => {
    assert.equal(RunStateEnum.options.length, 13);
    assert.deepEqual([...TERMINAL_RUN_STATES].sort(), ['CANCELLED', 'COMPLETED', 'FAILED']);

    const fsm = new RunStateMachine('CREATED');
    fsm.transitionTo('UNDERSTANDING', 'Parsing goal');
    fsm.transitionTo('AWAITING_USER', 'Missing fiscal year');
    fsm.transitionTo('UNDERSTANDING', 'User provided year');
    fsm.transitionTo('PLANNING', 'Creating plan');
    fsm.transitionTo('ACTING', 'Executing step 1');
    fsm.transitionTo('OBSERVING', 'Evaluating step 1');
    fsm.transitionTo('REPLANNING', 'Empty period recovery');
    fsm.transitionTo('ACTING', 'Executing revised step');
    fsm.transitionTo('OBSERVING', 'Evaluating revised step');
    fsm.transitionTo('RESPONDING', 'Composing answer');
    fsm.transitionTo('COMPLETED', 'Done');

    assert.equal(fsm.state, 'COMPLETED');
    assert.equal(fsm.isTerminal, true);
    assert.equal(fsm.transitions.length, 11);
    for (const tr of fsm.transitions) {
      assert.ok(Date.parse(tr.timestamp) > 0);
      assert.ok(tr.reason.length > 0);
    }
  });

  it('rejects illegal transitions and transitions out of terminal states', () => {
    const fsm = new RunStateMachine('CREATED');
    assert.throws(
      () => fsm.transitionTo('COMPLETED', 'Cannot skip execution'),
      (err: unknown) => err instanceof InvalidRunTransitionError && err.from === 'CREATED' && err.to === 'COMPLETED'
    );

    fsm.transitionTo('PLANNING', 'Start plan');
    fsm.transitionTo('FAILED', 'Abort');
    assert.throws(
      () => fsm.transitionTo('ACTING', 'Cannot leave terminal state'),
      InvalidRunTransitionError
    );
  });
});

describe('G2-05.2 Server-Side Budgets & PlanValidator', () => {
  it('enforces all 6 budget dimensions with typed BUDGET_* failure codes', () => {
    const bSteps = new BudgetTracker({ maxSteps: 1 });
    bSteps.consumeStep();
    assert.throws(
      () => bSteps.consumeStep(),
      (e: unknown) => e instanceof BudgetExceededError && e.failureCode === 'BUDGET_STEPS'
    );

    const bTools = new BudgetTracker({ maxToolCalls: 1 });
    bTools.consumeToolCall();
    assert.throws(
      () => bTools.consumeToolCall(),
      (e: unknown) => e instanceof BudgetExceededError && e.failureCode === 'BUDGET_TOOL_CALLS'
    );

    const bReplans = new BudgetTracker({ maxReplans: 2 });
    bReplans.consumeReplan();
    bReplans.consumeReplan();
    assert.throws(
      () => bReplans.consumeReplan(),
      (e: unknown) => e instanceof BudgetExceededError && e.failureCode === 'BUDGET_REPLANS'
    );

    let fakeNow = 1_000;
    const bTime = new BudgetTracker({ runTimeoutMs: 500 }, () => fakeNow);
    bTime.checkWallClock();
    fakeNow = 1_500;
    assert.throws(
      () => bTime.checkWallClock(),
      (e: unknown) => e instanceof BudgetExceededError && e.failureCode === 'BUDGET_TIME'
    );

    const bModels = new BudgetTracker({ maxModelCalls: 1, maxTokens: 1000 });
    bModels.checkAndRecordModelCall(200);
    assert.throws(
      () => bModels.checkAndRecordModelCall(100),
      (e: unknown) => e instanceof BudgetExceededError && e.failureCode === 'BUDGET_MODEL_CALLS'
    );

    const bTokens = new BudgetTracker({ maxModelCalls: 5, maxTokens: 300 });
    bTokens.checkAndRecordModelCall(250);
    assert.throws(
      () => bTokens.checkTokensBeforeModelCall(100),
      (e: unknown) => e instanceof BudgetExceededError && e.failureCode === 'BUDGET_TOKENS'
    );
  });

  it('PlanValidator rejects unknown tools, cyclic dependencies, duplicate actions, unauthorized callers, and policy DENY', async () => {
    await ensureSemanticLoaded();
    const registry = new ToolRegistry();
    registry.register(createGetFinanceMetricsTool(new MockFinanceDataProvider()));
    const validator = new PlanValidator({ registry });

    const basePlan: AgentPlan = {
      planVersion: '1.0',
      planId: 'p-1',
      goalSummary: 'Test plan',
      createdBy: 'llm',
      revision: 0,
      steps: [
        {
          stepId: 'step-1',
          stepNumber: 1,
          tool: 'get_finance_metrics',
          args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] },
          purpose: 'Fetch revenue',
          dependsOn: [],
          expectedOutput: { minRecords: 1, requireEntities: ['1000'], requireMetrics: ['total_revenue'], allowEmpty: false }
        }
      ]
    };

    // Valid plan passes
    const valid = validator.validate(basePlan, ANALYST_CTX);
    assert.equal(valid.requiresApproval, false);

    // Unknown tool rejected
    assert.throws(
      () => validator.validate({
        ...basePlan,
        steps: [{ ...basePlan.steps[0]!, tool: 'drop_database' }]
      }, ANALYST_CTX),
      (e: unknown) => e instanceof PlanValidationError && e.failureCode === 'VALIDATION_ERROR'
    );

    // Cyclic dependencies rejected
    assert.throws(
      () => validator.validate({
        ...basePlan,
        steps: [
          { ...basePlan.steps[0]!, stepId: 'a', stepNumber: 1, dependsOn: ['b'] },
          { ...basePlan.steps[0]!, stepId: 'b', stepNumber: 2, args: { companyCode: '2000', fiscalYear: 2026, metrics: ['total_revenue'] }, dependsOn: ['a'] }
        ]
      }, ANALYST_CTX),
      (e: unknown) => e instanceof PlanValidationError && e.problems.some((p) => /cycl/i.test(p))
    );

    // Duplicate action rejected
    assert.throws(
      () => validator.validate({
        ...basePlan,
        steps: [
          { ...basePlan.steps[0]!, stepId: 'a', stepNumber: 1 },
          { ...basePlan.steps[0]!, stepId: 'b', stepNumber: 2 }
        ]
      }, ANALYST_CTX),
      (e: unknown) => e instanceof PlanValidationError && e.problems.some((p) => /duplicate/i.test(p))
    );

    // Unauthorized role rejected
    assert.throws(
      () => validator.validate(basePlan, { ...ANALYST_CTX, userRoles: ['Guest'] }),
      (e: unknown) => e instanceof PlanValidationError && e.failureCode === 'AUTHZ_DENIED'
    );

    // Policy DENY rejected
    const denyingValidator = new PlanValidator({
      registry,
      policyHook: () => ({ decision: 'DENY', reasonCode: 'CUSTOM_DENY', reason: 'Blocked by policy' })
    });
    assert.throws(
      () => denyingValidator.validate(basePlan, ANALYST_CTX),
      (e: unknown) => e instanceof PlanValidationError && e.failureCode === 'POLICY_DENIED'
    );
  });

  it('LLMPlanner proposes valid plan and falls back to TemplatePlanner on failure', async () => {
    await ensureSemanticLoaded();
    const registry = new ToolRegistry();
    registry.register(createGetFinanceMetricsTool(new MockFinanceDataProvider()));
    const tpl = new TemplatePlanner();
    const llmPlanner = new LLMPlanner({ registry, templatePlanner: tpl });

    const goal = {
      goalVersion: '1' as const,
      taskType: 'create_dashboard' as const,
      entities: ['1000'],
      period: { fiscalYear: 2026, periodFrom: null, periodTo: null },
      comparisonPeriod: null,
      metrics: ['total_revenue', 'net_profit'],
      dimensions: ['month' as const],
      constraints: [],
      assumptions: [],
      missingInformation: [],
      rationale: 'Show revenue and net profit for company 1000 in 2026',
      unsupportedReason: null
    };

    const res = await llmPlanner.proposePlan(goal, { tenant: 'TENANT_A', userId: 'analyst', runId: 'run-1' });
    assert.equal(res.plan.steps[0]?.tool, 'get_finance_metrics');

    const failingGw = {
      complete: async () => { throw new Error('gateway down'); }
    } as any;
    const fallbackPlanner = new LLMPlanner({ gateway: failingGw, registry, templatePlanner: tpl });
    const fb = await fallbackPlanner.proposePlan(goal, { tenant: 'TENANT_A', userId: 'analyst', runId: 'run-2' });
    assert.equal(fb.source, 'template_fallback');
    assert.equal(fb.plan.steps.length, 1);
  });

  it('RunEngine stops with FAILED(BUDGET_STEPS) when plan exceeds maxSteps budget', async () => {
    await ensureSemanticLoaded();
    const registry = new ToolRegistry();
    registry.register(createGetFinanceMetricsTool(new MockFinanceDataProvider()));
    const engine = new RunEngine({ registry });

    const view = await engine.startRun({
      prompt: 'Show revenue for company 1000 in 2026',
      ctx: ANALYST_CTX,
      budget: { maxSteps: 1 },
      prePlanned: {
        planVersion: '1.0',
        planId: 'p-budget',
        goalSummary: 'Two-step plan exceeding budget=1',
        createdBy: 'template',
        revision: 0,
        steps: [
          {
            stepId: 'step-1',
            stepNumber: 1,
            tool: 'get_finance_metrics',
            args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] },
            purpose: 'Step 1',
            dependsOn: [],
            expectedOutput: { minRecords: 1, requireEntities: ['1000'], requireMetrics: ['total_revenue'], allowEmpty: false }
          },
          {
            stepId: 'step-2',
            stepNumber: 2,
            tool: 'get_finance_metrics',
            args: { companyCode: '2000', fiscalYear: 2026, metrics: ['total_revenue'] },
            purpose: 'Step 2',
            dependsOn: ['step-1'],
            expectedOutput: { minRecords: 1, requireEntities: ['2000'], requireMetrics: ['total_revenue'], allowEmpty: false }
          }
        ]
      },
      sync: true
    });

    assert.equal(view.state, 'FAILED');
    assert.equal(view.failureCode, 'BUDGET_STEPS');
  });
});
