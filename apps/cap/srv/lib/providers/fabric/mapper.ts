/**
 * Gold row → FinanceRecord (G2-12). The gold layer already follows the application contract
 * (docs/data/GOLD-LAYER-CONTRACT.md), so this mapper is deliberately thin: it validates, applies the
 * quality rules, and normalises. No SAP field names exist here — they stay upstream of the gold layer.
 *
 * Failure policy:
 *  - a row that does not fit the gold contract → MALFORMED for the whole page (field names only, never values);
 *  - a row that belongs to another tenant → MALFORMED (defence in depth behind the tenant predicate);
 *  - a negative amount → MALFORMED (the gold sign convention is absolute amount + debit/credit indicator);
 *  - a missing currency → mapped to the placeholder XNA and flagged; an invalid period → excluded and flagged (or refused by policy).
 */
import { GoldJournalLineRowSchema, GoldPlanLineRowSchema, FinanceRecordSchema } from '@sria/contracts';
import type { FinanceRecord, GoldJournalLineRow, PlanVersion } from '@sria/contracts';
import { AdapterError } from '../adapter-contract.ts';
import { dec } from '../../finance/decimal.ts';
import { classifyRow } from '../../../dataproduct/platform/gold-quality.ts';
import type { RowFinding } from '../../../dataproduct/platform/gold-quality.ts';

export interface MappedRow {
  /** Null when the row is excluded (invalid period). */
  record: FinanceRecord | null;
  findings: RowFinding[];
}

function toDate(v: string | Date): string {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) throw new AdapterError('MALFORMED', 'A posting has an invalid posting date.');
    return v.toISOString().slice(0, 10);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  throw new AdapterError('MALFORMED', 'A posting has an unrecognised posting-date format.');
}

export function mapGoldRow(raw: unknown, expected: { tenant: string; /** G2-13: set when reading the plan view */ dataVersion?: PlanVersion }): MappedRow {
  const parsed = (expected.dataVersion ? GoldPlanLineRowSchema : GoldJournalLineRowSchema).safeParse(raw);
  if (!parsed.success) {
    // Names of failing fields only: never echo values (they may be financial data).
    throw new AdapterError('MALFORMED', `The gold view returned a row that does not match the gold contract (fields: ${[...new Set(parsed.error.issues.map((i) => i.path.join('.') || '(row)'))].join(', ')}).`);
  }
  const { data_version, ...journal } = parsed.data as GoldJournalLineRow & { data_version?: PlanVersion };
  // defence in depth behind the version predicate: a plan row of another version fails the whole read
  if (expected.dataVersion && data_version !== expected.dataVersion) throw new AdapterError('MALFORMED', 'The plan view returned a row of a different plan version than requested; the read was refused.');
  const r: GoldJournalLineRow = journal;
  if (r.tenant_id !== expected.tenant) throw new AdapterError('MALFORMED', 'The gold view returned a row that does not belong to the requesting tenant; the read was refused.');
  const cls = classifyRow(r);
  if (cls.period === undefined) return { record: null, findings: cls.findings };
  const record: FinanceRecord = {
    recordId: r.record_id,
    companyCode: r.company_code,
    fiscalYear: r.fiscal_year,
    fiscalPeriod: cls.period,
    postingDate: toDate(r.posting_date),
    glAccount: r.gl_account,
    accountType: r.account_type,
    amount: dec(r.amount).toNumber(),
    currency: cls.currency,
    debitCredit: r.debit_credit,
    ...(r.business_unit ? { businessUnit: r.business_unit } : {}),
    ...(r.cost_center ? { costCenter: r.cost_center } : {})
  };
  if (!FinanceRecordSchema.safeParse(record).success) throw new AdapterError('MALFORMED', 'A posting could not be represented in the finance record contract.');
  return { record, findings: cls.findings };
}
