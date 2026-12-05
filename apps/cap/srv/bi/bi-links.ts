/**
 * BI link service (G2-14, ADR-025). Link-out is ALWAYS available and needs no licence or capacity.
 *
 * A link is returned only for a report that is registered for the CALLER'S tenant, ACTIVE, and
 * allowed for one of the caller's roles. Everything else answers NOT_FOUND with the same message
 * (a report of another tenant is indistinguishable from one that does not exist: no existence leak).
 * With no BI configured at all the answer is a clear, non-error NOT_CONFIGURED.
 *
 * The registry holds no token or credential, and every row is validated (BiReportRefSchema) when it
 * is loaded: an invalid row is skipped, never served.
 */
import { BiReportRefSchema } from '@sria/contracts';
import type { BiLink, BiLinkResult, BiReportRef } from '@sria/contracts';

export interface BiReportRow {
  tenantId: string; reportId: string; title: string; platform: string; url: string;
  embeddable?: boolean | null; allowedRoles?: string | string[] | null; status?: string | null;
}

let reports: BiReportRef[] = [];
let loadedFromDb = false;
let loading: Promise<void> | null = null;

function parseRoles(v: BiReportRow['allowedRoles']): string[] {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string' || !v.trim()) return [];
  try { const j = JSON.parse(v); return Array.isArray(j) ? j.filter((x) => typeof x === 'string') : []; } catch { return []; }
}

/** Columns CAP adds to every managed entity; they are ignored. Any OTHER unknown field rejects the row (it could be a credential). */
const MANAGED_COLUMNS = new Set(['ID', 'createdAt', 'createdBy', 'modifiedAt', 'modifiedBy']);
const KNOWN_COLUMNS = new Set(['tenantId', 'reportId', 'title', 'platform', 'url', 'embeddable', 'allowedRoles', 'status']);

/** Validate and install rows. Invalid rows are dropped and counted, never served. */
export function setBiReports(rows: BiReportRow[]): { loaded: number; rejected: number } {
  const ok: BiReportRef[] = [];
  let rejected = 0;
  for (const r of rows) {
    // managed columns are ignored; an unknown field rejects the row rather than being silently dropped
    if (Object.keys(r).some((k) => !KNOWN_COLUMNS.has(k) && !MANAGED_COLUMNS.has(k))) { rejected++; continue; }
    const p = BiReportRefSchema.safeParse({
      tenantId: r.tenantId, reportId: r.reportId, title: r.title, platform: r.platform, url: r.url,
      embeddable: r.embeddable === true || (r.embeddable as unknown) === 1, allowedRoles: parseRoles(r.allowedRoles), status: r.status ?? 'ACTIVE'
    });
    if (p.success) ok.push(p.data); else rejected++;
  }
  reports = ok;
  return { loaded: ok.length, rejected };
}

export async function refreshBiReportsFromDb(db: any): Promise<void> {
  const rows = await db.run(SELECT.from('sria.finance.BiReportReferences'));
  setBiReports(rows);
  loadedFromDb = true;
}

export async function ensureBiReportsLoaded(): Promise<void> {
  if (loadedFromDb) return;
  const cds = (await import('@sap/cds')).default as any;
  if (!cds.db) return;
  loading ??= refreshBiReportsFromDb(cds.db).catch(() => { /* no registry table yet: link-out reports "not configured" */ }).finally(() => { loading = null; });
  await loading;
}

export function resetBiReports(): void { reports = []; loadedFromDb = false; }

const visible = (r: BiReportRef, tenant: string, roles: readonly string[]) =>
  r.tenantId === tenant && r.status === 'ACTIVE' && (r.allowedRoles.length === 0 || r.allowedRoles.some((x) => roles.includes(x)));

const toLink = (r: BiReportRef): BiLink => ({ reportId: r.reportId, title: r.title, platform: r.platform, url: r.url, embeddable: r.embeddable });

/** Reports the caller may open. */
export function listBiLinks(tenant: string, roles: readonly string[]): BiLink[] {
  return reports.filter((r) => visible(r, tenant, roles)).map(toLink).sort((a, b) => a.reportId.localeCompare(b.reportId));
}

export function getBiLink(input: { tenant: string; roles: readonly string[]; reportId: string }): BiLinkResult {
  const forTenant = reports.filter((r) => r.tenantId === input.tenant && r.status === 'ACTIVE');
  if (reports.length === 0 || forTenant.length === 0) {
    return { available: false, reason: 'NOT_CONFIGURED', message: 'No BI report is registered for this workspace. Dashboards in AGENT SRIA still work; ask an administrator to register a report.' };
  }
  const hit = reports.find((r) => r.reportId === input.reportId && visible(r, input.tenant, input.roles));
  if (!hit) return { available: false, reason: 'NOT_FOUND', message: 'That report is not available to you.' };
  return { available: true, link: toLink(hit) };
}

/** The registered, embeddable report the caller may embed (used by the embed-token service). */
export function findEmbeddable(input: { tenant: string; roles: readonly string[]; reportId: string }): BiReportRef | null {
  const r = reports.find((x) => x.reportId === input.reportId && visible(x, input.tenant, input.roles));
  return r && r.embeddable ? r : null;
}
