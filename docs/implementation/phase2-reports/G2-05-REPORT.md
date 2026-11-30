# Phase G2-05 Implementation Report — Agent Runtime: Plan–Act–Observe Engine & Run Inspector v1

**Status:** Complete (verified on Node `v24.18.0` via `npm run build`, `npm run typecheck`, and `npm test`)

---

## 1. Summary of Changes

### Contracts (`packages/contracts`)
- Added [`agent-run.ts`](../../../packages/contracts/src/agent-run.ts): 13-state `RunStateEnum`, `TERMINAL_RUN_STATES`, typed `RunFailureCodeEnum`, `CompletionQualityEnum`, server-side `RunBudgetSchema`, `RunBudgetUsageSchema`, `StepStatusEnum`, `AgentStepViewSchema`, `PlanRevisionViewSchema`, and `AgentRunViewSchema`.
- Added [`plan.ts`](../../../packages/contracts/src/plan.ts): `ExpectedOutputSchema`, `PlanStepSchema`, `AgentPlanSchema`, `ObserverVerdictEnum` (`CONTINUE | RETRY | REPLAN | ASK_USER | FINISH | FAIL`), `ObservationOutcomeSchema`, and `agentPlanJsonSchema()`.
- Added [`agent-event.ts`](../../../packages/contracts/src/agent-event.ts): structured `AgentEventTypeEnum`, `EventVisibilityEnum`, `EventToolMetaSchema`, and `AgentEventSchema`.
- Re-exported all three modules from [`packages/contracts/src/index.ts`](../../../packages/contracts/src/index.ts).

### Backend Persistence, Services & Runtime (`apps/cap`)
- **CDS Schema & Service Exposure**:
  - [`apps/cap/db/agent.cds`](../../../apps/cap/db/agent.cds) (imported in [`schema.cds`](../../../apps/cap/db/schema.cds)): `AgentRuns`, `AgentSteps`, `AgentEvents`, `PlanRevisions` storing metadata, state transitions, budgets, and redacted digests only (no raw ledger rows or chain-of-thought).
  - [`apps/cap/srv/agent/agent-service.cds`](../../../apps/cap/srv/agent/agent-service.cds) & [`.ts`](../../../apps/cap/srv/agent/agent-service.ts) (exposed at [`apps/cap/srv/agent-service.cds`](../../../apps/cap/srv/agent-service.cds)): `StartRun`, `GetRun`, `ListRuns`, `CancelRun`, `ProvideClarification`, `RetryRun` guarded by `@requires: ['FinanceAnalyst','FinanceManager','TenantAdmin']` and strict `(tenantId, userId)` ownership checks via `AuthGuard.tenantContext`.
- **Planners, Validator & Loop Components**:
  - [`TemplatePlanner`](../../../apps/cap/srv/agent/planner/template-planner.ts) and [`LLMPlanner`](../../../apps/cap/srv/agent/planner/llm-planner.ts) (using versioned prompt [`planning.v1.md`](../../../apps/cap/srv/ai/prompts/planning.v1.md) with deterministic fallback).
  - [`PlanValidator`](../../../apps/cap/srv/agent/runtime/plan-validator.ts): validates schema, budget fit, registered tool & caller roles, Zod tool args, semantic catalog gate & `EntityAccess`, duplicate `(tool, canonicalArgs)`, acyclic `dependsOn` DAG, and `PolicyHook`.
  - [`RunStateMachine`](../../../apps/cap/srv/agent/runtime/state-machine.ts): enforces legal transitions across 13 states with timestamp + reason history.
  - [`BudgetTracker`](../../../apps/cap/srv/agent/runtime/budgets.ts): enforces server-side `maxSteps`, `maxToolCalls`, `maxReplans`, `runTimeoutMs`, `maxModelCalls`, `maxTokens`.
  - [`IdempotencyStore`](../../../apps/cap/srv/agent/runtime/idempotency.ts): deterministic canonical hashing `sha256(runId, stepId, tool, canonicalArgs)` persisted in `AgentSteps`.
  - [`StepExecutor`](../../../apps/cap/srv/agent/runtime/executor.ts): single-step execution with per-call `AbortController`, wall-clock & tool timeouts, error classification, and transient retries with exponential backoff + jitter on retry-safe tools.
  - [`Observer`](../../../apps/cap/srv/agent/runtime/observer.ts): deterministic evaluation of output integrity, empty/mismatch expectations, authz/validation errors, and quality flags yielding `CONTINUE | RETRY | REPLAN | ASK_USER | FINISH | FAIL`.
  - [`Replanner`](../../../apps/cap/srv/agent/runtime/replanner.ts): bounded (`<= maxReplans`) plan revision with diff calculation and mandatory `PlanValidator` re-validation.
  - [`Responder`](../../../apps/cap/srv/agent/runtime/responder.ts): numeric grounding extraction and verification against observed results (`verifyNumericGrounding`), allowing at most 1 model regeneration (`response-summary.v1.md`) before deterministic templated fallback (`0` ungrounded numbers).
  - [`create_dashboard` skill](../../../apps/cap/srv/agent/skills/create-dashboard.ts) and [`RunEngine`](../../../apps/cap/srv/agent/runtime/run-engine.ts): closed-loop execution, per-user concurrency/rate limits, Decision D-10 crash/restart recovery (`recoverInterruptedRuns`), `AuditEvents` metadata trail, and `Orchestrator` delegation behind `AGENT_RUNTIME` (`on` by default, rollback to legacy via `AGENT_RUNTIME=off`).
