# Gap register (phases 13–16: G2-12 … G2-15)

**Purpose.** Fabric, Power BI, SAP and similar accounts are not available yet, so everything that needs them is *built as far as it can be without them*, proven on synthetic data and simulators, and **recorded here as a gap**. Nothing in this file is claimed as done. Each gap says who can close it, what it blocks, and how.

Rules this register follows: no secrets, no real financial data, no personal data. Simulated or synthetic results are never described as live. A gap is closed only when the evidence named in the last column exists.

_Last updated: 2026-12-05 (after G2-14). Phases G2-14 and G2-15 append their gaps below as they are built._

## Phase status (honest)

| Phase | Roadmap # | Built | Verified against | Complete? |
|---|---|---|---|---|
| G2-12 Enterprise data foundation | 13th | Yes (commits c869cc2, a132c91, e31a4d0) | **Simulator only** | **No.** Live criterion G2-12.8, the live part of G2-12.7 and the Finance review (G2-12.1) are pending |
| G2-13 Data versions, variance, BI parity | 14th | Yes | **Synthetic data and simulators only** | **No.** No Power BI model, no Finance-signed examples, no budget source |
| G2-14 BI-aware agent experience | 15th | Yes (tools, policy, registry, embed stub, links, honest labels) | **Synthetic data and stand-ins only** | **No.** Goal data-version slot, D11 evaluation and live gate, real embedding, browser/accessibility tests and SAC are not done |
| G2-15 | 16th | _not started_ | | |

"Complete" means every acceptance criterion has its evidence. "Built" means the code, tests and documents exist and pass against stand-ins.

## Gaps

