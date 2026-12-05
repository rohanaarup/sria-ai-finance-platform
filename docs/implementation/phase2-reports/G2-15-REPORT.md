# Phase report: G2-15: Enterprise Production Readiness & Operability

**Phase:** G2-15 (Phase 16 of the twelve-plus-four roadmap) · P1 · XL · live parts gated
**Status:** **Built and verified on a SIMULATOR, a LOOPBACK collector and the SQLite DEVELOPMENT database only. NOT complete, and the system is NOT production-ready.** Nothing is deployed. No production subaccount, durable database, identity configuration, secret store, collector, alert routing or approver exists. The go-live checklist is unsigned. ADR-026 is **Proposed**.
**Date:** 2026-12-05 · **Prerequisites not met:** the G2-11 pilot is not signed; G2-12, G2-13 and G2-14 are built but not live-verified.

> Plain-language summary: this phase is mostly about things that need real accounts (a production cloud environment, a secrets vault, a log service, a production database, approvers), and none of those exist yet. So I built and tested everything that can be built without them: how credentials are read and rotated, a way to export logs that can never slow the service down, a backup-and-restore drill that can actually fail, tests that break the data platform on purpose (outage, throttling, bad credentials, slowness, half-finished reads) and prove the system answers with a clear error and never with mock or partial numbers, an approval-gated deployment workflow, and the runbooks, threat model and checklist. What is left is a list of 12 numbered gaps for you and your colleagues to close. I did not write the deployment commands for a cloud environment that does not exist, because they would have been guesses.

## 1. Scope delivered versus planned

| Planned | Delivered | State |
|---|---|---|
| Secret management from a managed store with rotation | `SecretSource` with `env` and `file` (managed-store mount, re-read on every use); tier rule refusing environment secrets in pilot/production when a platform credential is in play; `/health` shows source and compliance; `check-secrets.ts` (presence only); rotation procedure | Mechanism built and tested. **No managed store; no real rotation** (GAP-27) |
| Complete telemetry export | `OtlpHttpLogExporter`: OTLP/HTTP JSON logs, bounded, non-blocking, https outside loopback, token per flush, wired from configuration, counters in `/health` | Proven on a **loopback** server. **No real collector; logs only; BTP Cloud Logging not implemented** (GAP-30, GAP-31) |
| Backup, restore, rollback rehearsal | `backup-restore.ts` + `backup-restore-drill.ts`; checks that fail on seven kinds of damage | **Dev SQLite only.** No HANA, no separate environment, no rollback rehearsal (GAP-28) |
| Fault injection and load including platform adapters | `tests/reliability/platform-faults.test.ts` (12 tests) | **Simulator only** (GAP-33) |
| Deployment pipeline with environment gates | `deploy.yml` (manual, verify-then-gated-deploy, preflight that stops), `security.yml` (weekly), all actions pinned to commit SHAs | **Never run; CF steps not written** (GAP-27, GAP-32) |
| Persistence migration (D-27) | Plan only (`PRODUCTION-RELEASE-PLAN.md` section 2) | **Not built; no HANA entitlement** (GAP-28) |
| Identity moves to the agreed model (D-26) | Not changed; decision open | **Open** (GAP-27) |
| Threat model v2; penetration test planned | `THREAT-MODEL-V2.md` (18 threats) | **Unreviewed; no pen test** (GAP-34) |
| Operator runbook v3, SLO/alerts, backup/restore, incident response, release plan | All written | Roles and routing are placeholders (GAP-29) |
| Operations/admin views | `/health` extended with `secrets` and `telemetry` | **No UI view** (GAP-36) |
| Platform freshness SLOs and alerts | Freshness already in provenance; documented | **No SLO, no alert** (GAP-35) |
| Production model approval, budgets, safe mode under failure | Existing G2-10 behaviour unchanged; documented | Live gates not run (GAP-38) |

## 2. Acceptance criteria