- **Event Stream, SSE & Telemetry**:
  - [`RunEventBus`](../../../apps/cap/srv/agent/events/event-bus.ts): monotonic `seq` sequencing, argument & summary redaction via gateway `redact()`, visibility filtering, DB persistence.
  - [`registerAgentSseRoute`](../../../apps/cap/srv/agent/events/sse.ts) wired in [`server.js`](../../../apps/cap/srv/server.js): `GET /api/agent/runs/:runId/events` with CAP auth middlewares, `401/403/404` fail-closed guards, `Last-Event-ID` / `?lastEventId` resume, keepalive comments, and clean terminal stream close.
  - [`AgentTracer`](../../../apps/cap/srv/agent/runtime/telemetry.ts): hierarchical spans (`run -> step -> tool | model`) with metadata-only attributes and `isTraceComplete()`.

### Frontend Run Inspector v1 (`apps/web`)
- [`InterpretationCard.tsx`](../../../apps/web/src/components/agent/InterpretationCard.tsx): displays understood intent, company codes, period scope, metrics, and interactive clarification reply form when paused (`AWAITING_USER`).
- [`StepCard.tsx`](../../../apps/web/src/components/agent/StepCard.tsx): displays tool step number, version, purpose, status badge, retry count, duration, observer verdict, failure details, and collapsible redacted output digest.
- [`RunTimeline.tsx`](../../../apps/web/src/components/agent/RunTimeline.tsx): server-driven timeline replacing client-simulated progress, displaying live budget meters, cancel/retry controls, bounded plan revision diffs, grounded summary (`FULL | WITH_CAVEATS | DECLINED`), and ordered SSE event feed.
- [`useAgentRun.ts`](../../../apps/web/src/hooks/useAgentRun.ts) + [`agent-run-helpers.ts`](../../../apps/web/src/hooks/agent-run-helpers.ts) + [`ApiClient`](../../../apps/web/src/services/api-client.ts): SSE `EventSource` client with `Last-Event-ID` resume and automatic `GetRun` polling fallback, wired into [`useFinanceWorkspace.ts`](../../../apps/web/src/hooks/useFinanceWorkspace.ts), [`WorkflowProgressIndicator.tsx`](../../../apps/web/src/components/ai/WorkflowProgressIndicator.tsx), [`WorkspacePage.tsx`](../../../apps/web/src/pages/WorkspacePage.tsx), and [`App.tsx`](../../../apps/web/src/App.tsx).

### Documentation
- Updated [`docs/architecture/DECISIONS.md`](../../architecture/DECISIONS.md) adding accepted ADRs **ADR-008**, **ADR-009**, and **ADR-017**.
- Added [`docs/ai/AGENT-RUNTIME.md`](../../ai/AGENT-RUNTIME.md).

---

## 2. Verification & Acceptance Criteria Coverage

All checks were executed locally on Node `v24.18.0` after the final code edit:

