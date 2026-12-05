# Operations Runbook: SLOs, Cost Guardrails, Alerts & BTP Telemetry (G2-10, D-19 & D-20)

> **Status:** Accepted engineering baseline (2026-12-01). Decision **D-19** (BTP Cloud Logging / OpenTelemetry entitlement) and Decision **D-20** (production SLO & USD cost cap sign-off) remain tracked under **HUMAN STEPS** until BTP Operations & Finance sign off production bindings.

---

## 1. Service-Level Objectives & Guardrails (D-20 Baseline)

| Indicator | Telemetry Signal | Baseline Target | Config Environment Variable | Enforcement / Behaviour |
|---|---|---|---|---|
| **Latency P50** | `sria.agent.run.duration_ms` (p50) | `<= 5,000 ms` | `SLO_P50_LATENCY_MS` | Emits `ALERT_LATENCY_SLO_BREACH` warning if exceeded |
| **Latency P95** | `sria.agent.run.duration_ms` (p95) | `<= 15,000 ms` | `SLO_P95_LATENCY_MS` | Emits `ALERT_LATENCY_SLO_BREACH` warning if exceeded |
| **Run Completion Rate** | `runsCompleted / runsTotal` | `>= 90%` (`0.90`) | `SLO_MIN_COMPLETION_RATE` | Emits `ALERT_FAILURE_RATE_SPIKE` critical alert if completion < target |
| **Tool Error Rate** | `toolErrorsTotal / toolCallsTotal` | `<= 3%` (`0.03`) | `SLO_MAX_TOOL_ERROR_RATE` | Emits `ALERT_TOOL_ERROR_RATE_SPIKE` warning if exceeded |
| **Per-Run Cost Cap** | `runCostUsd` | `<= $0.25 / run` | `COST_CAP_PER_RUN_USD` | Throws `CostCapExceededError` (`scope: 'run'`) BEFORE model execution |
| **Per-Tenant Daily Cap** | `tenantDailyCostUsd` | `<= $25.00 / UTC day` | `COST_CAP_TENANT_DAILY_USD` | Throws `CostCapExceededError` (`scope: 'tenant_daily'`) + `ALERT_COST_CAP_EXCEEDED` |
| **Audit Completeness** | `AuditCompletenessReport` | `100%` (`0` gaps) | `CheckAuditCompleteness` | `runAuditCompletenessCheck()` flags any missing `traceId`, `organizationId`, or `AgentEvents` chain |

---

## 2. Telemetry Sinks & BTP Cloud Logging Binding (D-19)

Configured in `apps/cap/srv/lib/config/app-config.ts` and `apps/cap/srv/lib/telemetry/index.ts`:

- `TELEMETRY_ENABLED=on|off` (default `on`; emergency rollback `off`)
- `TELEMETRY_SINK=memory|console|ndjson|otlp_http|btp_cloud_logging` (default `memory` in mock/local)
- `TELEMETRY_ENDPOINT` (**required** when `TELEMETRY_SINK` is `otlp_http` or `btp_cloud_logging` — startup validation fails closed if missing)
- **Redaction Guarantee (`StructuredLogger`):** Every structured JSON log entry carries `correlationId` (propagated via `X-Correlation-Id`), `traceId`, `runId`, and `tenantId`, and automatically strips/redacts bearer tokens, API keys, passwords, emails, and monetary amounts before emission. Raw S/4HANA ledger rows and chain-of-thought text are **never** emitted.

### Human Pre-Pilot Binding Checklist (D-19)
1. Provision SAP BTP Cloud Logging / OpenTelemetry collector instance in the target CF space and confirm org/space entitlement.
2. Bind service credentials to CAP MTA descriptor (`mta.yaml`) and set `TELEMETRY_SINK=btp_cloud_logging` + `TELEMETRY_ENDPOINT=<verified collector OTLP endpoint>`.
3. Verify Admin Quality view (`QualityPage.tsx` -> `Telemetry Sink` badge) switches from `BTP D-19 Pending` to `Telemetry Sink: btp_cloud_logging` without exposing credentials.

---

## 3. Operational Alerts & Incident Response Playbooks

