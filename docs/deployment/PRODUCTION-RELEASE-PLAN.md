# Production release plan (G2-15)

**Status:** a plan and a checklist, **not a release**. No production subaccount, durable database, identity configuration, secret store, collector or approved reviewers exist, and the G2-11 pilot has not been signed. Every row of the checklist below is **unsigned**. Claude Code cannot sign it; named people must (D-29).

> Plain-language summary: this page says what must be true before the system is called production-ready, in the order it should be done, and who must say yes. Today almost every item is waiting on an account or a decision that only you or your colleagues can provide. The code-side work that could be done without those accounts is done and listed with its evidence; the rest is listed as gaps.

## 1. Release path

```
commit on master ─▶ CI (typecheck, build, tests, secret scan)  ─▶  manual "Deploy" workflow, environment = pilot
                                                                      │  required reviewer approves
                                                                      ▼
                                                              pilot subaccount  ─▶ pilot sign-off (G2-11)
                                                                      ▼
                                          manual "Deploy" workflow, environment = production
                                                                      │  required reviewers (Finance, Security, Operations)
                                                                      ▼
                                                              production subaccount
```

- `.github/workflows/deploy.yml` implements the first two boxes of this path as far as is honest: verification on the exact commit, an environment gate, and a preflight that **stops** while the environment is unconfigured. The Cloud Foundry build and deploy steps are **not written** (they depend on the real subaccount, GAP-27) and the workflow has **never run**.
- Environment protection (required reviewers, who may approve) is a GitHub setting a repository admin must configure (GAP-32). It cannot be set from this repository.
- Actions in all workflows are pinned to commit SHAs. Scheduled security checks: `.github/workflows/security.yml`. Replay evaluation gate: `.github/workflows/eval.yml`.

## 2. Persistence migration (D-27)

| Item | State |
|---|---|
| Current store | SQLite (development and CI) |
| Target | SAP HANA Cloud **if entitled** (D-27); the CAP model is already compatible in principle and `.cdsrc.json` has a `hana` profile; provisioning steps in `docs/sap/HANA-CLOUD-PROVISIONING.md` |
| Entitlement | **Not available** (GAP-28) |
| Alternative if HANA is not entitled | not chosen; D-27 must name one (for example a managed PostgreSQL on BTP) and the model must be tested against it |
| Migration method | Additive schema deployment (`cds deploy`), no data migration for a first production start (the application metadata of a pilot can be re-created or exported by the owner); any later change is additive with a restore point taken first |
| Rehearsal | **Not done.** Required: deploy the schema to a clean HANA instance, run the full test suite against it, run the restore drill there (`docs/operations/BACKUP-AND-RESTORE.md`) |

## 3. Secrets, identity, telemetry

| Item | Code-side status | Needs a human |
|---|---|---|
| Managed secrets | File-mount source built and tested; env source refused in pilot/production when a platform credential is in play unless an exception is recorded | Create the store and mount (G-SEC-1); mount path and aliases to Claude Code (names only) |
| Rotation | Procedure and presence check written; mechanism tested | Perform and record one real rotation |
| Identity | Unchanged: XSUAA scopes and roles as in `docs/sap/IDENTITY-SETUP.md`; platform access uses a technical read-only principal (D-26 open) | Configure trust and role collections (G-IDP-1); decide D-26 |
| Telemetry | OTLP/HTTP **logs** exporter built, proven on loopback; `/health` shows counters | Provide a collector endpoint and token (D-19); BTP Cloud Logging needs mTLS, not built |
| Alert routing | Six alert rules exist and are unit-tested | A routing target (e-mail, chat, pager) and a staged test that reaches it (GAP-29) |

## 4. Evidence status against the phase criteria

