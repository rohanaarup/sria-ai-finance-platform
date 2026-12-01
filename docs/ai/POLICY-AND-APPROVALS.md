# Policy Engine & Human-in-the-Loop Approvals (G2-08, Decisions D-14 & D-15)

**Phase:** G2-08 (`Pri P0 · Size L · Un-gated`)  
**Rollback Flag:** `POLICY_ENGINE=on|off` (default `on`)  
**Related ADR:** [ADR-019](../architecture/DECISIONS.md#adr-019-typed-policy-decision-point-bound-approvals--human-in-the-loop-controls-g2-08-decisions-d-14--d-15)

---

## 1. Security Model & Policy Decision Point (`PolicyDecisionPoint`)

The Policy Decision Point (`apps/cap/srv/agent/policy/decision-point.ts`) evaluates **only** verified system metadata against the typed policy table (`apps/cap/srv/agent/policy/policy-table.ts`):

- **Inputs evaluated:** `(tool name, §11 manifest risk/approval/dataClass, verified JWT/mock userRoles, environment tier, permitted entity set, scope expansion signals, estimated run cost)`.
- **Strict Non-Influence Invariant:** Free-text user prompts, `AgentGoal.rationale`, LLM `goalSummary`, and `step.purpose` strings **never** enter policy evaluation.
- **Outcomes:** Every evaluation yields `ALLOW | REQUIRE_APPROVAL | DENY` plus a typed catalogued `reasonCode` from `REASON_CODE_CATALOG` (`apps/cap/srv/agent/policy/reason-codes.ts`).
- **Immutability & Audit:** Every `ALLOW`, `REQUIRE_APPROVAL`, and `DENY` is persisted to both `sria.finance.PolicyAuditLogs` and `sria.finance.AuditEvents`.

### Precedence & Key Policy Rules
1. **SAP Write-Back & Unapproved Egress (`DENY`):** Tools matching SAP write-back patterns (`post_*`, `write_*`, `update_*`, `patch_*`, `insert_*`, `book_*`, `reverse_*`, `sap_write*`, `modify_erp`, `delete_ledger`) or outward egress (`send_email`, `post_webhook`, `external_export`) are permanently blocked at `ToolRegistry` registration AND always `DENY` at policy evaluation (`DENY_SAP_WRITE_BACK`, `DENY_EXTERNAL_EXFILTRATION`).
2. **Role & Entity Authorization (`DENY`):** Missing §11 `permissions` -> `DENY_ROLE_INSUFFICIENT`; unpermitted `companyCode` -> `DENY_ENTITY_UNAUTHORIZED`.
3. **Sensitive Tools Behind Approval (`REQUIRE_APPROVAL`, D-14/D-15):**
   - `share_dashboard` (`APPROVAL_SENSITIVE_SHARE`, `orgWide: true`, `requiresSeparateApprover: true`)
   - `delete_dashboard` (`APPROVAL_SENSITIVE_DELETE`, `orgWide: true`, `requiresSeparateApprover: true`)
   - `export_report` (`APPROVAL_SENSITIVE_EXPORT`, `orgWide: false`, `requiresSeparateApprover: false`)
4. **Tier-Sensitive Controls (`REQUIRE_APPROVAL`):** `save_dashboard` / `refresh_dashboard` in `production` tier and `detect_anomalies` (provisional awaiting D-11) in `pilot`/`production` tiers (`APPROVAL_ELEVATED_TIER`).
5. **Plan Preview Thresholds (D-14 provisional defaults):** Plans with `> 3` steps (`POLICY_PLAN_PREVIEW_MAX_STEPS=3`) or `> 2` distinct entities (`POLICY_PLAN_PREVIEW_MAX_ENTITIES=2`) trigger Plan Preview approval (`APPROVAL_PLAN_PREVIEW_THRESHOLD`).
6. **Scope-Expanding Replans (`REQUIRE_APPROVAL`):** Any replan introducing new entities, new tools, or widened fiscal periods re-enters `PolicyDecisionPoint` via `detectScopeExpansion` and requires approval (`APPROVAL_SCOPE_EXPANSION`).

---

## 2. Cryptographic Approval Binding (`ApprovalRequests`)

Each `ApprovalRequests` row (`apps/cap/db/approval.cds`) is bound in `apps/cap/srv/agent/approvals/binding.ts` to:

- `(tenantId, runId, stepId, tool, argsHash, requesterId, expiresAt)`
- Where `argsHash = sha256(canonicalJson(args))` (key-order-normalized recursive canonical JSON).

**Verification & Fail-Safe Guarantees:**
- **Argument Tampering:** Any edit to step arguments changes `argsHash` and is rejected (`ARGS_HASH_MISMATCH`).
- **Cross-Run / Cross-Step / Cross-User Replay:** Mismatched `runId`, `stepId`, `tool`, `tenantId`, or `requesterId` fails closed.
- **EditPlan Invalidation:** Calling `EditPlan` invalidates all prior pending/approved approvals for modified steps and `plan_preview`, creates a new plan revision, re-validates via `PlanValidator`, and issues fresh approvals if required.
- **Fail-Safe Expiry:** Expired approvals (default TTL `15m` via `POLICY_APPROVAL_TTL_MS=900000`) transition to `EXPIRED` and cancel the waiting run — **never** auto-approving.
- **Decision D-15 Separation of Duties:** Organization-wide/sharing/deletion actions (`orgWide: true` or `requiresSeparateApprover: true`) enforce `decidedBy !== requesterId`.

---

## 3. Governed Operations & UI Controls

### CAP `AgentService` (`/api/agent`)
- `ListApprovals(runId, status, limit)` — returns tenant-scoped approvals (`FinanceManager` / `RunApprover` / `TenantAdmin` see tenant queue; callers always see their own run approvals).
- `ApproveStep(approvalId, comment, sync)` / `RejectStep(approvalId, comment)` — enforces role + D-15 separation; rejecting cancels wait with zero side effects.
- `PauseRun(runId, reason)` / `ResumeRun(runId, sync)` — pauses at step boundaries (`PAUSED`) and resumes remaining steps cleanly without duplicating completed work.
- `RetryStep(runId, stepId, sync)` — retries failed step in-place (`PAUSED` / `AWAITING_APPROVAL`) or via continuation (`FAILED`).
- `EditPlan(runId, patchJson, sync)` — edits parameters, invalidates bound approvals, re-validates, and resumes/awaits fresh approval.

### Frontend (`apps/web/src/components/agent/`)
- `PlanPreview.tsx`: Displays steps, tools, entities/data classes touched, estimated cost/duration, `whatChanges` summary, and Approve / Edit Parameters / Cancel actions.
- `ApprovalCard.tsx` & `ApprovalInbox.tsx`: Displays bound approval details (`reasonCode`, `argsHash` prefix, TTL countdown, D-15 notice) with global sidebar `Approvals` inbox + Escape-key accessibility.
- `RunControls.tsx`: Pause / Resume / Cancel / Retry Step / Retry Run toolbar paired with a `role="status" aria-live="polite"` waiting-state announcement banner.

