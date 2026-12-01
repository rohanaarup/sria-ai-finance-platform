# Phase Report: G2-09 — AGENT SRIA Workspace

**Phase:** G2-09 (`Pri P0 · Size XL · Un-gated`)  
**Status:** Implemented and Verified (`AGENT SRIA` default view; `?workspace=legacy` / `localStorage sria_workspace_mode='legacy'` rollback)  
**UX & Study Docs:** [WORKSPACE-UX-GUIDE.md](../../ux/WORKSPACE-UX-GUIDE.md) · [USABILITY-STUDY-PROTOCOL.md](../../ux/USABILITY-STUDY-PROTOCOL.md)

---

## 1. Objective & Scope Delivered

Consolidated all Phase 2 backend and frontend slices into a cohesive, accessible, responsive three-pane **AGENT SRIA Workspace** powered exclusively by server-side CAP run state and SSE/REST event streams:

### Key Deliverables
- **Contracts & DB Schema:**
  - [workspace-feedback.ts](../../../packages/contracts/src/workspace-feedback.ts), [agent-run.ts](../../../packages/contracts/src/agent-run.ts), [index.ts](../../../packages/contracts/src/index.ts): `VisibilityLevelEnum` (`user | details | admin`), `FeedbackRatingEnum`, `FeedbackCategoryEnum`, `SubmitFeedbackInputSchema`, `FeedbackEventViewSchema`, `RunSearchQuerySchema`, `RenameTaskInputSchema`, `ViewerContextSchema`, plus `taskTitle` and `visibilityLevel` on `AgentRunViewSchema`.
  - [agent.cds](../../../apps/cap/db/agent.cds): `taskTitle: String(160)` on `AgentRuns` and new `FeedbackEvents` entity (run FK, tenant, user, rating, category, non-sensitive comment).
- **CAP Server Enforcement, Search, Naming & Feedback:**
  - [visibility.ts](../../../apps/cap/srv/agent/visibility.ts): `resolveMaxVisibility`, `clampVisibility`, `scanForChainOfThought`, `projectEventForVisibility`, `projectRunViewForVisibility` enforcing role-bounded visibility ceilings (`FinanceAnalyst` -> `user`, `FinanceManager` / `RunApprover` -> `details`, `TenantAdmin` -> `admin`) and excluding admin telemetry below `admin`.
  - [sse.ts](../../../apps/cap/srv/agent/events/sse.ts): Clamps `?visibility=` against caller's role ceiling and projects replayed and live SSE frames via `projectEventForVisibility`.
  - [run-engine.ts](../../../apps/cap/srv/agent/runtime/run-engine.ts), [approval-service.ts](../../../apps/cap/srv/agent/approvals/approval-service.ts), [agent-service.cds](../../../apps/cap/srv/agent/agent-service.cds), [agent-service.ts](../../../apps/cap/srv/agent/agent-service.ts): `GetViewerContext`, `SearchRuns`, `GetRunEvents`, `RenameTask`, `SubmitFeedback`, `ListFeedback` (with `findSensitiveViolationsInText` rejecting monetary/ledger payloads and `(tenantId, userId)` scoping), plus `toView` strict schema projection on `approveStep`/`rejectStep`.