| # | Criterion | Result | Evidence / gap |
|---|---|---|---|
| 1 | Release deployed to pilot then production only through the pipeline with approvals | **NOT MET** | `deploy.yml` never run; GAP-27, GAP-32 |
| 2 | No platform credential in repo, images, env files or logs; managed store; rotation without downtime | **PARTIAL** | Rotation mechanism proven (rotated file picked up at the next token request, no failed request between); refusal rule proven; secret scan 512 files, 0 findings. No store, no real rotation |
| 3 | Durable persistence; additive migrations; rollback rehearsed | **NOT MET** | GAP-28 |
| 4 | Backup restored into a clean environment; verification; recovery time recorded | **PARTIAL** | Dev drill PASSED: 31 tables, 873 rows, backup 13 ms, restore 2 ms, verify 24 ms (local disk). Not a production recovery time |
| 5 | Telemetry reaches the operational sink; six alert rules fire in a staged test and reach routing | **PARTIAL** | Records reach a loopback collector; alerts not routed (GAP-29, 30) |
| 6 | SLOs met in a load test including platform adapters | **PARTIAL** | Simulator: 300 concurrent reads, 2 tenants, 0 wrong, 0 failed, p50 336–355 ms, p95 523–534 ms (this machine, two runs). With 20% injected failures: 80 ok, 20 typed failures, 0 wrong, 0 untyped |
| 7 | Fault injection: platform outage, token expiry, throttling give clear states and never mock or stale data in production tier | **PASS (simulator)** | `platform-faults.test.ts` |
| 8 | Threat model v2; pen test scheduled or complete; highs fixed or accepted | **PARTIAL** | Model written; no review, no test (GAP-34) |
| 9 | CI has audit, SBOM, secret scan, replay gate; browser tests or recorded absence | **PARTIAL** | Present; audit red (GAP-09); browser tests absent and recorded (GAP-25) |
| 10 | Production access verified per persona; `/health` shows tier, sources verified, approved model, platform status | **PARTIAL** | `/health` shows them (plus secrets and telemetry); no production environment |
| 11 | Go-live checklist signed; claims review | **NOT MET** | Checklist unsigned (D-29) |

Of 11 criteria: **1 passes (simulator), 7 are partial, 3 are not met.** None is claimed beyond that.

## 3. Measured test results

Baseline before this phase (after G2-14): **1,151 / 1,151**.

```
npm test   (whole monorepo, final code, exit code captured directly: TEST_EXIT=0)
@sria/contracts   tests 8    pass 8    fail 0
@sria/cap         tests 647  pass 647  fail 0
@sria/web         tests 92   pass 92   fail 0
root tests/       tests 459  pass 459  fail 0
```

**1,206 / 1,206 passing** (+55): cap +43 (secrets and OTLP 29, backup and restore 14), root +12 (platform faults and load).
`npm run typecheck` exit 0 · `npm run build` exit 0 · `node scripts/security-sbom.mjs`: **512 files scanned, 0 secret findings**, SBOM 387 components. `npm audit` still reports the same 3 high advisories in `@sap/cds-dk` development tooling (GAP-09); no dependency was added or changed.
CI for the G2-14 commit (c5d3c29) and for this phase (afa0ea0): typecheck, build and tests passed on Node 22 and 24, and the evaluation gate passed; only the `npm audit` step failed (unchanged since G2-12, GAP-09).

**Mutation checks** (to show the tests are not decorative): removing the tier rule, the oldest-record drop counter, and the alias and path-traversal guards each made the matching test fail; the files were restored and all 28 then passed. The backup tests deliberately damage a restored copy seven ways and require each to be reported.

## 4. Defects and findings (not hidden)

1. **A new rule would have broken the existing pilot.** My first version refused environment secrets in every pilot/production start. The existing `mta.yaml` deploys the pilot tier with the mock provider and holds no platform credential, so it would have stopped starting. Found by reading `mta.yaml` before committing; the rule now applies only when a lakehouse endpoint or an authenticated telemetry endpoint exists, with tests for both sides.
2. **The production tier refuses every read today.** My fault tests first failed because no metric is Finance-approved (GAP-19), so the tier gate correctly refuses before reaching the platform. This is a real go-live blocker, now recorded as the first test of the fault suite, and the other tests use an explicitly test-only approved catalog.
3. **A simulated lakehouse is labelled synthetic**, as it should be; my first assertion expected the opposite. Corrected to assert the source is `fabric`, not `mock`, and synthetic.
4. **Tenant B's analyst has no grant on company 1000** in the shipped seed, so the first load run showed 150 failures. A test setup problem, not a product bug; the test sets deterministic grants.
5. **A wrong decision reference**: I first wrote the AI provider decision as D-05 in the register; checked against `DECISIONS.md` (D-05 is principal propagation; the provider decisions are D-08/D-09) and corrected.
6. A typecheck error in my own test (`assert.throws` signature) and Node's type-stripping limit on constructor parameter properties were caught and fixed before counting.
7. The restore report first included run-state labels in a check detail; they are now shown only on failure, so the report holds counts and hashes only.

