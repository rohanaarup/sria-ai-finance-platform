# Threat model v2 (G2-15)

**Status:** written by Claude Code from the code as it stands on 2026-12-05. **Not reviewed by a Security owner** (no one is nominated yet) and **no penetration test has been run or scheduled**. It extends `docs/security/SECURITY-EVALUATION.md` (v1) to the platform adapters, BI links and embed tokens, secrets and telemetry export. Controls named here are code that exists and has tests; "residual" is what is still open.

> Plain-language summary: the system now reads from a data platform (a lakehouse), points users at BI reports, can mint embed tokens, and can send logs to a collector. Each of those is a new place where a secret, another customer's data, or a wrong number could leak or appear. This page lists each place, what stops it today, and what is still unproven.

## 1. Assets

| Asset | Why it matters |
|---|---|
| Platform credential (service principal secret) | Reads all financial data the platform exposes |
| Telemetry bearer token | Writes to the operations log sink |
| Embed tokens (when a real provider exists) | Grant access to a BI report |
| Tenant financial data and run history | Confidential; tenant isolation is a hard requirement |
| Metric definitions and approval state | A wrong or unapproved definition produces wrong numbers that look official |
| Audit trail | Evidence for every decision; must be complete and tamper-evident in effect |

## 2. Trust boundaries

1. **User browser ↔ CAP backend.** Authenticated, role-checked; the tenant comes from the verified token only.
2. **Agent (model) ↔ tools.** The model proposes; tools validate strictly, enforce roles and return digests that omit URLs, tokens and unlisted fields.
3. **CAP backend ↔ lakehouse.** Fixed query templates, independent validator, egress allowlist, token from a secret source. The simulator stands in for the platform today.
4. **CAP backend ↔ identity provider.** Client-credentials token request to one fixed host.
5. **CAP backend ↔ telemetry collector.** Redacted records only; https outside loopback.
6. **CAP backend ↔ BI service.** Link registry and embed-token service; no live BI platform is connected.

## 3. Threats and controls

