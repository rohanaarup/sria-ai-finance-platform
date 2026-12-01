# AGENT SRIA Workspace UX Guide (Phase G2-09)

## 1. Three-Pane Architecture

AGENT SRIA consolidates governed SAP finance execution into a responsive three-pane workspace (`apps/web/src/pages/AgentWorkspacePage.tsx`):

1. **Task & History Rail (`TaskRail.tsx`, left pane)**
   - **New Task** reset button, instant task search (`SearchRuns` backed by CAP), and grouped buckets: **Waiting for You** (`AWAITING_APPROVAL`, `AWAITING_USER`, `PAUSED`), **Running**, and **Recent History**.
   - **Task Naming (`RenameTask`)**: Finance analysts can assign descriptive executive labels (e.g., `Q4 Exec Margin Review`) without changing the immutable prompt digest.
   - **Quick Links**: Direct navigation to **Approvals** inbox and **What SRIA remembers** memory panel.

2. **Conversation & Results Canvas (`ConversationCanvas.tsx`, center pane)**
   - **Synthetic Data & Environment Disclosure**: Persistent `Synthetic SAP Fixtures Active` banner (`synthetic-data-banner`) when fixture datasets are active, plus topbar `Env: SANDBOX` and `Offline Deterministic / Mock Model` status badges.
   - **Reopened Run Freshness Guard**: Reopening a completed historical run displays a clear snapshot-age banner (`reopened-stale-banner`) reminding executives to re-run before financial sign-off.
   - **Interactive Governed Blocks**:
     - Interpretation card (normalized metric, company codes, fiscal scope)
     - Clarifying Question card (`AWAITING_USER`)
     - Plan Preview (`PlanPreview.tsx`) with **Approve / Edit / Cancel** (`AWAITING_APPROVAL`)
     - In-Run Approval Card (`ApprovalCard.tsx`) with bound argument hash and reason code
     - Verified Financial Narrative & KPI / Chart / Table widgets (`DashboardRenderer`, `ComparisonView`, `VarianceView`, `ReportPreviewView`)
     - **Evidence Drawer trigger** (`EvidenceDrawer.tsx`) showing provenance, lineage sources, context IDs, and numerical claims verified
     - **Non-Sensitive Feedback Bar** (`FeedbackBar.tsx`) capturing Helpful / Needs Work ratings, issue categories, and UX notes cleanly rejected if monetary or ledger strings are entered

3. **Agent Activity Panel (`ActivityPanel.tsx`, right pane)**
   - **Live Controls (`RunControls.tsx`)**: Pause at step boundary, Resume, Cancel, Retry failed step, and ARIA live announcements (`run-waiting-live-region`).
   - **Timeline & Virtualization**: Live step & tool cards for normal runs and a windowed virtualized stream (`computeVirtualWindow`) for long multi-step runs.
   - **Governance Tab (`Policy & Context`)**: `ContextUsed` disclosure (section token counts & reference IDs, never raw financial content) plus role-permitted policy decision audit entries.
   - **Server-Enforced Visibility Switcher (`User` / `Details` / `Admin`)**: UI disables/hides modes above the viewer's `maxVisibility` resolved server-side via `GetViewerContext`; CAP strips redacted payloads and Admin diagnostics before data leaves the server.
   - **Zero Chain-of-Thought**: Private model scratchpads are never persisted, logged, streamed over SSE, or rendered in any pane.

---

## 2. §15 Capability-to-Surface Mapping

| Capability | UI Surface | Backend / Contract Enforcement |
| :--- | :--- | :--- |
| Submit goal, follow-up & reference resolution | Prompt & Follow-Up Composers | `StartRun` + `G2-07` `ContextManager` |
| Clarification & missing parameter prompt | Clarification card in `ConversationCanvas` | `AWAITING_USER` + `ProvideUserInput` |
| Plan Preview (Approve / Edit / Cancel) | `PlanPreview.tsx` | `G2-08` `PolicyDecisionPoint` + `ApproveRequest` / `EditPlanParams` |
| Live step execution & HITL controls | `ActivityPanel.tsx` + `RunControls.tsx` | `SSE /api/agent/runs/:id/events` + `PauseRun`/`ResumeRun`/`CancelRun`/`RetryStep` |
| Result widgets (KPI, Compare, Variance, Report) | `AgentDashboardRenderer` + allowlisted widgets | `DashboardSpec` schema + numeric grounding verifier |
| Source lineage & provenance audit | `EvidenceDrawer.tsx` | `ProvenanceV2`, `NumericCheck`, `ContextUsedSummary` |
| Run history, rename, search & reopen | `TaskRail.tsx` | `SearchRuns`, `RenameTask`, `GetRun`, `GetRunEvents` |
| Role-bounded payload visibility | `ActivityPanel` mode switcher | `resolveMaxVisibility` + `projectRunViewForVisibility` + SSE filtering |
| Memory view / edit / delete | `MemoryPanel.tsx` | `MemoryService` (`UserPreferences`, `SensitiveFilter`) |
| Non-sensitive user feedback | `FeedbackBar.tsx` | `SubmitFeedback`, `ListFeedback`, `FeedbackEvents` |

---

## 3. Responsive Breakpoints & Accessibility (WCAG 2.2 AA)

- **Desktop (`>= 1280px`)**: Full three-pane CSS grid (`TaskRail` + `ConversationCanvas` + collapsible `ActivityPanel`).
- **Tablet (`<= 1180px`)**: `ActivityPanel` slides out via top toggle drawer (`mobile-activity-drawer-btn`) so the canvas retains full width.
- **Mobile (`360px` – `820px`)**: Both `TaskRail` (`mobile-tasks-drawer-btn`) and `ActivityPanel` operate as accessible overlay drawers with backdrop click and keyboard `Escape` dismissal, achieving zero horizontal overflow (`scrollWidth <= innerWidth`).
- **Keyboard & Assistive Technology**: Focus rings on all controls, native `<button>`/`<dialog>` semantics, `Escape` closing for `EvidenceDrawer`, and `role="status"` / `aria-live="polite"` announcements during pause and approval wait states.

---

## 4. i18n Readiness & Instant Rollback

- **English Catalog (`apps/web/src/i18n/en.ts`)**: Brand copy, navigation titles, honest status headlines, visibility labels, and feedback prompts live in structured message catalogs for straightforward localization.
- **Legacy Studio Rollback**: Users or operators can switch back to the single-screen quick studio anytime via sidebar navigation, `?workspace=legacy` URL query parameter, or `localStorage.setItem('sria_workspace_mode', 'legacy')`.

