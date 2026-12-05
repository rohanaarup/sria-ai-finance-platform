# Incident response (G2-15)

**Status:** written from the system's behaviour as tested. **No incident has been handled with it, no on-call rota exists and no alert has reached a real routing target** (D-19/D-20/D-29, GAP-29). Roles below are placeholders to be filled by named people before go-live.

> Plain-language summary: when something breaks, the first job is to find out whether wrong numbers were shown, then to stop that, then to restore service, then to write down what happened. The system is built to refuse rather than guess, so most platform problems show up as a clear error, not as a wrong figure. This page says what to look at first for each kind of problem.

## Roles (to be named)

| Role | Name | Contact route |
|---|---|---|
| Incident lead (Operations) | _not named_ | _not set_ |
| Security owner | _not named_ | _not set_ |
| Finance owner (decides if numbers were wrong) | _not named (D-04)_ | _not set_ |
| Platform owners: Fabric, Power BI, SAP | _not named_ | _not set_ |

## Severity

| Level | Meaning | Target response (proposed, not agreed) |
|---|---|---|
| SEV1 | Possible exposure of a secret or another tenant's data, or wrong numbers presented as correct | Immediately; stop the affected capability first |
| SEV2 | A platform or the agent is unavailable for users | Within 1 hour |
| SEV3 | Degraded (slow, partial feature, telemetry not exporting) | Next business day |

## First five minutes, always

1. Record the time, who noticed, and the symptom in words. No screenshots containing data in public places.
2. Open `/health`: tier, provider, `platforms` (verified and live flags), `secrets` (source and whether compliant), `telemetry` (sink, exporting, sent/failed/dropped).
3. Decide: **could a wrong number have been shown?** If yes, treat as SEV1 and go to "Wrong numbers".
4. Capture the correlation id from the user's error or the log; every record carries it.

## Playbooks

### Platform unavailable or throttling
Signs: users see "[UNAVAILABLE]" or "[THROTTLED]"; `ALERT_FAILURE_RATE_SPIKE`. Behaviour by design: the read fails whole, there is no mock or stale fallback, the circuit opens after repeated failures and closes after the pause. **Actions:** confirm the platform status with its owner; do not switch the tier or provider to mock to "make it work" (the production tier refuses it, and it would show synthetic numbers as real). If the outage is long, disable the tenant's platform connection row so users get one clear message, and tell them. Evidence: `platform-faults.test.ts`.

### Credential rejected (`[AUTH]`)
Signs: `[AUTH]` errors, no retries. **Actions:** check the secret presence (`check-secrets.ts`), expiry on the identity provider, and the role of the service principal. If the secret expired, follow `docs/security/ROTATE-PLATFORM-SECRET.md`. If a leak is suspected, rotate immediately and treat as SEV1.

### Suspected secret exposure
**Actions:** rotate the secret first; revoke the old value; search logs and the repository for the alias value pattern (the secret scan runs in CI); list who had access; record in the incident file. Never paste the secret value anywhere while investigating.

### Suspected cross-tenant exposure
**Actions:** disable the affected capability for all tenants (switch off the source connection rows or the BI embed flag); preserve the audit rows (`AuditEvents`, `PolicyAuditLogs`, `AgentEvents`) before any cleanup; Security owner decides on notification. The tenant predicate and row check are the primary controls (threat model T2).

### Wrong numbers
**Actions:** identify the metric, tenant, period and data version from the provenance on the result; check the metric's approval state and the data source's `verified` flag; compare with the Finance-signed golden examples once they exist (GAP-14). If the cause is a metric definition, withdraw the approval so the tier gate refuses it. Finance owner decides what to tell users.

### Telemetry not exporting
Signs: `/health` `telemetry.failed` growing or `exporting: false` with an `otlp_http` sink. The service is unaffected by design (export is queue-only and bounded). **Actions:** check the collector, the endpoint (https), and the token alias. Dropped records are counted in `dropped`. This is SEV3 unless audit evidence is needed for a SEV1 at the same time; audit rows are in the database, not only in telemetry.

### Agent failing, cost cap or safe mode
`ALERT_COST_CAP_EXCEEDED`, `ALERT_TOOL_ERROR_RATE_SPIKE`, provider outage: see `docs/operations/SLO-AND-ALERTS.md` section 3 (the six alert playbooks) and `docs/ai/AGENT-RUNTIME.md`.

### Bad release
Redeploy the previous release through the pipeline (never by hand), restore the database restore point only if a migration is the cause, see `docs/deployment/ROLLBACK.md` and `docs/operations/BACKUP-AND-RESTORE.md`.

## After the incident (within 5 business days)

Write a short record: timeline, cause, which controls worked, which did not, what changed. Add a regression test for any defect. Update the threat model if a control was missing. Update this page if a step was wrong.
