# Approved AI Tool Catalog (G2-06 — §11 Governed Manifests)

**Phase:** G2-06 — Governed Tool Platform & Analytical Tools (`ADR-010`)  
**Status:** Active & Enforced (`createGovernedToolRegistry()` registers 23 tools; registration fails closed if any §11 field is missing)

---

## 1. Tool Governance Policy

In accordance with **ADR-003** and **ADR-010**:
- Every registered tool must satisfy the complete 19-field **§11 `ToolManifest`** (`name`, `version`, `family`, `priority`, `purpose`, `input`, `output`, `permissions`, `risk`, `approval`, `idempotency`, `timeoutMs`, `retry`, `dataClass`, `digestFields`, `audit`, `failure`, `outputDigest`, `execute`). Missing or invalid fields throw `ManifestValidationError` at startup.
- Caller roles (`FinanceAnalyst`, `FinanceManager`, `MetricApprover`, `TenantAdmin`), argument payload size (`<= 16 KB`), nesting depth (`<= 6`), prototype keys (`__proto__`, `constructor`, `prototype`), null bytes, and strict Zod input/output schemas are enforced inside `ToolRegistry.execute()`.
- Outputs entering LLM prompts or persisted SSE events/steps pass strictly through per-manifest `digestFields` allowlists and neutralized `<data type="tool_output">` delimiters — raw SAP ledger rows and unlisted fields never reach model context.
- Financial comparisons and variance decompositions execute deterministically in `decimal.js` (`ROUND_HALF_UP`) and refuse mixed-currency arithmetic without approved FX conversion.

---

## 2. Registered Tool Families (23 Tools: P0, P1, P2)

### Finance Family
| Tool | Version | Priority | Permissions | Risk | Idempotency | Timeout | Digest Fields |
|---|---|:---:|---|---|---|---|---|
| `get_finance_metrics` | `2.1.0` *(G2-14: optional `dataVersion`, `source`)* | P0 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 10,000ms | `companyCode, fiscalYear, fiscalPeriod, sourceType, isSynthetic, recordCount, calculatedAt, metrics, dataQuality, provenance` |
| `get_finance_breakdown` | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 10,000ms | `companyCode, fiscalYear, groupBy, slices, isSynthetic, provenance` |

### Analytic Family
| Tool | Version | Priority | Permissions | Risk | Idempotency | Timeout | Digest Fields |
|---|---|:---:|---|---|---|---|---|
| `compare_entities` | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 12,000ms | `kind, baselineLabel, targetLabel, currency, fiscalYear, rows, isSynthetic, provenance, qualityFlags` |
| `compare_periods` | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 12,000ms | `kind, baselineLabel, targetLabel, currency, rows, isSynthetic, provenance, qualityFlags` |
| `explain_variance` | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 12,000ms | `entity, metricId, metricLabel, currency, baselinePeriodLabel, targetPeriodLabel, baselineValue, targetValue, totalDelta, totalDeltaText, percentChange, percentChangeText, direction, breakdownDimension, drivers, narrative, grounded, isSynthetic, provenance` |
| `analyze_trend` | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 10,000ms | `entity, fiscalYear, metricId, metricLabel, currency, direction, min, max, average, points, isSynthetic, provenance` |
| `get_variance_vs_plan` *(G2-14)* | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 15,000ms | `query, entries, provenance, converted` |
| `detect_anomalies` *(provisional D-11)* | `0.1.0` | P2 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 10,000ms | `entity, fiscalYear, metricId, methodStatus, mean, stdDev, anomalies, isSynthetic, provenance` |