| # | Threat | Control that exists | Evidence | Residual |
|---|---|---|---|---|
| T1 | A model or user influences a platform query (SQL injection, prompt injection) | `QueryPlan` has no SQL field; fixed templates; bound parameters; independent validator requires the statement to equal a fresh rebuild | `platform-plan-lines.test.ts` (11 hostile plans, 17 forged statements), `fabric-adapter.contract.test.ts` | Real driver behaviour unproven (GAP-03) |
| T2 | Cross-tenant read through the platform | Mandatory tenant predicate; every returned row re-checked for the tenant; tenant from verified request only | adapter contract tests; load test with two tenants: 300 reads, 0 wrong | Row-level security in a real lakehouse not reviewed (GAP-17) |
| T3 | Credential in repository, image, logs or errors | References-only registry; secrets read at use and never stored; redacted errors; secret scan in CI (495 files, 0 findings) | `fabric-transport.test.ts`, `secrets-otlp.test.ts`, `security-sbom.mjs` | A managed store is not connected (GAP-27); the scan is pattern-based |
| T4 | Credential left in environment variables in production | `SECRET_SOURCE=env` is refused in pilot/production when a lakehouse endpoint or authenticated telemetry exists, unless `SECRET_ENV_EXCEPTION=true` records a deliberate exception (visible in `/health`) | `secrets-otlp.test.ts` | The exception exists for the first pilot; it should be removed at go-live |
| T5 | Stale credential after a leak | Secrets are re-read on every use from a mounted file, so rotation needs no restart; procedure in `ROTATE-PLATFORM-SECRET.md` | `secrets-otlp.test.ts` (rotation picked up at next token request) | Rotation has never been performed against a real platform |
| T6 | Egress to an attacker-chosen host | Platform hosts only via allowlist; identity host fixed; telemetry endpoint is operator configuration, https required in pilot/production, no credentials in URL | `platform-config.test.ts`, `secrets-otlp.test.ts` | DNS-level or network egress policy belongs to the BTP landscape (not reviewed) |
| T7 | Token or URL reaches the model | Digest allowlists drop report URLs; no tool mints a token; embed service is not a tool | `platform-tools.test.ts` (84), mutation check | A future tool that bypasses the manifest would need review; registration fails closed without a manifest |
| T8 | Malicious or leaky BI link | Registry rows validated: https only, no user info, no token-like query, no fragment; the browser helper re-checks before following; `rel="noopener noreferrer"` | `platform-tools.test.ts`, `bi-presentation.test.ts` | Linked site content is outside our control |
| T9 | Embed token abuse | Off by default; stub refused in pilot/production; tenant and role check; per-user rate limit; TTL 30–600 s; token never audited | `bi-embed.test.ts`, `bi-http.test.ts` | **No real provider exists**: real scoping, expiry and revocation are unproven (GAP-23) |
| T10 | Platform outage turns into wrong or mock numbers | Errors are typed; no fallback to mock; partial pages are never returned; variance fails as a whole | `platform-faults.test.ts` (12) | Real outage behaviour unproven |
| T11 | Hammering a failing platform | Retry with backoff and Retry-After (capped); circuit breaker; permanent errors not retried | adapter contract tests, `platform-faults.test.ts` | Thresholds are defaults, not tuned to real limits |
| T12 | Unapproved metric served as official | Tier gate: pilot/production refuse metrics not Finance-approved | `platform-faults.test.ts` first test | No metric is approved yet (GAP-19, D-04) |
| T13 | Telemetry leaks sensitive data | Logger redacts bearer tokens, emails, amounts and secret-named attributes **before** export; the exporter sends only those records; errors use fixed phrases | `secrets-otlp.test.ts` end-to-end redaction test | Redaction is pattern-based; free text can still contain unpatterned secrets |
| T14 | Telemetry outage or slow collector blocks the service | Export is enqueue-only, bounded, one attempt per batch, timeout, never throws | `secrets-otlp.test.ts` | Logs only: no metrics or traces exported (GAP-31) |
| T15 | Backup contains or leaks data; restore silently differs | Drill verifies integrity, counts and content hashes per table and reports hashes only | `backup-restore.test.ts` (14, including tamper detection) | HANA Cloud backup is a different mechanism (GAP-28); backup storage access control is not designed here |
| T16 | Pipeline becomes a path for secrets or unreviewed code | Deploy is manual and approval-gated, environment secrets, `permissions: contents: read`, actions pinned to commit SHAs, verification on the exact commit | `deploy.yml`, `ci.yml` | Environment protection rules are GitHub settings that a human must configure (GAP-32); `deploy.yml` has never run |
| T17 | Supply-chain compromise | SBOM and audit in CI; optional SQL driver not installed until needed; pinned actions | `security.yml`, CI | 3 high advisories in `@sap/cds-dk` development tooling (GAP-09) |
| T18 | Mock or simulated data presented as live | Provenance names the source; labels are derived from source type and synthetic flag; `/health` shows verified and live flags | `bi-presentation.test.ts`, health test | Human reviewers must keep reading the labels |

## 4. Not covered (stated, not hidden)

- No penetration test, no external review, no red-team of the agent beyond the repository's own injection datasets.
- No review of the SAP BTP landscape controls (network, role collections, XSUAA configuration) because the production subaccount does not exist (GAP-27).
- No analysis of denial-of-service at network level.
- Browser-side behaviour (XSS in components) is covered by React escaping and the link helper only; there are no browser security tests (GAP-25).

## 5. Required before go-live

1. A named Security owner reviews this document and the code behind each control.
2. A penetration test is scheduled; every high finding is fixed or formally accepted in writing.
3. `SECRET_ENV_EXCEPTION` is removed from the production configuration.
4. A real rotation is performed and recorded.
