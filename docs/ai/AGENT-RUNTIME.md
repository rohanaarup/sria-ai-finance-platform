# Agent Runtime Architecture & Operations (G2-05)

## Overview
Phase G2-05 introduces the bounded, persisted **Plan–Act–Observe–Replan** runtime (`apps/cap/srv/agent/`) alongside the **Run Inspector v1** UI (`apps/web/src/components/agent/`).

```
User Prompt ─▶ AgentService.StartRun (rate + concurrency + idempotency checks)
                    │
                    ▼
           [GoalService.understand] ──missing info──▶ AWAITING_USER ──(ProvideClarification)──┐
                    │                                                                          │
                    ▼◄─────────────────────────────────────────────────────────────────────────┘
        [Planner: Template / LLM] ─▶ [PlanValidator (schema, tool, authz, DAG, policy)]
                    │
                    ▼
        ┌──▶ [StepExecutor] (1 step, AbortSignal timeout, idempotency key, budget)
        │           │
        │           ▼
        │     [Observer] ─▶ CONTINUE | RETRY (backoff+jitter) | REPLAN (<=2) | ASK_USER | FINISH | FAIL
        │           │
        └───────────┘
                    │
                    ▼
        [Responder + create_dashboard skill] (numeric grounding verify + 1 regen + deterministic fallback)
                    │
                    ▼
               COMPLETED / FAILED / CANCELLED  ──▶ SSE /api/agent/runs/:runId/events (+ GetRun polling fallback)
```

## Persistence & Privacy Model (`apps/cap/db/agent.cds`)
- `AgentRuns`: state machine state, prompt digest (redacted + hash preview), serialized `AgentGoal`, active `AgentPlan`, budget limits, budget usage, failure code/reason, completion quality, grounded `finalAnswer`, compiled `dashboardSpecJson`, `traceId`.
- `AgentSteps`: per-step metadata (`stepId`, `stepNumber`, `revision`, `tool`, redacted `argsJson`, `idempotencyKey`, `status`, `attempt`, `durationMs`, `errorCode`, `outputDigestJson`, `verdict`).
- `AgentEvents`: append-only ordered event log (`seq`, `ts`, `type`, `stepId`, `status`, redacted `summary`/`purpose`/`payloadJson`, `visibility`).
- `PlanRevisions`: bounded replan snapshots (`revision <= maxReplans`, `reason`, JSON `diffJson`, validated `planJson`).

Raw SAP financial rows and chain-of-thought are **never** stored in any agent table or emitted on SSE.

## Feature Flags & Environment Controls
| Variable | Default | Purpose |
|---|---|---|
| `AGENT_RUNTIME` | `on` | `on`: routes `Orchestrator.executeRequest` through `RunEngine`; `off`: legacy executor fallback |
| `AGENT_INTERRUPTED_POLICY` | `resume` | Crash recovery (D-10): `resume` continues retry-safe steps at boundary; `fail` marks `FAILED(INTERRUPTED)` |
| `AGENT_MAX_CONCURRENT_PER_USER` | `2` | Server-side active run cap per `(tenantId, userId)` |
| `AGENT_RATE_LIMIT_PER_MIN` | `30` | Sliding-window per-user run creation rate limit |

## Observability (`AgentTracer`)
Every run opens hierarchical OpenTelemetry-compatible spans (`run -> step -> tool | model`) tracked in `apps/cap/srv/agent/runtime/telemetry.ts` alongside `AuditEvents` records (`AGENT_RUN_STARTED`, `AGENT_RUN_AWAITING_USER`, `AGENT_RUN_COMPLETED`, `AGENT_RUN_CANCELLED`, `AGENT_RUN_FAILED`, `AGENT_RUN_INTERRUPTED`, `AGENT_RUN_RESUMED`).

## Legacy Rollback & Parity
Setting `AGENT_RUNTIME=off` reverts `Orchestrator` cleanly to `_executeLegacy`. `tests/agent/parity.test.ts` asserts identical calculated metric values, formatting, currencies, and zero-denominator flags across both modes.