### Dashboard Family
| Tool | Version | Priority | Permissions | Risk | Idempotency | Timeout | Digest Fields |
|---|---|:---:|---|---|---|---|---|
| `create_dashboard` | `1.0.0` | P0 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 12,000ms | `widgetCount, resultCount, isSynthetic, title, dashboardId` |
| `modify_dashboard` | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 10,000ms | `title, widgetCount, reusedExistingData, appliedOperations, preferredChartMode, summary` |
| `save_dashboard` | `1.0.0` | P1 | FinanceManager, TenantAdmin | medium | `keyed` | 8,000ms | `dashboardId, title, savedAt, status` |
| `reopen_dashboard` | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 8,000ms | `dashboardId, title, isStale, retrievedAt` |
| `refresh_dashboard` | `1.0.0` | P1 | FinanceManager, TenantAdmin | medium | `keyed` | 12,000ms | `dashboardId, refreshedAt, isStale, title` |

### Platform Family
| Tool | Version | Priority | Permissions | Risk | Idempotency | Timeout | Digest Fields |
|---|---|:---:|---|---|---|---|---|
| `get_metric_definition` | `1.0.0` | P0 | FinanceAnalyst, FinanceManager, MetricApprover, TenantAdmin | low | `pure` | 5,000ms | `found, metricId, explanation, version, status, executable, aliases` |
| `search_glossary` | `1.0.0` | P0 | FinanceAnalyst, FinanceManager, MetricApprover, TenantAdmin | low | `pure` | 5,000ms | `query, exactResolution, scannedMetricIds, unsupportedTerms` |
| `get_data_provenance` | `1.0.0` | P0 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 8,000ms | `citation, provenance` |
| `list_data_sources` *(G2-14)* | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 5,000ms | `sources` |
| `open_bi_report` *(G2-14)* | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 5,000ms | `available, link, reason, message` |
| `get_run_status` | `1.0.0` | P1 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 5,000ms | `found, runId, state, stepCount, usage, traceId, failureCode` |
| `build_report` *(provisional D-12)* | `1.0.0` | P2 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 15,000ms | `reportId, title, generatedAt, isSynthetic, summary, sections, citations` |
| `export_report` *(local formats only per D-12)* | `1.0.0` | P2 | FinanceAnalyst, FinanceManager, TenantAdmin | low | `pure` | 5,000ms | `reportId, format, mimeType, filename, byteLength` |

---

## 3. Governed Skills (`SkillRegistry`)

| Skill | Task Type(s) | Tool Sequence | Model Narrative |
|---|---|---|---|
| `create_dashboard` | `create_dashboard` | `get_finance_metrics` -> dashboard compilation | Grounded summary (`citeProvenance: true`) |
| `answer_question` | `answer_question` | `get_finance_metrics` -> `get_data_provenance` | Grounded summary (`citeProvenance: true`) |
| `compare` | `compare` | (`compare_entities` \| `compare_periods`) -> `get_data_provenance` | Grounded comparison summary |
| `explain_variance` | `analyze_variance` | `explain_variance` -> `get_data_provenance` | Deterministic grounded attribution |
| `explain_metric` | `explain_metric` | `get_metric_definition` -> `search_glossary` | Deterministic catalog explanation |
| `modify_dashboard` | `modify_dashboard` | `modify_dashboard` (presentation ops = 0 data calls; `add_filter`/`refresh` = governed query) | Deterministic confirmation |

---

## 4. Blocked Outward-Facing & Unapproved Signatures

| Tool Name | Action Taken | Rationale |
|---|---|---|
| `share_dashboard` | Rejected at `ToolRegistry.register` & `.execute` | Explicitly blocked until G2-08 human approval workflow (`on-share`) |
| `send_email` | Rejected at `ToolRegistry.register` & `.execute` | Outward-facing notification blocked until G2-08 |
| `post_webhook` | Rejected at `ToolRegistry.register` & `.execute` | Outward-facing webhook blocked until G2-08 (SSRF/exfiltration control) |
| `external_export` | Rejected at `ToolRegistry.register` & `.execute` | External export destination blocked until G2-08 |
| `execute_arbitrary_sql` / `run_shell_command` / `fetch_arbitrary_url` / `query_sap_table` | Rejected (`ToolRegistry` allowlist) | Prohibits arbitrary SQL, shell execution, SSRF, or unapproved SAP table reads |
