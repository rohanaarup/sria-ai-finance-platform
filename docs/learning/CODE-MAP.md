# Code map

One row per source folder: which system it belongs to, how early to read it, and what it is. Each folder also has its own `README.md`. A test (`tests/docs/folder-readmes.test.ts`) fails if a folder here does not exist or a required folder is missing from this table.

**Systems:** AI (the agent and the model gateway), SAP and data (CAP backend, data providers, semantic layer, database model), Security (policy, approvals, auth, redaction), UI (React app), Tests and tooling.

**Levels:** *Start here* = read first. *Core* = the main working code. *Support* = read when you need it.

## Suggested reading order
1. `packages/contracts` : the shapes everything agrees on (run, plan, event, tool manifest).
2. `apps/cap/srv/agent` : how a run is planned and executed (see `docs/learning/HOW-THE-AGENT-RUNS.md`).
3. `apps/cap/srv/ai` : how a typed sentence becomes a goal, and how the model is called safely.
4. `apps/cap/srv/dataproduct` and `apps/cap/srv/semantic` : where figures and their meaning come from.
5. `apps/web/src` : how the screen shows a run.
6. `tests` : how behaviour is protected.

## srv/ai versus srv/agent
`srv/ai` is the older request flow plus the parts shared by the newer agent (goal understanding, the LLM gateway, prompts). `srv/agent` is the newer run engine (plan, act, observe, replan, approvals, budgets, memory) and calls into `srv/ai`; `srv/ai` never calls `srv/agent`. Decision D-34 is not yet decided by the project owner; the roadmap's recommended default (*document first, then safe moves under tests*) is being followed, so no folder has been moved.

## BTP and CAP in this repository
- **CAP** (SAP Cloud Application Programming Model): the `*.cds` files define data and services, the matching `.ts` files implement them (`apps/cap/srv`, `apps/cap/db`).
- **XSUAA** (BTP login and roles): configured in `apps/cap/xs-security.json`; roles such as `FinanceAnalyst` and `TenantAdmin` come from it. Locally, `.cdsrc.json` uses mock users instead.
- **MTA** (multi-target application): `apps/cap/mta.yaml` describes how the app would be built and deployed to BTP. Not deployed yet.
- **Approuter**: the front door that would sit in front of the web app and backend on BTP. Not present locally; `scripts/dev-all.mjs` starts the backend and web directly.

| Folder | System | Level | What it is |
|---|---|---|---|
| `apps/cap/db` | SAP and data (database model) | Support | The CAP data model (`*. |
| `apps/cap/srv` | SAP and data + AI (the backend) | Start here | The SAP CAP backend: HTTP services (the `*-service. |
| `apps/cap/srv/agent` | AI (agent runtime) | Start here | The NEWER agent: plan, act, observe, replan, approval, budgets, memory. |
| `apps/cap/srv/ai` | AI (request understanding and the model gateway) | Core | The OLDER request flow plus the parts the agent reuses: goal understanding, the LLM gateway (mock/replay/live), prompts, the first tool registry. |
| `apps/cap/srv/bi` | SAP and data (BI links) | Core | Links and short-lived embed tokens for BI reports (G2-14). |
| `apps/cap/srv/dashboard` | UI contract (dashboard building) | Core | Turns a validated dashboard request into a dashboard specification. |
| `apps/cap/srv/dataproduct` | SAP and data | Core | The financial-performance data product: where figures come from (mock, S/4HANA, Datasphere, Fabric), variance, access rules and the query planner/validator. |
| `apps/cap/srv/finance` | SAP and data | Core | Normalisation of finance records into one shape. |
| `apps/cap/srv/lib` | Shared foundations (security, config, data providers) | Core | Config, authentication, secrets, telemetry, repositories, calculation engine and the data providers (mock, S/4HANA OData, Datasphere, Fabric). |
| `apps/cap/srv/semantic` | SAP and data (meaning of KPIs) | Core | The semantic layer: the single place where a KPI name (e. |
| `apps/cap/srv/types` | Build support | Core | Type declarations for CAP. |
| `apps/cap/test` | Tests (backend) | Support | Backend tests run with `npm test` in `apps/cap` (node:test). |
| `apps/web/src` | UI (React + Vite) | Start here | The web app: pages, components, hooks, the API client and design tokens. |
| `apps/web/src/components` | UI | Core | Reusable screens and widgets, grouped by topic: `agent/` (run timeline, approvals), `dashboard/`, `bi/`, `memory/`, `layout/`, `ui/` (basic parts). |
| `apps/web/src/design-system` | UI | Support | Design tokens (colours, spacing). |
| `apps/web/src/hooks` | UI | Core | State and data hooks, including `useAgentRun` (streams a run) and `useFinanceWorkspace` (the whole workspace). |
| `apps/web/src/i18n` | UI | Support | Display strings. |
| `apps/web/src/pages` | UI | Core | Full pages: overview, agent workspace, dashboards, admin (quality, capabilities). |
| `apps/web/src/services` | UI | Support | `api-client. |
| `apps/web/src/trace` | UI (learning aid) | Support | The trace viewer's data and helpers: five recorded runs (`traces/*.json`, mock data, no model, no figures) and `trace-helpers.ts`, which explains each event type with the file and system behind it. |
| `apps/web/src/styles` | UI | Support | Plain CSS for the agent workspace and shared components. |
| `docs` | Documentation | Start here | Architecture, AI runtime, security, operations and the Phase 2 phase reports. |
| `packages/contracts` | Shared contracts (AI, SAP and UI meet here) | Start here | Zod schemas and types shared by backend and web: runs, plans, events, tool manifests, policy reason codes, dashboard spec. |
| `scripts` | Developer tooling | Support | Start-up and housekeeping scripts (`dev-all. |
| `tests` | Tests (cross-cutting) | Support | Tests that span the system: agent behaviour (`agent/`), evaluation datasets and gates (`eval/`), security (`security/`), reliability, parity, end-to-end. |
