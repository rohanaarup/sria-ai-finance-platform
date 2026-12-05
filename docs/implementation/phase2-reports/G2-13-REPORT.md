# Phase report: G2-13: Analytics Platforms & Shared Finance KPI Semantics

**Phase:** G2-13 (Phase 14 of the twelve-plus-four roadmap) · P1 · XL · live parts gated
**Status:** **Built and verified on SYNTHETIC data and SIMULATORS only. NOT complete.** Criteria that need a Power BI model, Finance-signed examples or a budget source are PENDING and are not ticked. ADR-024 is **Proposed**.
**Date:** 2026-12-05 · **Prerequisite:** G2-12 is itself built but not live-verified (see `docs/implementation/GAP-REGISTER.md`); this phase therefore stays simulator-based too.

> Plain-language summary: AGENT SRIA can now answer "actual versus budget" with exact numbers. Every query names a *data version* (actual, budget, forecast, scenario); a source that cannot serve a version says no instead of quietly returning actuals. A variance is computed by code, to the cent, one currency at a time. The same KPI definitions are also exported as Power BI formulas (DAX) so a BI report can be built to match, and a three-way check (Finance's expected value, the engine, the BI model) is ready to run. No Power BI model, no budget source and no Finance-signed examples exist yet, so the live proof is still to do. Those items are listed as gaps for you to close.

## 1. Scope delivered versus planned

| Planned | Delivered | Notes |
|---|---|---|
| `DataVersion` in query, provenance, cache key | `packages/contracts/src/data-version.ts`; `dataVersion` on the query (default `actual`), echoed query, provenance and the run-cache/audit hashes | Additive; stored older provenance still parses (defaults to actual) |
| Budget/forecast adapters behind the contract | Plan template `plan_lines` over a **separate plan view** `gold.fin_plan_line` with a bound `data_version` predicate; Fabric adapter and mock serve it; S/4HANA and the v1 shim refuse | Off by default per connection (`planVersions`). The plan-view shape is **proposed**, never checked against a real budget (D-28) |
| Validator rules for the new template | Independent rules: allowed plan versions only, predicate present, no version on other templates, canonical equality | 34 new platform tests |
| Variance (deterministic) | `getVariance` / `joinVariance`: two governed reads joined by group and currency | Backend function only; no agent tool or UI yet (G2-14) |
| BI measure exporter | `bi-export.ts` + `export-bi-measures.ts` → `docs/bi/POWER-BI-MODEL-SPEC.md` and `bi-measures.export.json`, hashed | Documents only: nothing is written into any BI tenant |
| Parity harness | `parity.ts` (module) + `scripts/parity.ts`: golden ↔ engine ↔ BI, tolerance, cause per failure; `--simulate` and `--live` | `--live` is **BLOCKED** (exit 2) without configuration |
| Power BI Execute Queries client | `PowerBiExecuteQueriesClient` built to Microsoft's documented request shape and limits | **Never run against Power BI** |
| Golden KPI examples | 25 examples from whole-cent integer arithmetic sharing no code with the engine (`tests/parity/`) | **SYNTHETIC_PROVISIONAL**, not Finance's |
| SAC | **Not applicable**: no entitlement (D-25); nothing built | Explicit, not ticked |
| Goal `dataVersion` slot; executable compare; D11 evaluation | **Not built** | Deferred to G2-14 (needs the AI path and an evaluation set) |

## 2. Acceptance criteria

| # | Criterion (roadmap) | Result | Evidence |
|---|---|---|---|
| 1 | `DataVersion` in query and provenance; default actual; version in every result | **PASS** | `data-versions.test.ts` (default equals explicit actual; provenance and echoed query carry the version; provenance schema validates) |
| 2 | An actuals query never returns plan rows and the reverse, incl. a seeded mixed dataset | **PASS (simulator)** | `data-versions.test.ts`: lakehouse seeded with actual + budget + forecast + another tenant's budget; each query returns only its own version and tenant; an unsupported version is refused; a plan view returning a wrong or missing version fails the whole read; `platform-plan-lines.test.ts`: 34 plan/statement cases incl. 11 hostile plans and 17 forged statements |
| 3 | BI export deterministic, **reviewed by the Finance owner**, hash changes with a metric version | **PARTIAL: determinism and hash PASS; Finance review PENDING** | `bi-parity.test.ts` (same catalog → same export and hash; changed status or decimals → different hash; DAX snapshots; table/label injection refused). No Finance owner exists (D-04) |
| 4 | Parity on ≥ 15 **Finance-signed** examples, engine ↔ Power BI, mismatches listed with cause | **PENDING: not ticked** | Harness works: 25 synthetic examples × 4 metrics = 100 checks pass in simulation, labelled SIMULATED and PROVISIONAL. No Power BI model; no signed examples (GAP-12, 13, 14) |
| 5 | SAC parity only if a tenant exists | **Not applicable** (no entitlement) | GAP-16 |
| 6 | "Compared to budget" → clarification when incomplete, deterministic variance when complete; no model-produced number | **PARTIAL: the deterministic variance exists and is hand-verified; the clarification path and the agent route are NOT built** | `data-versions.test.ts` (hand calculations: revenue −70,000.00 / −16.67 %, expenses +23,000.00 / 11.11 %, net profit −93,000.00 / −43.66 %, margin −16.42 points); GAP-20 |
| 7 | Goal-understanding evaluation meets the G2-10 gate and a stated gate for the version slot | **NOT DONE** | The AI path was not changed in this phase (no prompt, model or goal change) |
| 8 | Access parity reviewed and recorded | **PENDING** | No BI model exists; method documented in `docs/bi/KPI-PARITY-METHOD.md` (GAP-17) |
| 9 | Service principal and tokens never in model context, logs, audit | **PASS for the code that exists** | `bi-parity.test.ts`: the token and response bodies never appear in errors or serialisation; the client is a test/script path unreachable from the agent. Full prompt-leak coverage for BI tools belongs with the G2-14 tools |
| 10 | KPI-PARITY-METHOD.md states tolerance, rounding, currency and calendar rules **and is signed by Finance** | **PARTIAL: document exists; signature PENDING** | `docs/bi/KPI-PARITY-METHOD.md` |

## 3. Measured test results

Baseline before this phase (the last full green run after G2-12): **918 / 918**.

```
npm test   (whole monorepo, run after the code and tests were final)
@sria/contracts   tests 8    pass 8    fail 0
@sria/cap         tests 575  pass 575  fail 0
@sria/web         tests 74   pass 74   fail 0      (re-run after one later web fix: 74 / 74)
root tests/       tests 363  pass 363  fail 0      EXIT 0
```

**1,020 / 1,020 passing** (+102): cap +68 (data versions and variance 32, BI export and parity 36), root +34 (plan template and hostile cases).
`npm run typecheck` exit 0 · `npm run build` exit 0 (contracts, cap, web).
`node apps/cap/scripts/parity.ts --simulate`: **100 checks, 100 passed, 0 failed** (SIMULATED; golden PROVISIONAL). `--live` without configuration: BLOCKED, exit 2.
`node apps/cap/scripts/export-bi-measures.ts`: 4 measures; `--tier pilot`: BLOCKED, exit 2 (no approved metric).

## 4. Defects found and fixed while testing (not hidden)

1. **Provenance named the wrong source for plan data.** A budget read from the lakehouse reported `gold view gold.fin_journal_line`. Found by a test; fixed with an additive `planApiName` capability, so plan data names the plan view.
2. **The audit hash ignored the plan version**, so a budget read and a forecast read would hash alike. Fixed (version added to the plan hash only when present, so existing hashes are unchanged).
3. **Negative zero**: a difference that rounds to zero could print `-0.00`. Fixed and tested.
4. **Web type error the test suite could not see.** Making `dataVersion` part of provenance broke the browser-demo provenance builder at *typecheck* time while every test still passed (tests do not typecheck). Found by `npm run typecheck`, fixed (`dataVersion: 'actual'`). Lesson recorded: typecheck and build are separate evidence from tests.
5. Two of my own first-draft tests asserted nothing (`|| true`); both were rewritten to assert real behaviour before being counted.

## 5. Security checks run

- `node scripts/security-sbom.mjs --audit`: **secret scan: 474 files, 0 findings**; SBOM 387 components. `npm audit` still reports the same 3 high advisories in `@sap/cds-dk` development tooling as before this phase (GAP-09); no dependency was added or changed.
- Plan reads inherit every G2-12 control: tenant predicate, bound parameters, independent validator, row-level tenant check, egress allowlist.
- The Power BI client validates every value before it enters DAX (tenant, company, year, period, currency), rejects non-GUID ids, never copies a response body or token into an error, and never serialises its token source.

## 6. Decisions

**Taken (ADR-024, Proposed):** versions are part of every query and hash; refusal rather than fallback; plan versions off by default; variance computed in the backend; the semantic layer is the only KPI definition; parity is three-way; the BI client is a test path only.
**Needed from people:** **D-28** budget/forecast source (Finance owner); **D-25** SAC entitlement; **D-04** Finance owner and metric approval; **D-24** embedding model (G2-14).

## 7. Open risks

1. Nothing here has touched Power BI. DAX behaviour, the token audience (`https://analysis.windows.net/powerbi/api/.default` is a candidate), blank-versus-zero for empty groups and the real response column names are unproven.
2. The plan-view contract may change when D-28 chooses a source.
3. Because `service principals cannot query RLS/SSO datasets` through this API, parity must run on a model without row-level security; production access control is a separate review (GAP-17).
4. The golden examples agree with the engine by construction on synthetic data; that proves consistency, not that Finance agrees with the definitions.
5. Behaviour change in existing code: provenance has one new field (`dataVersion`, defaults to actual); `AdapterCapabilities` gained optional `planApiName`.

## 8. Deviations from the plan

- Scripts live in `apps/cap/scripts/` (repository convention), not the root `scripts/`; the parity script is `parity.ts` (Power BI and a simulated client behind one interface) rather than `parity-powerbi.ts`; parity tests are in `apps/cap/test/bi-parity.test.ts` and `tests/dataproduct/platform-plan-lines.test.ts`, the golden file and its generator in `tests/parity/`.
- No `FINANCE-METRICS.md` regeneration and no version-metadata table: no budget owner or effective-date data exists to store (D-28).
- Goal slot, executable compare and the D11 evaluation moved to G2-14, where the AI path is changed together with its evaluation.

## 9. Human steps (not done; cannot be done by Claude Code)

1. **G-FIN-1** Finance owner confirms golden examples, tolerance and conventions (MC-3).
2. **G-PBI-1** Build the Power BI model from `docs/bi/POWER-BI-MODEL-SPEC.md`; **G-PBI-2** allow service-principal API access (MC-4); then run `node apps/cap/scripts/parity.ts --live`.
3. Decide **D-28** and load real plan data into `gold.fin_plan_line` (then reconcile).
4. (Conditional) **G-SAC-1/2** only if an SAC entitlement is verified (D-25).
5. Access-parity review with the Security owner.

## 10. Rollback

Plan versions are off unless a connection sets `planVersions` (or `FABRIC_PLAN_VERSIONS=on`), so removing that flag restores actuals-only behaviour. The data-version field defaults to `actual`; no data is written anywhere; the BI export only writes documents under `docs/bi/`. All of this phase's changes are additive.