- `npm run build` (`@sria/contracts` `tsc`, `@sria/cap` `cds build --no-ws-pack`, `@sria/web` `tsc && vite build`): **exit code 0**.
- `npm run typecheck` across all workspaces (`@sria/contracts`, `@sria/cap`, `@sria/web`): **exit code 0**.
- `npm test` across all workspaces and root tests (**0 failures, 0 skipped**):
  - `@sria/contracts`: **8 / 8 passed** (`300.57 ms`)
  - `@sria/cap`: **355 / 355 passed** (`24275.36 ms`) — includes [`http-authz.test.ts`](../../../apps/cap/test/http-authz.test.ts) extended for all 6 `AgentService` endpoints and [`agent-http-sse.test.ts`](../../../apps/cap/test/agent-http-sse.test.ts)
  - `@sria/web`: **52 / 52 passed** (`425.24 ms`) — includes [`agent-inspector.test.ts`](../../../apps/web/test/agent-inspector.test.ts)
  - Root `tests/**/*.test.ts`: **169 / 169 passed** (`11385.55 ms`) — includes [`state-machine-budgets.test.ts`](../../../tests/agent/state-machine-budgets.test.ts), [`executor-observer-recovery.test.ts`](../../../tests/agent/executor-observer-recovery.test.ts), [`grounding.test.ts`](../../../tests/agent/grounding.test.ts), and [`parity.test.ts`](../../../tests/agent/parity.test.ts)
  - **Total verified passing tests: 584 / 584**

| Criterion | Verified Evidence |
|---|---|
| `G2-05.1` State machine transitions & invalid rejection | `tests/agent/state-machine-budgets.test.ts` |
| `G2-05.2` All 6 server-side budgets (`BUDGET_*`) | `tests/agent/state-machine-budgets.test.ts` |
| `G2-05.3` Hung tool aborted via `AbortSignal` (`TOOL_TIMEOUT`) | `tests/agent/executor-observer-recovery.test.ts` |
| `G2-05.4` Transient retries w/ jitter vs non-retryable authz | `tests/agent/executor-observer-recovery.test.ts` |
| `G2-05.5` Canonical idempotency keys & dedupe | `tests/agent/executor-observer-recovery.test.ts` |
| `G2-05.6` Cancel aborts in-flight work `<= 2 s` | `tests/agent/executor-observer-recovery.test.ts` (measured ~56 ms) |
| `G2-05.7` `>= 8` observation-driven scenarios | `tests/agent/executor-observer-recovery.test.ts` |
| `G2-05.8` Bounded replanning (`<= 2`) & validation | `tests/agent/executor-observer-recovery.test.ts` |
| `G2-05.9` Numeric grounding (`0` ungrounded numbers, 1 regen + fallback) | `tests/agent/grounding.test.ts` |
| `G2-05.10` SSE `Last-Event-ID` resume & UI event-driven hook | `apps/cap/test/agent-http-sse.test.ts`, `apps/web/test/agent-inspector.test.ts` |
| `G2-05.11` Legacy vs `create_dashboard` runtime parity | `tests/agent/parity.test.ts` (6 golden entity/period cases) |
| `G2-05.12` 100% OTel trace completeness & `AuditEvents` | `tests/agent/executor-observer-recovery.test.ts`, `apps/cap/test/agent-http-sse.test.ts` |
| `G2-05.13` Crash/restart recovery (`resume` & `fail` policies) | `tests/agent/executor-observer-recovery.test.ts` (persisted SQLite file DB) |

---

## 3. Open Human Items & Environment Notes

1. **Decision D-10 Confirmation (`AGENT_INTERRUPTED_POLICY`)**: Implemented with default `'resume'` (resumes retry-safe tools at step boundary; marks `FAILED(INTERRUPTED)` under `'fail'`). Confirm production operational preference before pilot deployment.
2. **BTP / Cloud Foundry SSE Proxy Streaming**: Route sets `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, and `15s` keepalive comments, with automatic client polling fallback. Live BTP AppRouter / CF Gorouter unbuffered SSE chunking must be verified when deploying to SAP BTP.
3. **Live Browser Interactive Check**: Frontend components built cleanly and passed unit/event-state tests; interactive rendering in a live desktop browser session has not been manually opened yet.
4. **AI Model Mode**: All checks ran against deterministic `mock` fixtures (`docs/ai/PROVIDER-APPROVAL.md` remains unsigned for live external model providers).

