# Code tour: ten stops

Follow one request from the screen to the answer. Each stop names the files, the system, one question and where to check your answer (`docs/learning/EXERCISES.md` has the expected outputs). Read `HOW-THE-AGENT-RUNS.md` first (10 minutes). Run commands from the repository root.

| # | Stop | System | Files |
|---|---|---|---|
| 1 | The shapes everyone agrees on | Contracts | `packages/contracts/src/agent-run.ts`, `plan.ts`, `tool-manifest.ts` |
| 2 | The front door and who you are | Security + SAP CAP | `apps/cap/srv/agent/agent-service.cds`, `agent-service.ts`, `apps/cap/srv/lib/auth/auth-guard.ts` |
| 3 | Understanding the sentence | AI | `apps/cap/srv/ai/goal/goal-service.ts`, `small-talk.ts`, `injection-guard.ts` |
| 4 | Making a plan | AI | `apps/cap/srv/agent/planner/template-planner.ts`, `llm-planner.ts` |
| 5 | Checking the plan and deciding what is allowed | Security | `apps/cap/srv/agent/runtime/plan-validator.ts`, `policy/decision-point.ts`, `policy/policy-table.ts` |
| 6 | Doing one step | AI runtime | `apps/cap/srv/agent/runtime/executor.ts`, `budgets.ts`, `tools/manifest.ts` |
| 7 | Where the numbers come from | SAP and data | `apps/cap/srv/agent/tools/finance/get-finance-metrics.ts`, `apps/cap/srv/dataproduct/financial-performance.ts`, `apps/cap/srv/semantic/catalog.ts` |
| 8 | Checking the result and the answer | AI + Security | `runtime/observer.ts`, `composer/grounding-verifier.ts` |
| 9 | The conductor | AI runtime | `runtime/run-engine.ts` (read `_driveRun` and `_executePlanLoop` only), `state-machine.ts` |
| 10 | Seeing it on screen and proving it | UI + Tests | `apps/web/src/hooks/useAgentRun.ts`, `apps/web/src/components/agent/StepCard.tsx`, `tests/agent/golden-trace.test.ts` |

## What to take from each stop
1. A run, a plan and a tool are plain data with strict schemas. Nothing is free text.
2. The role comes from the login, not from what you type.
3. A sentence becomes a goal before anything runs; unsafe or off-topic text never reaches tools.
4. The plan is only a proposal, whether rules or a model wrote it.
5. Code, not the model, decides what is allowed, from trusted facts.
6. Every step runs under a timeout, a retry rule and a budget.
7. Numbers come from deterministic code. The model never calculates.
8. An answer is only released if every figure matches a tool result.
9. The run engine just conducts: it moves between states and calls the parts above.
10. A recorded trace of each scenario guards against behaviour changing by accident.

If a stop confused you, write down the stop number and the question you could not answer; that is the note to send back (guide G-LRN-1).
