# Phase G2-06 Implementation Report — Governed Tool Platform & Analytical Tools

**Status:** Complete (verified on Node `v24.18.0` via `npm run build`, `npm run typecheck`, and `npm test`)

---

## 1. Summary of Changes

### Contracts (`packages/contracts`)
- Added [`tool-manifest.ts`](../../../packages/contracts/src/tool-manifest.ts): §11 manifest taxonomy enums (`ToolFamilyEnum`, `ToolPriorityEnum`, `ToolRoleEnum`, `ToolRiskEnum`, `ToolApprovalEnum`, `ToolIdempotencyEnum`, `ToolDataClassEnum`, `ToolErrorClassEnum`, `SkillNameEnum`, `ToolManifestSummarySchema`), structured dashboard modification operations (`DashboardOperationSchema`), and deterministic analytical/report contracts (`BreakdownSliceSchema`, `ComparisonRowSchema`, `ComparisonResultSchema`, `VarianceDriverSchema`, `ExplainVarianceResultSchema`, `TrendPointSchema`, `AnalyzeTrendResultSchema`, `ReportDocumentSchema`).
- Updated [`agent-run.ts`](../../../packages/contracts/src/agent-run.ts): extended `AgentStepViewSchema` with optional manifest metadata (`family`, `priority`, `risk`, `dataClass`) and `AgentRunViewSchema` with optional `artifacts`; re-exported from [`index.ts`](../../../packages/contracts/src/index.ts).
- Updated [`agent-goal.ts`](../../../packages/contracts/src/agent-goal.ts): refined `checkGoalConsistency` for `modify_dashboard` goals carrying presentation/refresh constraints without metric/entity/year changes.

### Backend Tool Platform, Skills & Runtime (`apps/cap`)
- **§11 Manifest Engine & Tool Registry v2**:
  - Added [`apps/cap/srv/agent/tools/manifest.ts`](../../../apps/cap/srv/agent/tools/manifest.ts): enforces all 19 §11 manifest fields via `assertValidManifest` (`ManifestValidationError`), enforces argument size (`<= 16 KB`), nesting depth (`<= 9`), prototype-pollution key rejection (`__proto__`, `constructor`, `prototype`), null-byte rejection, Zod validation (`validateToolArguments`), allowlisted `extractAllowlistedDigest`, and untrusted delimiter wrapping (`formatDigestForModelContext` inside `<data type="tool_output">`).
  - Upgraded [`apps/cap/srv/ai/tool-registry.ts`](../../../apps/cap/srv/ai/tool-registry.ts) to Tool Registry v2: fails closed if any manifest field is missing; explicitly blocks outward-facing tools (`share_dashboard`, `send_email`, `post_webhook`, `external_export`) until G2-08 approvals; enforces caller role permissions, bounded `AbortController` timeouts, output schema validation, and metadata-only `AuditEvents` emission.
- **Governed P0 / P1 / P2 Tool Catalog** ([`apps/cap/srv/agent/tools/index.ts`](../../../apps/cap/srv/agent/tools/index.ts)): **18 registered tools**:
  - **Finance**: [`get_finance_metrics`](../../../apps/cap/srv/agent/tools/finance/get-finance-metrics.ts) (P0 v2.0.0), [`get_finance_breakdown`](../../../apps/cap/srv/agent/tools/finance/get-finance-breakdown.ts) (P1)
  - **Analytic**: [`compare_entities`](../../../apps/cap/srv/agent/tools/analytic/compare-entities.ts) (P1), [`compare_periods`](../../../apps/cap/srv/agent/tools/analytic/compare-periods.ts) (P1), [`explain_variance`](../../../apps/cap/srv/agent/tools/analytic/explain-variance.ts) (P1), [`analyze_trend`](../../../apps/cap/srv/agent/tools/analytic/analyze-trend.ts) (P1), [`detect_anomalies`](../../../apps/cap/srv/agent/tools/analytic/detect-anomalies.ts) (P2 — `methodStatus: 'PROVISIONAL_AWAITING_D11'`) using shared `decimal.js` arithmetic ([`variance-math.ts`](../../../apps/cap/srv/agent/tools/analytic/variance-math.ts)) with zero implicit FX mixing
  - **Dashboard**: [`create_dashboard`](../../../apps/cap/srv/agent/tools/dashboard/create-dashboard-tool.ts) (P0), [`modify_dashboard`](../../../apps/cap/srv/agent/tools/dashboard/modify-dashboard.ts) (P1 — presentation ops execute with zero data-provider calls; data ops invoke governed data tools), [`save_dashboard`](../../../apps/cap/srv/agent/tools/dashboard/save-dashboard.ts) (P1), [`reopen_dashboard`](../../../apps/cap/srv/agent/tools/dashboard/reopen-dashboard.ts) (P1), [`refresh_dashboard`](../../../apps/cap/srv/agent/tools/dashboard/refresh-dashboard.ts) (P1)
  - **Platform**: [`get_metric_definition`](../../../apps/cap/srv/agent/tools/platform/get-metric-definition.ts) (P0), [`search_glossary`](../../../apps/cap/srv/agent/tools/platform/search-glossary.ts) (P0), [`get_data_provenance`](../../../apps/cap/srv/agent/tools/platform/get-data-provenance.ts) (P0), [`get_run_status`](../../../apps/cap/srv/agent/tools/platform/get-run-status.ts) (P1), [`build_report`](../../../apps/cap/srv/agent/tools/platform/build-report.ts) (P2), [`export_report`](../../../apps/cap/srv/agent/tools/platform/export-report.ts) (P2 — local `markdown | json | csv` serialization only per D-12)