- **Frontend Three-Pane AGENT SRIA Bot Shell, Guided Home & Distinct Studio (`apps/web/src/`):**
  - [HomeOverviewPage.tsx](../../../apps/web/src/pages/HomeOverviewPage.tsx): Guided entry launchpad (`sria-home-overview`) introducing each module clearly so users never land bewildered inside a complex form.
  - [SriaBotAvatar.tsx](../../../apps/web/src/components/brand/SriaBotAvatar.tsx): Animated SVG/CSS AGENT SRIA Bot reacting in real time (`idle | thinking | acting | awaiting | verified | error`) with `prefers-reduced-motion` support across Home Overview, AGENT SRIA Bot Chat, and Template Studio.
  - [AgentWorkspacePage.tsx](../../../apps/web/src/pages/AgentWorkspacePage.tsx), [ConversationCanvas.tsx](../../../apps/web/src/components/agent/ConversationCanvas.tsx), [agent-workspace.css](../../../apps/web/src/styles/agent-workspace.css): Conversational bot thread (user bubble + bot turn + docked chat input + collapsible left `TaskRail` and right `ActivityPanel` inspector).
  - [WorkspacePage.tsx](../../../apps/web/src/pages/WorkspacePage.tsx): Distinct **Template Studio** featuring Animated SRIA Bot attribution (`Compiled by AGENT SRIA Bot`) and a Guided Company / Fiscal Year / Period / Metric Matrix Picker instead of a duplicate chat prompt form.
  - [TaskRail.tsx](../../../apps/web/src/components/agent/TaskRail.tsx), [ActivityPanel.tsx](../../../apps/web/src/components/agent/ActivityPanel.tsx), [EvidenceDrawer.tsx](../../../apps/web/src/components/agent/EvidenceDrawer.tsx), [FeedbackBar.tsx](../../../apps/web/src/components/agent/FeedbackBar.tsx), [workspace-format.ts](../../../apps/web/src/components/agent/workspace-format.ts), [en.ts](../../../apps/web/src/i18n/en.ts).
  - Accessibility & Contrast Fixes Verified via `@axe-core/playwright` WCAG 2.2 AA: updated `--accent` (`#B04603`), `--text-tertiary` (`#675B4B`), `--positive` (`#126E33`), `--warning` (`#92400E`), `.sidebar__section-label`, semantic `<button>` tooltip controls in [KpiWidgets.tsx](../../../apps/web/src/components/dashboard/KpiWidgets.tsx), accessible `ProvenanceBadge` naming in [ProvenanceBadge.tsx](../../../apps/web/src/components/dashboard/ProvenanceBadge.tsx), `<div role="log"><ol>` wrapper in `ActivityPanel`, `>= 26×26px` rename targets in `TaskRail`, and responsive `.topbar` wrapping in [components.css](../../../apps/web/src/styles/components.css).

---

## 2. Verification Against Acceptance Criteria (`G2-09.1` – `G2-09.9`)

| Criterion | Verification & Measured Result | Evidence |
|---|---|---|
| **G2-09.1** Every §15 capability has a working UI surface | **PASS** — Exercised task launch, comparison widgets, Plan Preview approval/cancel, live event stream, Evidence Drawer, feedback, task naming, search, and reopen in live Chromium. | [agent-workspace.spec.ts](../../../tests/e2e-browser/agent-workspace.spec.ts) |
| **G2-09.2** UI state derived only from server run/event state; zero client fallback math | **PASS** — Production `apps/web/dist/assets/*.js` bundle scan verified `processFollowUp`, `classifyIntentLocally`, and `USE_LOCAL_MOCK_FALLBACK` are completely absent. | [event-inspection.test.ts](../../../tests/agent/workspace/event-inspection.test.ts) |
| **G2-09.3** Submit, approve/cancel, pause/resume/retry, evidence, reopen journeys work | **PASS** — Verified Playwright Journeys 1, 2, and 3 end-to-end against CAP SQLite + SSE backend (`4004` / `5173`). | [agent-workspace.spec.ts](../../../tests/e2e-browser/agent-workspace.spec.ts) |
| **G2-09.4** Server-enforced visibility levels (`user`, `details`, `admin`) | **PASS** — HTTP & SSE tests proved CAP clamps `?visibility=admin` down to caller role ceiling (`analyst -> user`, `manager -> details`, `admin -> admin`) and omits redacted/admin fields below ceiling. | [workspace-visibility-feedback.test.ts](../../../apps/cap/test/workspace-visibility-feedback.test.ts) |
| **G2-09.5** Zero chain-of-thought stored or displayed | **PASS** — `scanForChainOfThought` verified 0 occurrences across persisted `AgentRuns`, `AgentSteps`, `AgentEvents`, and `user`/`details`/`admin` projections. | [event-inspection.test.ts](../../../tests/agent/workspace/event-inspection.test.ts) |
| **G2-09.6** WCAG 2.2 AA (`@axe-core/playwright`), keyboard navigation, focus & ARIA live | **PASS** — Full `AxeBuilder` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) returned **0 violations** on landing workspace, completed dashboard view, and open `EvidenceDrawer` dialog; keyboard `Enter` + `Escape` flow passed. | [agent-workspace.spec.ts](../../../tests/e2e-browser/agent-workspace.spec.ts) |
| **G2-09.7** Usability study protocol & pilot evaluation (`>= 5` finance users) | **PROTOCOL READY (HUMAN STEP PENDING)** — 8 representative finance tasks, SUS sheet, and pilot exit thresholds documented; recruiting `>= 5` finance users is a human pilot action. | [USABILITY-STUDY-PROTOCOL.md](../../ux/USABILITY-STUDY-PROTOCOL.md) |
| **G2-09.8** Responsive layouts at `360`, `768`, and `1280` px | **PASS** — Verified `scrollWidth <= innerWidth` at `1280×800`, `768×1024`, and `360×800` viewports plus mobile drawer open controls. | [agent-workspace.spec.ts](../../../tests/e2e-browser/agent-workspace.spec.ts) |
| **G2-09.9** `FeedbackEvents` captured cleanly without financial values | **PASS** — Verified persisted `FeedbackEvents` linked to `runId`, ownership enforcement (`analyst_b` blocked), and deterministic `400` rejection of monetary figures/GL terms via both HTTP tests and live UI submission. | [workspace-visibility-feedback.test.ts](../../../apps/cap/test/workspace-visibility-feedback.test.ts) |

