# Phase report: G2-12: Enterprise Data Foundation & Governed Platform Connectivity

**Phase:** G2-12 (Phase 13 of the twelve-plus-four roadmap) · P1 · XL · live parts gated
**Status:** **Built and verified against a SIMULATOR. NOT verified against a real Fabric tenant.** Live criteria are PENDING and are not ticked. ADR-023 is **Proposed**.
**Date:** 2026-12-04 · **Prerequisites:** G2-01 and G2-02 verified (reports + green suites); G2-10 re-verified by an independent baseline run before any change (662 / 662 passing).

> Plain-language summary: AGENT SRIA can now read finance data from a lakehouse (Microsoft Fabric) through the same safe door it uses for every other source. A model or user can never write a query: it can only ask for a typed plan, and fixed code turns that into one read-only, tenant-scoped statement that a second piece of code re-checks. Everything is proven on a built-in stand-in for Fabric. Nothing has touched a real Fabric account yet, because that needs accounts and decisions only you can provide (listed below).

## 1. Scope delivered versus planned

| Planned | Delivered | Notes |
|---|---|---|
| PlatformConnection registry (CDS), references only | `db/platform.cds` extends `DataSourceReferences` additively; admin read-only projection `PlatformConnections`; `ReferenceSchema` rejects URLs, connection strings, tokens, keys | Created by DB row; there is **no write API** (roadmap: read-only admin) |
| QueryPlan + templated builder + validator | `QueryPlanSchema` (strict, no SQL/table/column field), `query-builder.ts` (fixed templates, 2 dialects), `query-validator.ts` (independent rules + canonical-equality with a rebuild) | One extra fixed, data-free template for discovery (`schema_discovery`) |
| `FabricLakehouseAdapter` + typed errors, retry, breaker, audit | Done; same patterns as the S/4HANA adapter; metadata-only audit | Driver text never copied into errors |
| `LakehouseSimulator` for CI | Real in-memory SQL engine (`node:sqlite`) running the **same** templates | Always labelled synthetic |
| Datasphere slot: contract + fixture simulator, flag off, not live | `DatasphereSourceAdapter`, off unless `DATASPHERE_SLOT=on`, mock/local tiers only | Joins the shared conformance suite |
| Widen provider types; production-tier refusal | `FINANCE_DATA_PROVIDER` = mock \| s4hana \| fabric \| datasphere; refused at startup and at run time when unverified | v1 provider factory now refuses platform types instead of falling back to mock |
| SAP → gold route decision | **Documented, not decided** (`SAP-TO-GOLD-ROUTE.md`) | BLOCKED on D-23 (SAP licence owner) |
| Gold-layer contract | `GOLD-LAYER-CONTRACT.md` | Finance review PENDING |
| Security: least privilege, tenant isolation, egress allowlist, audit | Done in code and tests; service principal itself is a human step | |
| Quality rules as QualityFlags | 3 additive codes + existing duplicate rule | See deviations |
| Reconciliation script | `reconcile-gold.ts`, simulated run labelled SIMULATED | Live run PENDING |
| `fabric-discover` | Done; read-only; BLOCKED (exit 2) without configuration | Live run PENDING |

## 2. Acceptance criteria

