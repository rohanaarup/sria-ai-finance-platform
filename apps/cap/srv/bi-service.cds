namespace sria.finance;

/**
 * BiService — what the workspace needs to show sources and BI content (G2-14, ADR-025).
 *
 * Everything is read from the CALLER'S tenant (taken from the verified token; headers are never
 * trusted). Link-out always works. `embedToken` is behind the BI_EMBED capability (off by default),
 * returns a short-lived stand-in token to the authenticated caller only, and is never a model tool.
 * No endpoint, credential alias or secret is returned by any function here.
 */
@path: '/api/v1/bi'
@requires: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin']
service BiService {
  /** JSON array of DataSourceInfo (packages/contracts/src/bi.ts) */
  function dataSources() returns LargeString;

  /** JSON array of BiLink the caller may open */
  function reports() returns LargeString;

  /** Whether embedded reports are enabled on this server (link-out does not depend on it) */
  function embedStatus() returns { enabled : Boolean; stubProvider : Boolean; };

  /** Short-lived, report-scoped token for the caller. 403 when embedding is off, 404 when the caller may not embed that report, 429 when rate limited. */
  action embedToken(reportId : String) returns { token : String; expiresAt : String; reportId : String; stub : Boolean; };
}