### Full Monorepo Build, Unit, HTTP & Browser Totals (Post-Final-Edit Clean Run)
- `npm run build` (`@sria/contracts`, `@sria/cap`, `@sria/web`): **Exit 0**
- `npm run typecheck` (`tsc --noEmit` across all workspaces): **Exit 0**
- `@sria/contracts`: **8 / 8 passed** (`0` failed, `0` skipped)
- `@sria/cap`: **359 / 359 passed** (`0` failed, `0` skipped)
- `@sria/web`: **64 / 64 passed** (`0` failed, `0` skipped)
- Root suite (`tests/**/*.test.ts`): **201 / 201 passed** (`0` failed, `0` skipped)
- **Node/HTTP Suite Total:** **632 / 632 passed** (`0` failed, `0` skipped)
- **Playwright E2E + Axe WCAG 2.2 AA (`npx playwright test`):** **5 / 5 passed** (`0` failed, `0` skipped — covering Home Overview, Template Studio attribution & guided picker, AGENT SRIA Bot Workspace, Plan Preview approvals, full `axe-core` WCAG 2.2 AA scans, and `360/768/1280px` responsive layouts)

---

## 3. Open Human Steps, Limitations & Rollback

1. **Usability Study Execution (`G2-09.7`, Human Step):** Recruit `>= 5` finance analysts/managers and run the 8-task pilot session in [USABILITY-STUDY-PROTOCOL.md](../../ux/USABILITY-STUDY-PROTOCOL.md) (targeting `>= 90%` unassisted completion and `SUS >= 70`) before pilot customer launch.
2. **Design & Pilot Sign-Off (Human Step — Decision D-16):** UX lead review of the three-pane Visual Aesthetic (`Warm Cream & Sunflower`), default visibility thresholds, and honest-state copy.
3. **Evaluation Scope:** All browser & backend tests ran locally against deterministic synthetic SAP fixtures (`apps/cap/sqlite.db` + mock auth in `apps/cap/.cdsrc.json`); live SAP S/4HANA OData endpoints and production BTP XSUAA JWTs were not exercised in G2-09.
4. **Instant Rollback:** Append `?workspace=legacy` to the URL or set `localStorage.setItem('sria_workspace_mode', 'legacy')` (or select **Quick Studio** in the sidebar) to restore the legacy single-pane studio immediately without backend changes.