Type: **HUMAN** (needs an account, a person's action, or a sign-off) · **DECISION** (a named decision nobody has taken) · **FOLLOW-UP** (engineering work deliberately left to a later phase) · **LIMIT** (a known limitation).

| ID | Phase | Type | Gap | Blocks | Owner | How it is closed (evidence) |
|---|---|---|---|---|---|---|
| GAP-01 | G2-12 | HUMAN | No Fabric workspace, lakehouse or gold table exists (sign-up unavailable) | G2-12.8, live G2-12.7, everything live below | You | Guides G-FAB-1, G-FAB-2 (seed: `docs/data/seed/`); send the non-secret values (checkpoint MC-1) |
| GAP-02 | G2-12 | HUMAN | No Entra application / service principal with a read role | Live connection | You (+ Security owner) | Guide G-ENTRA-1; secret kept in your own environment only |
| GAP-03 | G2-12 | HUMAN | Live discovery and live conformance never run; the SQL driver (`tedious`) is not installed; token audience, driver error numbers, required role and real column types are **candidates**, not facts | G2-12.8 | You + Claude Code | Run `docs/data/PLATFORM-CONNECTIVITY-RUNBOOK.md`; results go into `docs/data/FABRIC-FIELD-EVIDENCE.md` |
| GAP-04 | G2-12 | DECISION | **D-04**: no Finance owner/approver nominated, so nobody has reviewed `GOLD-LAYER-CONTRACT.md` (§11) and no metric is Finance-approved | G2-12.1, ADR-023 → Accepted, ADR-024 → Accepted, pilot/production metric export | Business sponsor | Nominate; owner reviews; ADR status changed |
| GAP-05 | G2-12 | DECISION | **D-22** first platform (default proposed: Fabric lakehouse) not confirmed by the sponsor | Scope of live work | Sponsor | Written decision |
| GAP-06 | G2-12 | DECISION | **D-23** SAP → lakehouse route and entitlement open (pilot default proposed: Route D, a Finance-approved extract) | Real SAP data in the lakehouse | SAP licence owner | Guide G-BDC-1, written answer (MC-2) |
| GAP-07 | G2-12 | DECISION | **D-26** identity model: this build assumes a technical read-only service principal | Production identity | Security owner | Written decision |
| GAP-08 | G2-12 | LIMIT | No admin write API for platform connection rows (by design: read-only admin). Rows are created by database row | Self-service setup | Engineering | Only if a write API is approved |
| GAP-09 | G2-12 | DECISION | `npm audit` fails in CI: 3 high advisories in `tar` and `ws` inside `@sap/cds-dk` (development tooling), not introduced by this work. `npm audit fix --force` would downgrade SAP tooling and was **not** run | Green CI | Engineering lead | Choose: override/pin versions, wait for an SAP release, or a time-boxed recorded exception |
| GAP-10 | G2-12 | LIMIT | Datasphere is a fixture-only slot; BDC has documentation only (no code). Neither is live | Any SAP-platform claim | — | Only after D-23 and entitlement |
| GAP-11 | G2-12 | LIMIT | Document balance check is valid only for views holding complete journal documents; off by default | Quality-flag completeness | Finance owner + data engineer | Confirm gold view completeness |
| GAP-12 | G2-13 | HUMAN | **No Power BI semantic model exists** | Live parity, any BI claim | You / BI developer | Guide G-PBI-1: build from `docs/bi/POWER-BI-MODEL-SPEC.md` (MC-4) |
| GAP-13 | G2-13 | HUMAN | The Power BI client has **never spoken to Power BI**; request shape and token audience are documented candidates; service-principal API access not enabled | Live parity | You (+ tenant admin) | Guide G-PBI-2, then `node apps/cap/scripts/parity.ts --live` (BLOCKED until configured) |
| GAP-14 | G2-13 | HUMAN | Golden KPI examples are **SYNTHETIC_PROVISIONAL**; Finance has not signed any | A parity sign-off | Finance owner | Guide G-FIN-1 (MC-3); file status → `FINANCE_SIGNED` |
| GAP-15 | G2-13 | DECISION | **D-28** budget/forecast source of truth undecided. `gold.fin_plan_line` is a *proposed* shape never validated against a real budget; plan versions are off by default and only synthetic budget exists | Real variance | Finance owner | Decision, then load and reconcile real plan data |
| GAP-16 | G2-13 | DECISION | **D-25** SAC entitlement and planning-data owner unknown; nothing built for SAC | SAC measures | Finance owner + SAP contact | Guide G-SAC-1; out of scope until verified |
| GAP-17 | G2-13 | HUMAN | Access parity: who may see what in Power BI versus in the platform is not reviewed. Service principals cannot query models with row-level security via this API, so parity is measured on a model without RLS | Production BI access | Security owner + BI developer | Written access review |
| GAP-18 | G2-13 | LIMIT | Behaviour of the real model for a group with no rows (blank vs 0) unknown; parity examples only cover groups with data | Edge-case parity | — | First live run |
| GAP-19 | G2-13 | LIMIT | Pilot/production BI export is **empty**: no metric is Finance-approved yet | A pilot BI model | Finance owner | Approve metrics in the semantic layer (D-04), regenerate |
| GAP-20 | G2-13 | PARTLY CLOSED | Variance is a data-product function and an exported measure only: no agent tool, no UI, goal `dataVersion` slot and executable compare, and the D11 evaluation set are **not built yet** | User-visible variance | Claude Code | Agent tool and read-only UI added in G2-14 (`get_variance_vs_plan`, provenance labels). Still open: the goal slot, the natural-language route and D11 (GAP-21, GAP-22) |
| GAP-21 | G2-14 | FOLLOW-UP | The agent goal has **no data-version slot**: "revenue versus budget" in plain language does not reach `get_variance_vs_plan`; the tool is callable but not yet planned from a question. `SourceSelector` is built but **not wired** into question submission | Natural-language variance | Claude Code | Add goal slot + planner route + clarification when the basis is missing, together with GAP-22 |
| GAP-22 | G2-14 | FOLLOW-UP | **D11 evaluation set** (`d11-platform-budget.jsonl`) and its live-model gate are **not built**; goal-understanding accuracy was not re-measured because the AI path was not changed | Any claim about natural-language plan questions | Claude Code + Finance reviewers | Write the set from policy (not from system output), run with a live model, ratchet the gate |
| GAP-23 | G2-14 | DECISION | **D-24** Power BI embedding model undecided; no capacity. Only the development **stub** provider exists and is refused in pilot and production | Embedded (in-page) reports | Licensing owner + sponsor | Guide G-PBI-3; then build a real provider with the same controls and test with a live token |
| GAP-24 | G2-14 | HUMAN | No BI report is registered in any tenant; `BiReportReferences` rows must be created by database row and the links have never been opened in Power BI or SAC | Link-out proof | You (BI developer) | Register one real report link in a pilot tenant; a signed-in user opens it; record in the G2-14 report |
| GAP-25 | G2-14 | LIMIT | No browser test and no accessibility (axe) run: the web test runner has no DOM, so React components are not render-tested. Only the pure presentation rules (18 tests) are tested | UI and accessibility claims | Claude Code | Playwright spec `bi-experience.spec.ts` with axe, run in CI |
| GAP-26 | G2-14 | LIMIT | Provenance was **not** bumped to a literal v3; only additive fields exist (`dataVersion`, plan view name). SAC links are not exercised (D-25) | Strict provenance versioning; SAC | — | Bump only when a consumer needs it; SAC after entitlement is verified |

## How to read a closed gap

When a gap is closed, add the date, who closed it, and the evidence file or test run, and change the phase table. Never delete a row.
