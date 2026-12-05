# Platform and BI tools (G2-14)

**Status:** built and tested against synthetic data and stand-ins. No Power BI tenant, Fabric tenant or embedding capacity exists yet, so nothing here has run against a real BI platform. See `docs/implementation/GAP-REGISTER.md`.

> Plain-language summary: the agent can now (1) say which data sources the signed-in user's workspace has and which data versions each can serve, (2) compare actuals with a plan version using exact backend arithmetic, and (3) hand back a link to a BI report the user is allowed to open. It never sees a URL it could alter, a token, a connection detail or a credential.

## 1. The three new tools

All three follow the §11 manifest rules in `docs/ai/TOOL-CATALOG.md` (strict input, strict output, digest allowlist, audit fields, role check). All are read-only and `pure`.

| Tool | Input | What it returns to the model (digest) | Notes |
|---|---|---|---|
| `list_data_sources` | none (`{}` strict) | alias, platform type, label, synthetic flag, verified flag, data versions served, default flag | Own tenant only. No endpoint, host, credential alias or error text is ever returned |
| `get_variance_vs_plan` | company code, fiscal year, optional fiscal period (whole year when absent), 1–10 metric ids, `compareTo` (`budget`, `forecast`, `scenario`), optional `source` | per group and currency: actual, plan, variance, variance %; provenance for both reads | Two governed reads joined by the backend (`getVariance`). Percent metrics report points. No currency conversion. A source that cannot serve the plan version **refuses**; it never answers with actuals |
| `open_bi_report` | `reportId` | `available: true` plus report id, title, platform, embeddable flag; or `available: false` with a reason (`NOT_CONFIGURED`, `NOT_FOUND`) | The digest omits the URL. A report of another tenant answers exactly like a missing one. No BI configured is a clear, non-error answer |

`get_finance_metrics` is now version `2.1.0`: it accepts optional `dataVersion` (default `actual`) and `source`, validates the source for the caller's tenant, and echoes the version in its result and digest. The legacy path refuses a non-actual version.

## 2. What the model can and cannot see

| Item | Model sees it? | Where it lives instead |
|---|---|---|
| Report URL | **No** (digest allowlist drops it) | Web page receives it from `/api/v1/bi/reports`, validated as an https link without credentials |
| Embed token | **No**. No tool mints or returns one | `embedToken` action in the BI service; the UI never requests one yet |
| Endpoint, host, credential alias | **No** | `DataSourceReferences` rows, server side only |
| Plan values | Yes, but only as backend-computed numbers with provenance naming the plan view and version | `getVariance` |
| Another tenant's anything | **No**; the tenant comes from the verified request, never from tool input | Registry and data product |

## 3. BI report registry

Table `BiReportReferences` (`apps/cap/db/platform.cds`): tenant, report id, title, platform (`powerbi` or `sac`), url, embeddable flag, allowed roles, status. Rows are validated by `BiReportRefSchema` (strict): https only, no user info, no query or fragment carrying a token, signature or key (`FORBIDDEN_LINK_PARAMS`), no spaces. An invalid row is dropped, not repaired. Rows are created by database row (no write API, same as GAP-08).

## 4. Embed-token service (off by default)

- Flag: `BI_EMBED=on|off` (default **off**). With it off, the `embedToken` action returns 403 and the UI shows a link.
- Provider: `BI_EMBED_PROVIDER=stub` is the only provider. It produces a clearly marked fake token (`stub-<hex>`, `stub: true`). **Pilot and production refuse to start with `BI_EMBED=on` and the stub.**
- Controls: report must exist for the caller's tenant and be embeddable, caller role must be allowed, rate limit 10 per minute per tenant and user, TTL clamped to 30–600 seconds (default 300), audit row holds the report alias and expiry only (never the token).
- The real provider (Power BI embedding, capacity, trusted origins, decision D-24) is **not built**.

## 5. HTTP surface (`/api/v1/bi`)

| Operation | Purpose | Failure shape |
|---|---|---|
| `dataSources()` | The caller's sources, with versions | 401/403 by role |
| `reports()` | Reports the caller's role may open | empty list when none registered |
| `embedStatus()` | `{ enabled, stubProvider }` for the UI | never carries a token |
| `embedToken(reportId)` | Mint a short-lived token (stub only) | 403 off, 404 not embeddable or other tenant, 429 rate limited |

## 6. Web experience

- **Provenance badge** now shows the platform honestly (a lakehouse is never labelled SAP; a fixture slot is labelled not live) and the data version for plan data. The earlier hard-coded "Live SAP" header label was removed.
- **Data sources and BI panel** (read-only) lists sources, versions and report links under the dashboard toolbar. With no BI registered it says so and the dashboards work unchanged.
- **Report link** opens in a new tab with `rel="noopener noreferrer"`; a link that fails the safety check is blocked and the page says so.
- **Embedded report component** shows the link plus a note: "not enabled", "development stand-in and cannot show the report", or (future) embed. It never requests a token, so no token can reach the page until a real embedded view exists.
- **SourceSelector** is built and type-checked but **not wired** into question submission: the agent's goal has no data-version slot yet, so a control would imply influence it does not have (GAP-21).

Pure presentation rules (`apps/web/src/components/bi/bi-presentation.ts`) are tested with the plain Node runner. React components are not render-tested and no browser or accessibility run was made (GAP-25).

## 7. Policy

`list_data_sources` and `open_bi_report` are in `POL-ALLOW-READ`; `get_variance_vs_plan` is in `POL-ALLOW-ANALYTIC`. No new tool needs approval and none writes anywhere. A tool not in the policy table is denied, so a tool added without a rule fails closed.

## 8. Not built (recorded as gaps)

Goal `dataVersion` slot and the natural-language "compare to budget" route, the D11 evaluation set and live-model gate, the real embedded provider, SAC links, browser and accessibility tests. See GAP-21 to GAP-26.