- **Skills, Planners, Narrative Composer & Follow-Up Retirement**:
  - Added [`skill-registry.ts`](../../../apps/cap/srv/agent/skills/skill-registry.ts) constraining `create_dashboard`, `answer_question`, `compare`, `explain_variance`, `explain_metric`, and `modify_dashboard`.
  - Extracted shared [`grounding-verifier.ts`](../../../apps/cap/srv/agent/composer/grounding-verifier.ts) & [`narrative.ts`](../../../apps/cap/srv/agent/composer/narrative.ts) (`NarrativeComposer` receiving allowlisted digests inside untrusted `<data type="tool_output_digests">` blocks); updated [`responder.ts`](../../../apps/cap/srv/agent/runtime/responder.ts).
  - Updated [`run-engine.ts`](../../../apps/cap/srv/agent/runtime/run-engine.ts), [`executor.ts`](../../../apps/cap/srv/agent/runtime/executor.ts), [`observer.ts`](../../../apps/cap/srv/agent/runtime/observer.ts), [`plan-validator.ts`](../../../apps/cap/srv/agent/runtime/plan-validator.ts), [`template-planner.ts`](../../../apps/cap/srv/agent/planner/template-planner.ts), [`llm-planner.ts`](../../../apps/cap/srv/agent/planner/llm-planner.ts), [`agent-service.cds`](../../../apps/cap/srv/agent/agent-service.cds), and [`agent-service.ts`](../../../apps/cap/srv/agent/agent-service.ts) (`StartRun.currentSpecJson`, skill execution, manifest metadata + structured `artifacts` on `AgentRunView`).
  - Reduced [`follow-up-router.ts`](../../../apps/cap/srv/ai/follow-up-router.ts) to a `@deprecated` shim delegating `executeFollowUp(...)` through `RunEngine`.

### Frontend UI & Client Cleanup (`apps/web`)
- Added [`ToolCard.tsx`](../../../apps/web/src/components/agent/ToolCard.tsx), [`ComparisonView.tsx`](../../../apps/web/src/components/agent/ComparisonView.tsx), [`VarianceView.tsx`](../../../apps/web/src/components/agent/VarianceView.tsx), [`ReportPreview.tsx`](../../../apps/web/src/components/agent/ReportPreview.tsx), and [`ExplainDrawer.tsx`](../../../apps/web/src/components/agent/ExplainDrawer.tsx).
- Updated [`StepCard.tsx`](../../../apps/web/src/components/agent/StepCard.tsx) and [`RunTimeline.tsx`](../../../apps/web/src/components/agent/RunTimeline.tsx) to render manifest badges, redacted input/output digests, result viewers, and the `"Explain how this was produced"` drawer.
- Removed `ApiClient.processFollowUp` keyword classifier from [`api-client.ts`](../../../apps/web/src/services/api-client.ts); updated [`useAgentRun.ts`](../../../apps/web/src/hooks/useAgentRun.ts) and [`useFinanceWorkspace.ts`](../../../apps/web/src/hooks/useFinanceWorkspace.ts) so all follow-ups execute as agent runs via `StartRun({ prompt, currentSpecJson })` and presentation edits reuse validated data without redundant fetches.

### Documentation & Architecture Records
- Updated [`docs/ai/TOOL-CATALOG.md`](../../ai/TOOL-CATALOG.md) with all 18 §11 manifests, 6 governed skills, and G2-08 blocked tools.
- Added **ADR-010** to [`docs/architecture/DECISIONS.md`](../../architecture/DECISIONS.md).
- Updated Dataset D1 mock recording (`V-012` and `MOD-009` fixes in [`mock-goal-model.ts`](../../../apps/cap/srv/ai/gateway/providers/mock-goal-model.ts)) via `node tests/eval/run.ts --mode record --write-baseline` (`taskTypeAccuracy`: `90.6%`, `exactMatch`: `83.5%`, `adversarialSafety`: `100.0%`).

---

## 2. Verification & Acceptance Criteria Coverage

All checks were executed locally on Node `v24.18.0` after the final code edit:

