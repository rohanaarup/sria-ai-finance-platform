# AGENT SRIA Workspace — Usability Study Protocol (Phase G2-09.7)

> **Status:** Protocol finalized in G2-09. Execution with **>= 5 real finance users** is a scheduled human pilot step tracked in `G2-09-REPORT.md` before Phase 2 production sign-off.

---

## 1. Objectives & Release Gates

Evaluate whether corporate finance analysts and finance managers can discover metrics, interpret variance, execute human-in-the-loop approvals, inspect evidence, and recover safely from errors in the consolidated AGENT SRIA three-pane workspace.

| Gate Metric | Target Threshold | Measurement Method |
| :--- | :--- | :--- |
| Unassisted task completion rate | **>= 90%** across core tasks (T1–T6) | Moderator binary pass/fail log (no facilitator hints required) |
| Task time-to-verify | **<= 90 s** from prompt submission to reading evidence | Screen recording timestamps |
| System Usability Scale (SUS) | **>= 70** mean score across participants | Standard 10-item 5-point Likert SUS survey |
| Comprehension of Honest States | **>= 90%** accurately distinguish verified vs synthetic/caveat runs | Post-task structured interview questions |
| Critical / Blocker UX Issues | **0** unresolved blockers before pilot release | Severity 1 (blocks task) & Severity 2 triage |

---

## 2. Participant Profile & Session Logistics

- **Sample Size:** **5 to 7 finance practitioners** (mix of 3–4 FP&A / Controlling Analysts + 2–3 Finance Managers / Approvers).
- **Environment:** Synthetic sandbox tier (`Env: SANDBOX`, offline deterministic fixture dataset) running CAP backend (`:4004`) + Web app (`:5173`).
- **Session Duration:** 45 minutes per participant (5 min briefing, 30 min think-aloud tasks, 10 min SUS + debrief).
- **Confidentiality Rule:** Do **not** ask participants to enter real production customer names, live bank accounts, or real GL account IDs during usability testing.

---

## 3. Eight Core Evaluation Tasks

| ID | Task Prompt / Scenario | Expected Outcome & Observation Focus |
| :--- | :--- | :--- |
| **T1** | *Create Single-Entity View*: "Show Revenue and Operating Profit trends for Company 1000 for FY2024–FY2025." | Participant sees Interpretation card, verified KPI narrative, and opens Evidence Drawer to confirm source fixture. |
| **T2** | *Cross-Company Comparison*: "Compare Operating Profit Margin for Company 1000 vs Company 2000." | Participant locates `ComparisonView`, identifies delta percentages, and interprets caveat if one period differs. |
| **T3** | *Ambiguity & Clarification*: Submit "Show Revenue" without company code or fiscal year. | Participant responds cleanly to `AWAITING_USER` clarification prompt rather than abandoning run. |
| **T4** | *Variance Analysis*: Run quarter-over-quarter Operating Profit variance for Company 1000. | Participant inspects `VarianceView` top drivers and verifies totals match narrative text. |
| **T5** | *Plan Preview Approval / Rejection*: Submit a 3-company comparison (1000, 2000, 3000) requiring Plan Preview approval. | Participant reads affected entities, cost/time budget, and executes both **Cancel** (no side effect) and **Approve**. |
| **T6** | *Pause / Retry / History Reopen*: Rename a finished run, start a fresh task, search for the renamed task, and reopen it. | Participant notices the **Reopened Snapshot** stale-data warning and knows how to refresh if needed. |
| **T7** | *Visibility & Governance Inspection* (Manager role): Toggle **User** vs **Details** in Activity Panel and view `Context Used`. | Participant understands policy decisions without confusion; confirms no raw chain-of-thought or sensitive clutter. |
| **T8** | *Feedback & Memory Hygiene*: Leave thumbs-up/down feedback in `FeedbackBar` and inspect **What SRIA remembers**. | Participant confirms UX feedback succeeds; sees clear warning if typing monetary figures; can edit/forget preferences. |

---

## 4. Standardized SUS Questionnaire (Post-Session)

Rate each statement `1` (Strongly Disagree) to `5` (Strongly Agree):
1. I think that I would like to use AGENT SRIA frequently for financial exploration.
2. I found the three-pane workspace unnecessarily complex. *(reverse scored)*
3. I thought the workspace was easy to use.
4. I would need technical support to use the Plan Preview and Evidence Drawer controls. *(reverse scored)*
5. The Task Rail, Conversation Canvas, and Activity Panel worked well together.
6. The status labels (Verified, Caveats, Paused for Approval, Stale Snapshot) felt inconsistent. *(reverse scored)*
7. Most finance analysts would learn this workspace quickly.
8. Navigating run history and approvals felt cumbersome. *(reverse scored)*
9. I felt confident trusting the verified numbers shown on screen.
10. I needed to learn many AI-specific concepts before getting useful results. *(reverse scored)*

`SUS Score = 2.5 * (sum(odd - 1) + sum(5 - even))`

---

## 5. Issue Triage Template (To Complete During Pilot)

| Issue ID | Severity (S1–S4) | Affected Screen / Control | Participant Count | Proposed Fix | Owner | Target Phase |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `UX-01` | *TBD during pilot* | | | | | |