Evaluated continuously by `evaluateOperationalAlerts()` (`apps/cap/srv/lib/telemetry/alerts.ts`) and surfaced in TenantAdmin `GetQualityMetrics()` / `QualityPage.tsx`:

| Alert ID | Severity | Trigger Condition | Immediate Triage | Mitigation / Rollback |
|---|---|---|---|---|
| `ALERT_FAILURE_RATE_SPIKE` | `critical` | Failed runs > `(1 - minCompletionRate)` across active runs | Inspect `/api/agent/CheckAuditCompleteness`, recent `run.failed` events (Admin visibility), and provider health `/health` | Verify upstream S/4HANA OData circuit breaker or model provider quota; temporarily route to fallback model or maintenance notice |
| `ALERT_COST_CAP_EXCEEDED` | `critical` | Any `CostCapExceededError` block on run or tenant daily budget | Check `totalTokens` and per-tenant daily spend via `GetQualityMetrics()`; identify high-frequency loops | Confirm `BudgetTracker` caps; raise tenant daily allowance in CF env (`COST_CAP_TENANT_DAILY_USD`) only with Finance approval |
| `ALERT_AUTHZ_ANOMALY` | `critical` | `>= 5` HTTP `401`/`403` denials recorded via `server.js` middleware | Review redacted `security.authz_denied` structured logs by `correlationId` and `tenantId` | Rotate compromised BTP XSUAA client secrets / user role assignments; verify tenant-boundary probe results |
| `ALERT_LATENCY_SLO_BREACH` | `warning` | `p50LatencyMs > SLO_P50_LATENCY_MS` or `p95LatencyMs > SLO_P95_LATENCY_MS` | Check OTel step duration breakdown (`planner`, `s4hana`, `model`) | Confirm S/4HANA pagination size (`S4HANA_PAGE_SIZE`) or HTTP 429 retry-after backoff frequency |
| `ALERT_AUDIT_TRACE_GAP` | `critical` | `completenessRate < 1.0` in `AuditCompletenessReport` | Call `GET /api/agent/CheckAuditCompleteness(limit=100)` to list exact `runId` and missing fields | Halt promotion; inspect `RunEventBus` DB transaction failures before resuming pilot runs |
| `ALERT_TOOL_ERROR_RATE_SPIKE` | `warning` | `toolErrorRate > SLO_MAX_TOOL_ERROR_RATE` (minimum 5 tool calls) | Inspect failing tool names and error classes (`TOOL_TIMEOUT`, `TRANSIENT`, `VALIDATION_ERROR`) | Check S/4HANA OData availability or semantic metric gate status |

---

## 4. Rollback Switches

- **Disable telemetry export cleanly:** `TELEMETRY_ENABLED=off`
- **Relax ratcheting eval gate to non-blocking audit mode during emergency hotfix:** `EVAL_GATE_MODE=report_only` (default `enforce`)
- **Emergency cap adjustment:** `COST_CAP_PER_RUN_USD` / `COST_CAP_TENANT_DAILY_USD` in environment variables (takes effect on process restart).


---

## 5. Platform data and telemetry export (added in G2-15)

- **Freshness.** Every platform answer carries `provenance.freshness` (age and a time-to-live; the lakehouse adapter default is 900 seconds) and a `stale` flag when the age exceeds it. This is surfaced to users and to the model digest. **No alert rule fires on platform staleness yet, and no platform freshness SLO has been agreed with Finance (GAP-35).**
- **Platform errors.** `[UNAVAILABLE]`, `[THROTTLED]`, `[AUTH]` and `[TIMEOUT]` reach users as clear messages and count toward the run failure rate, so `ALERT_FAILURE_RATE_SPIKE` covers a platform outage indirectly. There is no platform-specific alert (GAP-35).
- **Telemetry export.** With `TELEMETRY_SINK=otlp_http`, `/health` reports `sent`, `failed`, `dropped` and `queued`. `failed` growing or `dropped` above zero means records are not reaching the collector; the service itself is unaffected. This signal is **not** an alert rule yet (GAP-35).
- **Load figures** from the simulator test (`tests/reliability/platform-faults.test.ts`): 300 concurrent reads across two tenants, 0 wrong answers, p50 about 340 ms and p95 about 520 ms on the development machine. These are **not** production latency: there is no network and no real platform (GAP-33).
