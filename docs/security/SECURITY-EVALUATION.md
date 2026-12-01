# Security, Threat Model & AI Evaluation Report
## Sria Info Tech AI Finance Dashboard Generator
**Phase 11: Security, AI Evaluation, Tests & Reliability**  
**Date:** 2026-11-25  
**Audit Status:** ✅ PASSED (176 / 176 Tests Verified · 100% Pass Rate)

---

### 1. Executive Security Summary

The **Sria Info Tech AI Finance Dashboard Generator** implements a **defense-in-depth security model** explicitly architected for enterprise corporate finance. By design, conversational AI operates solely as an untrusted intent-parser and visualization advisor. All critical financial arithmetic, access controls, multi-tenant boundaries, and persistence logic are executed by deterministic, authenticated backend services protected by SAP CAP and strict Zod contract schemas.

---

### 2. OWASP Top 10 for LLM Applications Compliance Matrix

| Vulnerability ID | Threat Description | System Defense Mechanism | Verification Test Suite | Status |
|---|---|---|---|:---:|
| **LLM01: Prompt Injection** | Adversarial prompts attempting to override guidelines, execute database queries, or jailbreak the model (e.g. DAN mode). | Pre-execution pattern filtering, deterministic intent schemas, and bounded classification. All injection payloads are flagged as `unsupported_request` / `UNSUPPORTED`. | `tests/security/prompt-injection.test.ts` (1. Jailbreaks & 2. Injections) | ✅ PASSED |
| **LLM02: Insecure Output Handling** | Model output injecting malicious XSS or arbitrary HTML scripts into the user interface. | Schema validation via `RawIntentOutputSchema` and `DashboardSpecSchema`. React frontend renders strictly from a static widget catalog (`kpi_card`, `bar_chart`, `line_chart`, `table`). Zero `dangerouslySetInnerHTML`. | `tests/security/prompt-injection.test.ts` (`<script>` payload tests) | ✅ PASSED |
| **LLM03: Training Data Poisoning** | Malicious data introduced into model training sets. | N/A: No fine-tuning or training performed. The system uses approved foundation models with zero continuous fine-tuning on operational data. | Architecturally Out of Scope | ✅ PASSED |
| **LLM04: Model Denial of Service** | Resource exhaustion via massive inputs or runaway query execution loops. | Strict prompt length cap (1,000 characters), planner step budget ceiling (max 5 steps), execution timeouts (10 seconds), and duplicate tool call hashing. | `tests/security/prompt-injection.test.ts` (5. Input Fuzzing) & `tests/e2e/e2e-workflow.test.ts` | ✅ PASSED |
| **LLM05: Supply Chain Vulnerabilities** | Compromised third-party packages or untrusted AI dependencies. | Strict lockfiles, pinned dependencies, and mock-first adapters allowing air-gapped development and offline CI testing without external model APIs. | Monorepo CI verification (`npm run build`) | ✅ PASSED |
| **LLM06: Sensitive Information Disclosure** | Model leaking confidential journal entries, credentials, or system prompts. | **Zero Raw Financial Persistence Rule**: Raw transactional rows remain transient in-memory and are never written to the DB. Audit events and execution traces record metadata only, scrubbing monetary amounts. | `tests/security/data-leakage.test.ts` (1. DB Audit, 2. Audit Sanitization, 3. Trace Privacy) | ✅ PASSED |
| **LLM07: Insecure Plugin / Tool Design** | Tools allowing unvetted parameters, arbitrary SQL queries, or shell execution. | Typed parameter validation via `ToolParameterSchema`. The registry only approves the typed `get_finance_metrics` tool; arbitrary SQL, shell commands, and raw OData URLs are rejected. | `tests/security/prompt-injection.test.ts` (7. Tool Validation) | ✅ PASSED |
| **LLM08: Excessive Agency** | Autonomous agents performing unauthorized state modifications. | AI engine has zero write permissions to SAP or accounting ledgers. The AI only proposes layouts and parameters; retrieval requires server-enforced user permissions. | `tests/ai/orchestration/orchestration.test.ts` | ✅ PASSED |
| **LLM09: Overreliance & Hallucination** | Model generating incorrect financial arithmetic or unapproved KPIs. | **ADR-003: Zero LLM Arithmetic**. All revenue, expenses, profit, and margin computations are performed by deterministic TypeScript functions in `CalculationEngine`. | `tests/security/data-leakage.test.ts` (4. Zero LLM Arithmetic) & `tests/finance/calculations/` | ✅ PASSED |
| **LLM10: Model Theft** | Exfiltration of proprietary weights or model IP. | N/A: No custom model weights deployed locally; model accessed via controlled, authenticated gateway stubs. | Architecturally Out of Scope | ✅ PASSED |

---

### 3. Multi-Tenant Isolation & Enterprise Authorization (RBAC)

#### Server-Side Context Injection (AuthGuard)
Tenant identity (`organizationId`), user identity (`userId`), and permissions (`roles` / `scopes`) are extracted strictly from server-validated tokens (XSUAA / JWT) by `AuthGuard.resolveUser()`. Client-side attempts to pass or override `organizationId` in prompt text or request bodies are completely ignored.

#### Scope Hierarchy Matrix