## 5. Security checks run

- Secret scan 512 files, 0 findings. No secret, real endpoint or real financial data is in the repository; test tokens are obviously fake strings.
- New code paths that handle secrets (`FileSecretSource`, `OtlpHttpLogExporter`) refuse path traversal and malformed aliases, never put a value in an error, status, JSON or `inspect` output, and are covered by tests including hostile aliases.
- The exporter never copies a response body or the token into any state; https is required outside loopback; credentials in the endpoint are refused at configuration.
- Workflows: `permissions: contents: read`, actions pinned to SHAs, no secret echoed, deploy manual only.

## 6. Decisions

**Taken (ADR-026, Proposed):** secrets from a configured source with a tier rule; bounded non-blocking OTLP log export; recovery proven by drills that can fail; manual approval-gated pipeline that stops while unconfigured; faults end in typed errors, never mock or partial numbers.
**Needed from people:** **D-26** identity model; **D-27** production persistence; **D-19/D-20** collector, SLOs and alert routing; **D-29** go-live authority and operations ownership; **D-04** Finance owner (metric approval is the go-live blocker in finding 2).

## 7. Open risks

1. The system cannot go live while no metric is Finance-approved (finding 2) and no environment exists.
2. The exporter has never talked to a real collector; BTP Cloud Logging probably needs mutual TLS.
3. The restore time is a laptop number; it must be re-measured on the production store.
4. The environment-secret exception will linger if nobody removes it (GAP-37).
5. `deploy.yml` can mislead if read as a working pipeline; its header and its preflight say otherwise.

## 8. Deviations from the plan

- No `nightly-eval.yml`: `eval.yml` already runs nightly (and on every change); extending it was not needed. New workflows: `security.yml`, `deploy.yml`.
- No `rotate-platform-secret.md` under `scripts/`: the procedure is `docs/security/ROTATE-PLATFORM-SECRET.md` with a script `apps/cap/scripts/check-secrets.ts`.
- `fault-injection.test.ts` and `load.test.ts` (G2-10) are unchanged; platform faults and load are a new file, `platform-faults.test.ts`.
- No MTA or manifest production profile, no HANA types or migrations, no ops endpoints beyond `/health`: all need the missing accounts.
- `app-config.ts` gained the secret and telemetry settings; telemetry gained the exporter; `server.js` `/health` gained `secrets` and `telemetry`.

## 9. Human steps (not done; cannot be done by Claude Code)

1. **G-BTP-1** production subaccount and services; **G-IDP-1** identity trust and role collections; **G-SEC-1** secret store and mount; **G-CICD-1** GitHub environments with required reviewers and deploy secrets. After each, send the non-secret names (never values) so the deploy steps can be written and run once.
2. Decide **D-26, D-27, D-19/D-20, D-29**; name incident and operations owners; configure alert routing.
3. Approve metrics (D-04) so the production tier can answer at all.
4. Provide a collector (or BTP Cloud Logging), run one real export.
5. Provision HANA Cloud (or the chosen store), deploy the schema, run the suite and the restore drill there.
6. Review the threat model; schedule a penetration test.
7. Approve a live AI provider and configure its key in the secret store (D-08/D-09).
8. Fill in and sign the go-live checklist when, and only when, the evidence exists.

## 10. Rollback

All changes are additive. `SECRET_SOURCE` defaults to `env`, and the new tier rule only applies when a lakehouse endpoint or authenticated telemetry is configured. The exporter exists only with `TELEMETRY_SINK=otlp_http` (default `memory`). `/health` gained two fields. The workflows are manual or scheduled and deploy nothing. Removing the new files and the three config edits restores the previous behaviour.
