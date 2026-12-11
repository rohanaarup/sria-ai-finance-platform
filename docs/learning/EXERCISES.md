# Exercises (one per stop)

Run from the repository root. "Expected" lines were produced on the recorded mock setup (synthetic data, no model).

1. **How many run states exist?** Open `packages/contracts/src/agent-run.ts`, find `RunStateEnum`. *Expected:* 13 (CREATED to CANCELLED). Which three are final? *COMPLETED, FAILED, CANCELLED.*
2. **Which role may switch a capability on?** Search `SetCapability` in `apps/cap/srv/agent/agent-service.ts`. *Expected:* `TenantAdmin`.
3. **What does "hello" do?** Look at `matchSmallTalk` in `apps/cap/srv/ai/goal/small-talk.ts`. *Expected:* a fixed greeting reply, no model call; "what is revenue for 1000" returns `null` (a real request).
4. **Which tools does "Compare revenue of company 1000 and 2000 for 2026" plan?** Open `tests/fixtures/traces/comparison.json`. *Expected:* `compare_entities`, then `get_data_provenance`.
5. **Is `share_dashboard` allowed for a FinanceManager?** Read `policy/policy-table.ts` rule `POL-SENSITIVE-SHARE`. *Expected:* REQUIRE_APPROVAL, `APPROVAL_SENSITIVE_SHARE`, a second person must approve. And `get_finance_metrics` for a FinanceAnalyst? *ALLOW, `ALLOW_READ_LOW_RISK`.*
6. **What are the default per-run limits?** See `RunBudgetSchema` in `packages/contracts/src/agent-run.ts`. *Expected:* 8 steps, 12 tool calls, 2 replans, 10 model calls, 60000 tokens, 120 s.
7. **Where does a revenue figure come from?** Follow `get-finance-metrics.ts` to `dataproduct/financial-performance.ts`. Name the file that defines what "total revenue" means. *Expected:* the semantic layer, `apps/cap/srv/semantic/catalog.ts` with the metric definitions in `apps/cap/db/data/`.
8. **What happens to an answer containing a figure no tool returned?** Read `composer/grounding-verifier.ts`. *Expected:* it is not released as written: the answer is regenerated once, then a deterministic answer is used.
9. **Which states does a successful one-step run pass through?** Open `tests/fixtures/traces/single-metric.json` and read the event types. *Expected:* run.started, goal.understood, plan.created, step.started, tool.selected, tool.result, observation.evaluated, response.composed, run.completed (9 events in all).
10. **Prove nothing changed.** Run `node --test tests/agent/golden-trace.test.ts`. *Expected:* 5 pass. Then change a tool name in `tests/fixtures/traces/anomaly.json` and run it again. *Expected:* 1 fails, naming `anomaly`. Undo your edit.

Bonus: run `node scripts/check-folder-readmes.mjs`. *Expected:* `folder READMEs and code map: OK`.