| # | Criterion (G2-15) | Status | Evidence or gap |
|---|---|---|---|
| 1 | Release deployed to pilot and production only through the pipeline with approvals | **NOT MET** | Workflow written, never run; GAP-27, GAP-32 |
| 2 | No platform credential in repo/images/env files/logs; managed store; rotation without downtime | **PARTIAL**: mechanism and refusal rules proven; no managed store, no real rotation | `secrets-otlp.test.ts`; GAP-27 |
| 3 | Durable persistence; additive migrations; rollback rehearsed | **NOT MET** | GAP-28 |
| 4 | Backup restored into a clean environment; verification run; recovery time recorded | **PARTIAL**: drill passes on the SQLite development DB (873 rows, 75 ms); no HANA, no separate environment | `BACKUP-AND-RESTORE.md`; GAP-28 |
| 5 | Telemetry reaches the operational sink; six alert rules fire in a staged test and reach routing | **PARTIAL**: logs reach a loopback collector; no real sink, no routing | `secrets-otlp.test.ts`; GAP-29, GAP-30, GAP-31 |
| 6 | SLOs met in a load test including platform adapters | **PARTIAL**: simulator load measured (300 concurrent reads: 0 wrong, p50 about 340 ms, p95 about 520 ms on this machine); no real platform, no network | `platform-faults.test.ts`; GAP-33 |
| 7 | Fault injection for outage, token expiry and throttling gives clear states, never mock or stale data in production tier | **PASS (simulator)** | `platform-faults.test.ts` (12 tests) |
| 8 | Threat model v2; pen test scheduled or complete; high findings fixed or accepted | **PARTIAL**: threat model written, unreviewed; no pen test | `THREAT-MODEL-V2.md`; GAP-34 |
| 9 | CI has dependency audit, SBOM, secret scan, replay gate; browser tests run or absence recorded | **PARTIAL**: all present; audit is red (GAP-09); browser tests absent and recorded (GAP-25) | CI runs |
| 10 | Production access verified per persona; `/health` shows tier, verified sources, approved model, platform status | **PARTIAL**: `/health` shows them; no production environment to verify personas on | `health.test.ts`; GAP-27 |
| 11 | Go-live checklist signed by Finance, Security and Operations; claims review | **NOT MET** | Section 5; D-29 |

## 5. Go-live checklist (UNSIGNED)

Each owner signs only what they have seen evidence for. A blank line means not signed.

| # | Statement | Owner | Name | Date | Signature |
|---|---|---|---|---|---|
| 1 | The pilot ran on live SAP or a recorded decision accepts the limitation | Product / Finance | | | |
| 2 | Finance-approved metrics exist and golden examples are Finance-signed | Finance owner | | | |
| 3 | A budget/forecast source is decided and reconciled (D-28), or plan versions stay off | Finance owner | | | |
| 4 | Secrets come from the managed store; no env exception remains; one rotation is recorded | Security owner | | | |
| 5 | Threat model v2 reviewed; penetration test done; no open high finding | Security owner | | | |
| 6 | Persistence is on the chosen durable store; restore drill passed there with a recorded time | Operations | | | |
| 7 | Telemetry reaches the sink; alerts reach a named on-call; incident roles are named | Operations | | | |
| 8 | Load and fault tests passed on the production-like environment with real platform adapters | Operations | | | |
| 9 | Access verified for each persona in production | Security owner | | | |
| 10 | Approved AI provider and budget caps in place; live-model evaluation gates reported | Product / Engineering | | | |
| 11 | Claims review: this release is described only by the capabilities with evidence, and the known limitations in `docs/implementation/GAP-REGISTER.md` are stated | All | | | |

## 6. Rollback

Redeploy the previous release through the same workflow; restore the database restore point only if a migration is the cause; set the tier flag back to pilot; disable platform connections per tenant (`DataSourceReferences.status`); turn embedding off (`BI_EMBED=off`); the agent falls back to its safe mode on provider failure. See `docs/deployment/ROLLBACK.md`. None of this has been rehearsed on a production-like environment.