| # | Criterion | Result | Evidence |
|---|---|---|---|
| G2-12.1 | ADR-023 and gold contract exist, owner per table, reviewed by Finance owner | **PARTIAL: review PENDING.** ADR-023 (Proposed) and the contract exist; owners are **roles** (no person nominated, D-04); no Finance review has happened | `docs/architecture/DECISIONS.md`, `docs/data/GOLD-LAYER-CONTRACT.md` §3, §11 |
| G2-12.2 | Connection created by reference; table, admin API and `/health` contain no secrets | **PASS** | `platform-http.test.ts` (real rows → admin API; projection has no secret-capable column; secret scan of every response), `platform-config.test.ts` (reference schema rejects 13 secret-shaped values) |
| G2-12.3 | SQL only from allowlisted views/columns; ≥ 30 hostile cases rejected before any network call | **PASS** | `tests/dataproduct/platform-query.test.ts`: **42** hostile plans + **38** forged statements; `fabric-adapter.contract.test.ts`: **27** hostile requests, each with **zero** platform calls |
| G2-12.4 | Every query has tenant + entity predicates; cross-tenant read returns no foreign rows (adapter, data product, HTTP) | **PASS** | Adapter: isolation + leaky-platform tests; data product: `platform-data-product.test.ts`; HTTP: two tenants, same company code, exactly 10× amounts, spoofed headers ignored |
| G2-12.5 | Conformance suite passes against the simulator; typed errors, retry, breaker tested | **PASS (simulator)** | 9 shared conformance tests + 10 behaviour tests in `fabric-adapter.contract.test.ts` |
| G2-12.6 | Unbalanced documents, duplicate keys, missing currency, invalid periods detected and surfaced in provenance | **PASS (simulator)** | `platform-data-product.test.ts` (all four flags in provenance), adapter tests |
| G2-12.7 | Reconciliation compares gold with reference per account group; simulator run labelled SIMULATED | **PASS (simulator); live PENDING** | `reconcile-gold.ts`, `fabric-scripts.test.ts` (one-cent defect caught for exactly one group; CLI exit codes) |
| G2-12.8 | Live: discovery records real schema; live conformance subset passes | **PENDING: not ticked.** No Fabric tenant | `docs/data/FABRIC-FIELD-EVIDENCE.md` (placeholder) |
| G2-12.9 | Production tier refuses unverified fabric/datasphere; `/health` reports platform type, verified flag, tier | **PASS** | `platform-config.test.ts` (startup refusal), `platform-data-product.test.ts` (run-time refusal), `platform-http.test.ts` (`/health`) |
| G2-12.10 | Datasphere and BDC only as flagged fixture-only slots; nothing describes them as live | **PASS, with one clarification:** Datasphere is a fixture slot; **BDC has no code or slot at all**, only documentation (`SAP-TO-GOLD-ROUTE.md`). Web labels say "fixture slot, not live" | `adapter-conformance.test.ts`, `platform-labels.test.ts`, `/health` note |

## 3. Measured test results

Baseline before any change (independent run): contracts 8 · cap 364 · web 66 · root 224 = **662, all passing**.

```
npm test   (final, whole monorepo)
@sria/contracts   tests 8    pass 8    fail 0
@sria/cap         tests 507  pass 507  fail 0
@sria/web         tests 74   pass 74   fail 0
root tests/       tests 329  pass 329  fail 0      EXIT 0
```

**918 / 918 passing** (+256). New tests: cap +143 (adapter 59, transport 18, config 14, data product 24, HTTP 11, scripts 17), root +105 (query layer 93, observer 2, Datasphere conformance 10), web +8.
`npm run typecheck` exit 0 · `npm run build` exit 0 (contracts, cap, web).

Evaluation gates: the AI path was **not changed** (no prompt, model or goal change); the replay baseline and the D1–D10 suites run inside the root suite and pass unchanged. No live-model evaluation was run (none approved).

## 4. Security checks run

- `node scripts/security-sbom.mjs --audit`: **secret scan: 456 files, 0 findings** (includes the new docs and the sentinel strings in tests); SBOM generated (387 components).
- **`npm audit --audit-level=high` FAILS (locally and in CI): 3 high-severity advisories, none introduced by this phase.** They are in `tar` and `ws` inside the `@sap/cds-dk` **development tooling**. No `package.json` or lockfile was changed here. G2-10 reported 0 on 2026-12-01; these are newer advisories. The suggested fix (`npm audit fix --force`) is a breaking downgrade of SAP's tooling and was **not** applied. This will fail the CI audit step on master regardless of this phase and needs a decision (see §6).
- Dynamic secret scans in tests: errors, provenance, audit events, `/health`, admin API and config errors never contain the credential sentinel, a token, a host, or driver text.
- Tenant isolation: predicate in every statement (asserted over every call the simulator received), row-level tenant re-check, entity access still applied in front of the platform.
- Egress allowlist enforced before the driver is loaded or a token is requested.

## 5. Decisions

**Taken (recorded in ADR-023):** templates only, never free SQL; references only; unverified platforms refused in pilot/production; the SQL driver is optional and lazily loaded; currency-less postings use placeholder `XNA`.
**Needed from people:**
- **D-22** first platform: proposed default Fabric lakehouse; not confirmed by the sponsor.
- **D-23** SAP route and entitlement: **open** (recommended pilot default: Route D, a Finance-approved extract).
- **D-04** nominate a Finance owner and an approver (blocks the contract review).
- **D-26** identity model for platform access: this phase assumes a technical read-only service principal.
- Whether a person is needed to author the registry rows (no admin write API exists).

