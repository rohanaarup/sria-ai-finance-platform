# packages/contracts

**System:** Shared contracts (AI, SAP and UI meet here)

**What it is:** Zod schemas and types shared by backend and web: runs, plans, events, tool manifests, policy reason codes, dashboard spec.

**Read first:** `src/agent-run.ts`, then `src/plan.ts`, then `src/tool-manifest.ts`.

**Careful here:** Backend reads the built `dist/`; run `npm run build` here after changing `src/`.

See `docs/learning/CODE-MAP.md` for the whole map.
