# Phase report: G2-14: BI-Aware Agent Experience & Embedded Analytics

**Phase:** G2-14 (Phase 15 of the twelve-plus-four roadmap) · P1 · L · live parts gated
**Status:** **Built and verified on SYNTHETIC data and STAND-INS only. NOT complete.** The natural-language route, the D11 evaluation, real embedding, browser/accessibility tests and anything that needs a BI tenant are PENDING and are not ticked. ADR-025 is **Proposed**.
**Date:** 2026-12-05 · **Prerequisite:** G2-12 and G2-13 are built but not live-verified (see `docs/implementation/GAP-REGISTER.md`).

> Plain-language summary: the agent now has tools to list the data sources a workspace can use, to compare actuals with a plan version using exact backend arithmetic, and to hand back a link to a BI report the user is allowed to open. The screen names the real data platform and the data version instead of always saying "Live SAP". Embedding a report inside the page is switched off by default and only a clearly-labelled development stand-in exists. What is *not* done: asking "revenue versus budget" in plain words does not yet reach the variance tool (the agent's goal has no data-version slot and the evaluation set for it is unwritten), and no real Power BI or SAC report has ever been opened. Those are listed as gaps for you to close.

## 1. Scope delivered versus planned

| Planned | Delivered | Notes |
|---|---|---|
| Tools `list_data_sources`, `open_bi_report` | Both, §11 manifests, strict schemas, digest allowlists | `open_bi_report`'s digest omits the URL |
| Variance tool | `get_variance_vs_plan` over `getVariance` | Not in the original new-files list; needed so G2-13's variance is reachable by the agent |
| `get_finance_metrics` accepts version and source | v2.1.0, optional `dataVersion` and `source`, source validated for the tenant, legacy path refuses non-actual | |
| BI report registry | `BiReportReferences` table, `bi-links.ts`, strict `BiReportRefSchema` | Rows by database row only (GAP-08 pattern) |
| Embed-token service | `EmbedTokenService` + `StubEmbedTokenProvider`, off by default, refused with the stub in pilot/production | **Stub only.** No real provider (D-24) |
| HTTP surface | `/api/v1/bi`: `dataSources()`, `reports()`, `embedStatus()`, `embedToken(reportId)` | 403 off, 404 not embeddable or other tenant, 429 rate limit |
| Provenance additions | Additive `dataVersion` and plan view name; platform label rule | **No literal provenance v3 bump** (deviation, ADR-025 §6) |
| Policy | New tools added to existing allow rules | No new approval path |
| UI: platform badge, version, link, embedded component | Provenance badge (honest platform and version), read-only Data sources and BI panel, report link, embed component (link/stub/embed note) | `SourceSelector` built but **not wired** (GAP-21) |
| Goal data-version slot, planner route, clarification | **Not built** | GAP-21 |
| D11 dataset and live-model gate | **Not built** | GAP-22 |
| Browser spec with axe | **Not built / not run** | GAP-25 |
| SAC links | **Not applicable** (D-25) | GAP-26 |

## 2. Acceptance criteria

The roadmap lists the criteria for this phase; they are summarised here by capability, with an honest result for each.

| # | Capability | Result | Evidence |
|---|---|---|---|
| 1 | The agent can list sources and versions for the caller's tenant only, with no endpoint or credential detail | **PASS (tool level)** | `platform-tools.test.ts`: other tenants' rows absent, only allowlisted fields, hostile inputs refused |
| 2 | Variance against plan is deterministic and refuses a source that cannot serve the plan | **PASS (synthetic and simulator)** | `platform-tools.test.ts` and G2-13 `data-versions.test.ts` |
| 3 | A BI link is returned only for the caller's tenant and role; cross-tenant is indistinguishable from missing; no BI configured is a non-error | **PASS** | `platform-tools.test.ts`, `bi-http.test.ts` (real DB rows) |
| 4 | No URL, token, endpoint or credential reaches model context, logs or audit | **PASS for the code that exists** | Digest tests; embed audit holds report alias and expiry only; a mutation check proved the guards fail when removed |
| 5 | Embed token: off by default, short-lived, rate-limited, tenant and role checked, stub refused in pilot/production | **PASS for the stub provider** | `bi-embed.test.ts` (includes the pilot/production refusal), `bi-http.test.ts` |
| 6 | Embedded report works with a real provider | **NOT DONE** | D-24 undecided, no capacity (GAP-23) |
| 7 | A report link opens in Power BI / SAC for a signed-in user | **PENDING** | No report registered anywhere (GAP-24) |
| 8 | Platform and version are shown honestly in the UI | **PASS for the pure rules; component rendering not tested** | `bi-presentation.test.ts` (18 tests). Components typechecked and built, not rendered (GAP-25) |
| 9 | "Compare to budget" in plain language: clarification when incomplete, deterministic variance when complete | **NOT DONE** | Goal has no version slot (GAP-21) |
| 10 | Goal-understanding evaluation re-measured with a stated gate for the new slot (D11) | **NOT DONE** | AI path unchanged; no D11 set (GAP-22) |
| 11 | Browser tests with accessibility checks | **NOT DONE** | GAP-25 |
| 12 | Docs, tool catalogue, ADR and report with measured counts | **PASS** | `docs/ai/PLATFORM-TOOLS.md`, `docs/ai/TOOL-CATALOG.md` (23 tools), ADR-025, this report |

## 3. Measured test results

Baseline before this phase (last full green run, after G2-13): **1,020 / 1,020**.

```
npm test   (whole monorepo, final code, exit code captured directly: EXIT=0)
@sria/contracts   tests 8    pass 8    fail 0
@sria/cap         tests 604  pass 604  fail 0
@sria/web         tests 92   pass 92   fail 0
root tests/       tests 447  pass 447  fail 0
```

**1,151 / 1,151 passing** (+131): cap +29 (embed service 19, BI HTTP 10), web +18 (presentation rules), root +84 (platform tools; the two registry-count tests were updated from 20 to 23 tools).
`npm run typecheck` exit 0 (cap and web) · `npm run build` exit 0 (contracts, cap, web; the chunk-size warning is pre-existing).
`node scripts/security-sbom.mjs --audit`: **secret scan: 495 files, 0 findings**; SBOM 387 components. `npm audit` still reports the same 3 high advisories in `@sap/cds-dk` development tooling (GAP-09); no dependency was added or changed.

## 4. Defects found and fixed while testing (not hidden)

1. **BI rows from the database were all rejected.** Managed columns (`ID`, `createdAt`, …) hit the strict schema, so a real registry would have served nothing while unit tests with plain objects passed. Found by the HTTP test using real DB rows. First fix picked known fields only.
2. **That first fix was too loose.** The full-suite run showed a row with an extra `token` field now loaded (the field was dropped silently). Fixed: managed columns are ignored, but **any other unknown field rejects the row**. A test already covered it; it caught my own regression.
3. **Tests that injected in-memory registries were overwritten by database loads**; the HTTP test now seeds real rows in one transaction.
4. **The old source label said "S/4HANA Live" for everything** in the provenance tool and the report citation; replaced by a label derived from source type and synthetic flag. The provenance badge's header was hard-coded "Live SAP"; now it reflects the source.
5. **A web type error the tests could not see** (G2-13 lesson repeated: the demo provenance builder missed `dataVersion`). Caught by typecheck.
6. Two vacuous `|| true` assertions and one leftover host assertion in my first-draft tests were rewritten before being counted.
7. I cited decisions D-24/D-25 from memory in ADR-024; checked against the roadmap and corrected.

## 5. Security checks run

- Tools: strict inputs, tenant taken from the verified request only, role checks, digest allowlists. 84 tool tests include hostile ids, forged inputs and credential-shaped rows.
- Links: https only, no user info, no token-like query, no fragment, no spaces; a link failing the same check in the browser helper is blocked with a message.
- Embed: off by default; rate-limited; TTL clamped; refused with the stub in pilot/production; the token is never audited or logged; the page never requests one.
- Mutation check: removing a guard made the matching test fail (guards are real, not decorative).
- No secret, URL of a real tenant or real financial data is in the repository (secret scan: 0 findings).

## 6. Decisions

**Taken (ADR-025, Proposed):** three read-only tools; link-first reports; embed-token service off by default with a stub only; honest platform labels; provenance additive, no v3 bump; goal slot deferred together with its evaluation.
**Needed from people:** **D-24** embedding model and capacity (licensing owner, sponsor); **D-25** SAC; **D-04** Finance owner.

## 7. Open risks

1. No BI platform has been touched; link behaviour, trusted origins and the real embed token flow are unproven.
2. The stub provider could be mistaken for a working embed; mitigated by the UI note, the `stub: true` flag and the pilot/production startup refusal.
3. Natural-language plan questions are not routed; users reach variance only through the tool until GAP-21 and GAP-22 are closed.
4. Components are not render- or accessibility-tested (GAP-25).

## 8. Deviations from the plan

- Provenance not bumped to a literal v3; additive fields only.
- `get_variance_vs_plan` added (not in the original list).
- `SourceSelector` built but deliberately not wired.
- The goal slot, D11 set and browser spec moved to the gap register.

## 9. Human steps (not done; cannot be done by Claude Code)

1. **G-PBI-3** Decide the embedding model (D-24) and, only if licensed, provision capacity.
2. Register one real report link in a pilot tenant (`BiReportReferences` row) and have a signed-in user open it (GAP-24).
3. Finance reviewers to review the D11 set when it is written (GAP-22).
4. (Conditional) **G-SAC-3** only if an SAC entitlement is verified (D-25).

## 10. Rollback

Embedding is off unless `BI_EMBED=on`. The BI registry is a separate table and the new tools are additive entries in the registry and policy table; removing them restores the previous behaviour. `dataVersion` defaults to `actual`. Nothing writes to any external system.
