# apps/cap/srv/dataproduct

**System:** SAP and data

**What it is:** The financial-performance data product: where figures come from (mock, S/4HANA, Datasphere, Fabric), variance, access rules and the query planner/validator.

**Read first:** `financial-performance.ts`, then `platform/query-plan.ts`.

**Careful here:** `access.ts` (which company codes a user may see) and `platform/query-validator.ts` (no free SQL).

See `docs/learning/CODE-MAP.md` for the whole map.
