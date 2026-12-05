# KPI parity method (G2-13)

**Goal.** A KPI shown in AGENT SRIA and the same KPI shown in a Power BI report must be the same number, and Finance must be able to see that this is true. This document says how that is proven, what is already proven, and what is not.

## 1. Principle

The **semantic layer is the only place a KPI is defined** (ADR-024). Power BI *implements* approved definitions; it never defines them.

```
approved metric definitions (semantic layer, Finance-approved)
        │  node apps/cap/scripts/export-bi-measures.ts
        ▼
docs/bi/POWER-BI-MODEL-SPEC.md  +  docs/bi/bi-measures.export.json   (DAX generated, hash stamped)
        │  a person builds the model from the spec (guide G-PBI-1)
        ▼
Power BI semantic model  ──►  parity run  ◄──  engine (the data product)
                                   ▲
                       Finance-signed golden examples
```

## 2. Three-way check

For each golden example (company, fiscal year, period range, currency) and each metric:

| Side | Where the number comes from |
|---|---|
| **Golden** | Expected value, computed with whole-cent integer arithmetic that shares no code with the engine (final: signed by the Finance owner) |
| **Engine** | The real `getPerformance` data product |
| **BI** | The Power BI model through the Execute Queries API (or, for development only, a local evaluation of the exported definitions, labelled SIMULATED) |

A check **passes** only if all three agree within the tolerance in the golden file (currency 0.01, percent 0.01). When it fails, the report names the cause: `ENGINE_VS_GOLDEN`, `BI_VS_GOLDEN`, `ENGINE_VS_BI`, or a combination, so it is clear which side to investigate.

## 3. What is proven today (no Power BI account needed)

| Claim | Evidence |
|---|---|
| The exported definitions are deterministic and a changed metric version/status/rounding changes the hash | `apps/cap/test/bi-parity.test.ts` |
| The exported definitions mean what the engine means, to the cent, for every golden scope | the same file (independent evaluator vs engine, 100+ checks) |
| The golden examples are independent of the engine | `tests/parity/make-golden.mjs` (integer cents, no shared code) |
| The harness catches a wrong number and blames the right side | the same file |
| The Power BI client builds the documented request, refuses unsafe input, never leaks the token or a response body | the same file (fake transport) |

## 4. What is NOT proven (stays a gap until done)

| Gap | Why it matters | Who closes it |
|---|---|---|
| No Power BI model exists | The DAX has never run in Power BI | Human: guide G-PBI-1 |
| The Power BI client has never spoken to Power BI | The request shape and token audience are candidates from documentation | Human: guide G-PBI-2, then `node apps/cap/scripts/parity.ts --live` |
| Golden examples are **SYNTHETIC_PROVISIONAL** | They are not Finance's numbers | Finance owner: guide G-FIN-1 |
| Blank versus zero for an empty group in the real model | Could show a KPI as blank where the engine says 0 | Live run |
| Row-level security | Microsoft states service principals are not supported for datasets with RLS or SSO for this API, so parity must be measured on a model without RLS, and access control is reviewed separately | Security owner + BI developer |
| SAC | No entitlement verified (D-25); nothing built | Out of scope until D-25 |

## 5. Running it

```
node apps/cap/scripts/export-bi-measures.ts                  # writes the spec + export (default tier: local)
node apps/cap/scripts/parity.ts --simulate                   # development check, labelled SIMULATED
node apps/cap/scripts/parity.ts --live                       # needs POWERBI_* ids and the secret in the local environment
```

`--live` is **BLOCKED** (exit 2) unless `POWERBI_WORKSPACE_ID`, `POWERBI_DATASET_ID`, `POWERBI_TENANT_ID`, `POWERBI_CLIENT_ID` and `FABRIC_CRED__POWERBI` (the client secret value, in your own shell only, never in a file or in git) are set. Exit codes: 0 all pass, 1 a check fails, 2 blocked.

## 6. Sign-off rule

A parity result supports a sign-off only if **all** of these are true: the golden file status is `FINANCE_SIGNED`; the BI side is a real model (the report says LIVE, not SIMULATED); the export hash in the report equals the hash of the model's definitions; every check passes. The report states each of these.