## 6. Open risks

1. **Nothing is proven live.** Token audience, driver error numbers, the role needed on the SQL endpoint, real column types and the real driver's behaviour are all candidates until the runbook is run. (`tedious` is installed only at that step.)
2. **CI audit gate fails** on the `tar`/`ws` advisories in `@sap/cds-dk` (see §4). Options: pin or override the transitive versions, wait for an SAP release, or record a time-boxed exception. Not decided here.
3. **Node 22 and CI (measured):** on GitHub Actions (commit a132c91) **install, typecheck, production build and the whole test suite pass on both Node 22.x and 24.x**, including the new simulator tests (`node:sqlite`). The only failing step on both is `npm audit` (risk 2). Separately, the main pipeline had been failing on **every commit since G2-09** because a G2-09 test inspects `apps/web/dist` while CI built the web app *after* the tests, and fail-fast cancelled Node 22; this phase's last commit reorders CI to build first and sets `fail-fast: false`.
4. **Loading pitfall:** a lakehouse load that infers `fiscal_period` as a number turns `01` into `1`; every row is then flagged invalid (by design). The runbook and contract warn about it.
5. **The balance check** is valid only for views holding complete journal documents; it is off by default.
6. **Behaviour changes to existing code (all tested):** a tenant with more than one ACTIVE connection is now refused instead of silently using the first; an unknown platform type in the registry is refused instead of ignored; the observer reports three more flag codes; the web labels no longer call a lakehouse "SAP" or "Mock".
7. In-memory test databases are per connection; the HTTP test pins its pool to one connection. Other future HTTP tests that read the database after refusals may need the same.
8. `docs/implementation/phase2-reports/G2-10-REPORT.md` has an uncommitted blank-line change that is not part of this phase and was left out of the commit.

## 7. Deviations from the plan

- Scripts live in `apps/cap/scripts/` (the repository convention), not the root `scripts/`; a seed export script was added because guide G-FAB-2 needs the seed file.
- Three **additive** QualityFlag codes were added; the roadmap said "existing codes", but none of them can express an unbalanced document, a missing currency or an invalid period.
- Placeholder currency is `XNA`, not `XXX`: existing tools treat `XXX` as a wildcard (shown as USD, comparable with any currency).
- The Fabric conformance run sits in `apps/cap/test` (it needs the simulator helper); the Datasphere slot's conformance sits in `tests/dataproduct/adapter-conformance.test.ts`.
- `AdapterPage` gained an optional `qualityFlags`; `AdapterCapabilities` gained optional `queryLanguage` and `dataVersions` (both additive).
- Contracts for provenance, the data plan and metric results were widened to the four platform types; the web app was updated to match and to label each platform honestly.

## 8. Human steps (not done; cannot be done by Claude Code)

1. Create the Fabric trial or capacity and a workspace (guide **G-FAB-1**), then the lakehouse and the gold table (**G-FAB-2**; seed at `docs/data/seed/gold_fin_journal_line.csv`, load with explicit text types).
2. Register the Entra application and grant a read role (**G-ENTRA-1**); keep the secret value in your own local environment only.
3. Hand over the non-secret values listed at checkpoint **MC-1**, then follow `docs/data/PLATFORM-CONNECTIVITY-RUNBOOK.md` (install the driver, run `fabric-discover` and `reconcile-gold`).
4. Ask your SAP contact about BDC / Datasphere and Fabric interoperability (**G-BDC-1**) and record the answer (decision D-23).
5. Nominate the Finance owner and have them review `GOLD-LAYER-CONTRACT.md` §11.

## 9. Rollback

`FINANCE_DATA_PROVIDER=mock` (restart), or set a connection's `status` to `DISABLED`, or disable the Entra application, or remove `FABRIC_CRED__…`, or pause the capacity. The registry change is additive (nullable or defaulted columns): existing rows and the S/4HANA path keep working, and the new tables hold no financial data. Run `cds deploy` once on an existing development database to pick up the new columns.