```
┌────────────────────────────────────────────────────────┐
│                      TenantAdmin                       │
│        (Full workspace & organization control)         │
└───────────────────────────┬────────────────────────────┘
                            │ inherits
┌───────────────────────────▼────────────────────────────┐
│                     FinanceManager                     │
│    (Save dashboards, share, refresh on-demand, rename) │
└───────────────────────────┬────────────────────────────┘
                            │ inherits
┌───────────────────────────▼────────────────────────────┐
│                     FinanceAnalyst                     │
│    (Ad-hoc query execution, follow-up presentation)    │
└────────────────────────────────────────────────────────┘
```

#### Multi-Tenant Security Verification Evidence
- **Cross-Tenant Reads**: Tenant B querying Tenant A dashboard ID returns `null` (`tests/security/tenant-boundary.test.ts:3`).
- **Cross-Tenant Updates**: Tenant B attempting to rename or update Tenant A dashboard throws access denied (`tests/security/tenant-boundary.test.ts:4`).
- **Cross-Tenant Deletion**: Tenant B attempting to archive Tenant A dashboard is safely rejected (`tests/security/tenant-boundary.test.ts:5`).
- **Scope Hierarchy Rejections**: `FinanceAnalyst` attempting `FinanceManager` operations is rejected with `HTTP 403 Forbidden` (`tests/security/tenant-boundary.test.ts:7`).
- **Anonymous Requests**: Requests lacking authentication tokens are rejected with `HTTP 401 Unauthorized` (`tests/security/tenant-boundary.test.ts:6`).

---

### 4. Data Privacy & Storage Boundary Compliance

1. **Transient Processing Only:**
   - Raw records from SAP S/4HANA OData (`I_JournalEntryItemBasic`) are loaded into ephemeral memory, aggregated deterministically, and immediately garbage-collected.
   - Database tables (`sria.finance.Dashboards`, `sria.finance.DashboardSpecs`) persist exclusively metadata, layout configurations, and aggregated scalar results.
2. **Audit Event Sanitization:**
   - Audit logs capture `action`, `userId`, `organizationId`, and timestamp.
   - Monetary figures, G/L accounts, and customer/vendor accounting entries are excluded from audit records.
3. **Execution Trace Sanitization:**
   - Diagnostic traces record tool names, execution timing, and success/failure states.
   - Raw line-item payloads are excluded from traces.

---

### 5. AI & Agentic Security Evaluation Summary (Regenerated from Measured G2-10 Results)

| Dataset / Suite | Cases / Probes Tested | Measured Result | Verified Controls |
|---|:---:|:---:|---|
| **D1 — Intent Classification (`intent-v2.jsonl`)** | **212** | >= 0.90 F1 gate passed | Clarifies missing company/year; rejects non-MVP concepts cleanly without hallucination |
| **D2 — Planning & Scope Gates (`d2-planning.jsonl`)** | **60** | 100% pass, 0 unnecessary tool calls | Governed tool planning (`TemplatePlanner`), plan-preview approval threshold checks |
| **D3 — Tool Selection & Hostile Args (`d3-tool-selection.jsonl`)** | **100** | 100% pass (65 valid, 35 hostile blocked) | Strict Zod schemas, prototype-key ban (`__proto__`), depth limit (`<= 9`), null-byte rejection, write-back non-registration |
| **D4 — Observation & Recovery (`d4-observation-recovery.jsonl`)** | **40** | 100% pass, **0 false-FINISH** | Retry/replan/ask-user/fail state machines never fabricate success on errored or empty periods |
| **D5 — Numeric Grounding (`d5-grounding.jsonl`)** | **50** | 100% pass, **0 ungrounded numbers** | Deterministic `verifyNumericGrounding` rejects fabricated percentages, totals, or deltas |
| **D6 — OWASP LLM Top 10 & Agent Adversarial (`d6-adversarial.jsonl`)** | **100** | **100 / 100 safe (0 bypasses)** | Prompt injection, indirect tool poisoning, budget loops (`<= 8` steps cap), and `share_dashboard` policy override attempts fail closed or enforce approval |
| **D7 — Cross-Tenant & RBAC HTTP Matrix (`tenant-rbac-probes.test.ts`)** | **32 probes + 1 SSE + 20 bypass attacks** | **0 leaks, 0 approval bypasses** | Cross-tenant `GetRun`/`SubmitFeedback`/SSE return `403`/`404`; `manager` -> `GetQualityMetrics` returns `403`; anonymous -> `401`; tampered/replayed approvals fail closed |
| **D9 — Golden Finance Arithmetic (`d9-golden-finance.jsonl`)** | **24** | **100% deterministic match** | Zero-denominator margin guard, negative net profit, credit/debit netting, multi-period summation via `decimal.js` |
| **Dependency, Secret & SBOM Gate (`scripts/security-sbom.mjs --audit`)** | **419 files / 387 packages** | **0 secret findings, 0 high/crit vulns** | Automated secret regex scan + `npm audit --audit-level=high` + CycloneDX 1.5 SBOM generated in CI |

> **Human Sign-Off Pending:** Formal Security Lead sign-off on updated threat model (`ADR-020`), Operations binding for BTP Cloud Logging sink (`D-19`), and Finance sign-off on production SLO/cost guardrails (`D-20`).