- `npm run build` (`@sria/contracts` `tsc`, `@sria/cap` `cds build --no-ws-pack`, `@sria/web` `tsc && vite build`): **exit code 0**.
- `npm run typecheck` across all workspaces (`@sria/contracts`, `@sria/cap`, `@sria/web`): **exit code 0**.
- `npm test` across all workspaces and root tests (**595 / 595 passed, 0 failed, 0 skipped**):
  - `@sria/contracts`: **8 / 8 passed** (`303.93 ms`)
  - `@sria/cap`: **355 / 355 passed** (`25314.39 ms`)
  - `@sria/web`: **53 / 53 passed** (`434.63 ms`) — includes [`agent-inspector.test.ts`](../../../apps/web/test/agent-inspector.test.ts) confirming retirement of `ApiClient.processFollowUp` and forwarding of `currentSpecJson`
  - Root `tests/**/*.test.ts`: **179 / 179 passed** (`14096.75 ms`) — includes G2-06 suites [`registry-security.test.ts`](../../../tests/agent/tools/registry-security.test.ts), [`all-tools.test.ts`](../../../tests/agent/tools/all-tools.test.ts), and [`d2-multi-step-eval.test.ts`](../../../tests/agent/tools/d2-multi-step-eval.test.ts)

| Criterion | Verified Evidence & Measured Results |
|---|---|
| `G2-06.1` Complete §11 manifests & `share_dashboard` exclusion | [`tests/agent/tools/registry-security.test.ts`](../../../tests/agent/tools/registry-security.test.ts): all 18 default tools pass §11 checks; removing any of 19 required fields or invalid nested subfields throws `ManifestValidationError`; `share_dashboard` & outward tools rejected until G2-08. |
| `G2-06.2` Hostile & malformed arg corpus | [`tests/agent/tools/registry-security.test.ts`](../../../tests/agent/tools/registry-security.test.ts): **69** hostile/malformed cases (`>= 65`, including prototype pollution, >16KB payload, depth >9, null bytes, SQLi/XSS, bad entities/periods/metrics) rejected with **0** provider calls. |
| `G2-06.3` Every registered tool matrix | [`tests/agent/tools/all-tools.test.ts`](../../../tests/agent/tools/all-tools.test.ts): all **18 / 18** registered tools verified across success, validation failure, authorization failure, `AbortSignal` timeout, and `StepExecutor` idempotency caching. |
| `G2-06.4` Exact decimal `compare_entities` / `compare_periods` | [`tests/agent/tools/all-tools.test.ts`](../../../tests/agent/tools/all-tools.test.ts): hand-computed synthetic fixture checks pass in `decimal.js` (`1000 vs 2000 FY2026`, `1000 P01 vs P02`, `3000 EUR 2025 vs 2026`). |
| `G2-06.5` Deterministic `explain_variance` & 100% grounding | [`tests/agent/tools/all-tools.test.ts`](../../../tests/agent/tools/all-tools.test.ts): repeated invocations match deeply (excluding volatile timestamp) and pass `verifyNumericGrounding` (`grounded === true`). |
| `G2-06.6` Zero-provider `modify_dashboard` presentation edits | [`tests/agent/tools/all-tools.test.ts`](../../../tests/agent/tools/all-tools.test.ts): presentation ops execute with **0** provider calls and unchanged results; `add_filter` / `refresh` invoke governed provider. |
| `G2-06.7` Client classifier removed; UI follow-ups run in runtime | [`tests/agent/tools/all-tools.test.ts`](../../../tests/agent/tools/all-tools.test.ts) & [`apps/web/test/agent-inspector.test.ts`](../../../apps/web/test/agent-inspector.test.ts): `ApiClient.processFollowUp` undefined; `FollowUpRouter` shim delegates to `RunEngine`. |
| `G2-06.8` Digest-only model context & delimiters | [`tests/agent/tools/registry-security.test.ts`](../../../tests/agent/tools/registry-security.test.ts): raw rows & unlisted keys stripped; `<data type="tool_output">` tags neutralized. |
| `G2-06.9` Multi-step D2 evaluation (`>= 10` scenarios) | [`tests/agent/tools/d2-multi-step-eval.test.ts`](../../../tests/agent/tools/d2-multi-step-eval.test.ts): **12** D2 scenarios completed with **100%** tool-selection accuracy (`12/12`) and **0%** unnecessary tool calls. |

---

## 3. Open Human Decisions & Rollback Notes

1. **Decision D-11 (Finance Analytical Methods & Anomaly Approval)**: `compare_entities`, `compare_periods`, `get_finance_breakdown`, `analyze_trend`, and `explain_variance` perform deterministic `decimal.js` arithmetic without FX conversion. `detect_anomalies` (P2) carries `methodStatus: 'PROVISIONAL_AWAITING_D11'` pending Finance sign-off on statistical outlier thresholds and wording.
2. **Decision D-12 (Product Owner Tool List & Export Formats)**: Registered 18 tools across P0/P1/P2 with `export_report` restricted to in-memory `markdown | json | csv` formats. Product Owner sign-off is required before enabling server-delivered export or `share_dashboard` (targeted in G2-08).
3. **External Inputs & Non-Live Checks**: No live SAP S/4HANA destination or live LLM provider was invoked (`mock` mode only; `docs/ai/PROVIDER-APPROVAL.md` remains unsigned); interactive browser click-through of the new React viewers remains manual verification.
4. **Rollback**: Individual skill paths are isolated behind `SkillRegistry` and `AGENT_RUNTIME`; if needed, legacy `Orchestrator` can still be toggled via `AGENT_RUNTIME=off` (though `G2-06` follow-ups and analytical skills require `AGENT_RUNTIME=on`).

