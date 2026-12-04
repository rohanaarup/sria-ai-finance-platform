/**
 * Gold-layer data-quality rules (G2-12). Pure functions, no I/O.
 *
 * Four rules, surfaced as QualityFlags in provenance (the existing mechanism; three additive codes):
 *   1. DUPLICATE_POSTING_KEY — the same posting key twice. Detected across ALL pages by the data
 *      product (existing rule). `findDuplicateKeys` is the same rule for scripts and tests.
 *   2. MISSING_CURRENCY      — a posting without a currency. It is reported under the placeholder
 *      currency XNA so it can never be added into a real currency's totals; the currency is never inferred.
 *   3. INVALID_PERIOD        — a fiscal period that is not 01–16. The posting cannot belong to any
 *      period, so it is excluded and flagged (or the read is refused, per policy). Never dropped silently.
 *   4. UNBALANCED_DOCUMENT   — a journal document whose debits and credits do not net to zero. Needs
 *      complete documents in the gold view, so it is a per-connection capability (documentBalanceCheck).
 *
 * Messages never contain amounts, document keys or account numbers: only the company code and a count
 * where the count is stable across pages.
 */
import type { GoldJournalLineRow, QualityFlag } from '@sria/contracts';

/**
 * Placeholder currency for postings that have none. NOT 'XXX': the existing tools treat 'XXX' as the
 * "empty group" wildcard (shown as USD, comparable with any currency), which would let currency-less
 * amounts be displayed or compared as a real currency. 'XNA' ("not available") is its own currency
 * everywhere: it is never added to, converted into or compared with a real one.
 */
export const MISSING_CURRENCY_PLACEHOLDER = 'XNA';
const PERIOD_OK = /^(0[1-9]|1[0-6])$/;

export type RowFindingCode = 'MISSING_CURRENCY' | 'INVALID_PERIOD';
export interface RowFinding { code: RowFindingCode; companyCode: string }
export interface RowClassification {
  currency: string;
  /** Period normalised to two digits when it was valid; undefined when the period is invalid. */
  period?: string;
  findings: RowFinding[];
}

/**
 * The gold contract says fiscal_period is exactly two characters, 01–16. Anything else ("1", "001", " 01",
 * "0A", "17") is invalid. There is deliberately NO lenient normalisation: the platform filters on the
 * two-character text, so a lenient mapper could return a row the query never asked for.
 */
export function normalisePeriod(raw: string): string | undefined {
  return PERIOD_OK.test(raw) ? raw : undefined;
}

export function classifyRow(row: Pick<GoldJournalLineRow, 'company_code' | 'fiscal_period' | 'currency'>): RowClassification {
  const findings: RowFinding[] = [];
  const cur = typeof row.currency === 'string' ? row.currency.trim().toUpperCase() : '';
  const currency = /^[A-Z]{3}$/.test(cur) ? cur : MISSING_CURRENCY_PLACEHOLDER;
  if (currency === MISSING_CURRENCY_PLACEHOLDER) findings.push({ code: 'MISSING_CURRENCY', companyCode: row.company_code });
  const period = normalisePeriod(row.fiscal_period);
  if (period === undefined) findings.push({ code: 'INVALID_PERIOD', companyCode: row.company_code });
  return { currency, ...(period ? { period } : {}), findings };
}

export interface UnbalancedFinding { companyCode: string; documentCount: number; /** the balance query is capped; true when more documents exist than were counted */ atLeast?: boolean }

/** Turn findings into stable, de-duplicated flags (one per code and company; no counts for row findings). */
export function flagsFromFindings(rowFindings: readonly RowFinding[], unbalanced: readonly UnbalancedFinding[] = []): QualityFlag[] {
  const out: QualityFlag[] = [];
  const seen = new Set<string>();
  const add = (f: QualityFlag) => { const k = `${f.code}|${f.companyCode ?? ''}`; if (!seen.has(k)) { seen.add(k); out.push(f); } };
  for (const f of rowFindings) {
    if (f.code === 'MISSING_CURRENCY') add({ code: 'MISSING_CURRENCY', severity: 'warning', companyCode: f.companyCode, message: `Company ${f.companyCode} has postings without a currency; they are reported under ${MISSING_CURRENCY_PLACEHOLDER} and are not added to any real currency. The currency is never inferred.` });
    else add({ code: 'INVALID_PERIOD', severity: 'warning', companyCode: f.companyCode, message: `Company ${f.companyCode} has postings whose fiscal period is outside 01–16; they are excluded from the results.` });
  }
  for (const u of unbalanced) {
    add({ code: 'UNBALANCED_DOCUMENT', severity: 'warning', companyCode: u.companyCode, message: `Company ${u.companyCode} has ${u.atLeast ? 'at least ' : ''}${u.documentCount} journal document(s) whose debits and credits do not balance in the gold layer; their lines are included as loaded.` });
  }
  return out;
}

/** The same duplicate-key rule the data product applies, for scripts and tests. Returns the keys that occur more than once. */
export function findDuplicateKeys(rows: readonly Pick<GoldJournalLineRow, 'tenant_id' | 'company_code' | 'record_id'>[]): string[] {
  const n = new Map<string, number>();
  for (const r of rows) { const k = `${r.tenant_id}|${r.company_code}|${r.record_id}`; n.set(k, (n.get(k) ?? 0) + 1); }
  return [...n].filter(([, c]) => c > 1).map(([k]) => k.split('|').slice(1).join('|'));
}
