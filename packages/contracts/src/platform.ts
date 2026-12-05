/**
 * Enterprise platform contracts (G2-12, ADR-023).
 *
 * Three things live here:
 *  1. PlatformConnection — how a tenant is wired to a data platform. REFERENCES ONLY: an endpoint
 *     alias and a credential alias that the server resolves from its own configuration or secret
 *     store. A host name with a password, a token, a connection string or a key can never be a
 *     valid value (see `ReferenceSchema`).
 *  2. QueryPlan — the only thing the data product hands to a platform adapter. It names a fixed
 *     template and typed parameters. There is deliberately no field for SQL text, table names or
 *     column names: neither a model nor a user can express them (strict schema).
 *  3. GoldJournalLineRow — the shape of one row of the gold layer (docs/data/GOLD-LAYER-CONTRACT.md).
 */
import { z } from 'zod';
import { PlanVersionEnum } from './data-version.js';

export const PlatformTypeEnum = z.enum(['mock', 's4hana', 'fabric', 'datasphere']);
export type PlatformType = z.infer<typeof PlatformTypeEnum>;

export const DataClassificationEnum = z.enum(['SYNTHETIC', 'INTERNAL', 'CONFIDENTIAL']);
export type DataClassification = z.infer<typeof DataClassificationEnum>;

/** An alias: starts with a letter; letters, digits, underscore, dot, hyphen. No URLs, spaces, quotes or `key=value`. */
export const REFERENCE_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;

/** Heuristic for values that look like credentials even though they fit the alias pattern. */
export function looksLikeSecret(v: string): boolean {
  if (/^eyJ[A-Za-z0-9_-]{5,}/.test(v)) return true;               // JWT-like
  if (/^(sk|pk|rk|ghp|gho|xox[abp])[-_]/i.test(v)) return true;    // provider key prefixes
  if (/^bearer/i.test(v)) return true;
  if (v.length >= 40 && /[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v)) return true; // long mixed-case token
  if (/^[0-9a-f]{32,}$/i.test(v)) return true;                    // long hex string
  return false;
}

export const ReferenceSchema = z.string()
  .regex(REFERENCE_PATTERN, 'must be an alias (letters, digits, _ . -), never a URL, connection string or credential')
  .refine((v) => !looksLikeSecret(v), 'looks like a credential; store secrets in the secret store and put only its alias here');

/** Per-connection behaviour switches (stored as JSON text in the registry). */
export const PlatformCapabilityFlagsSchema = z.object({
  /** Run the gold-layer document balance check (needs complete journal documents in the gold view). */
  documentBalanceCheck: z.boolean().default(false),
  /** What to do with rows that cannot be represented (invalid period): 'flag' excludes and flags them, 'refuse' fails the read. */
  badRowPolicy: z.enum(['flag', 'refuse']).default('flag'),
  /** G2-13: the lakehouse holds a plan view (budget / forecast / scenario). Off unless proven: a source never claims a version it cannot serve. */
  planVersions: z.boolean().default(false)
}).strict();
export type PlatformCapabilityFlags = z.infer<typeof PlatformCapabilityFlagsSchema>;

export const PlatformConnectionSchema = z.object({
  tenantId: z.string().min(1).max(100),
  alias: ReferenceSchema,
  platformType: PlatformTypeEnum,
  /** Key into the server-side endpoint configuration (FABRIC_ENDPOINTS). Never a host name with credentials. */
  endpointRef: ReferenceSchema.optional(),
  /** Alias of the secret in the secret store. The secret value is never part of this object. */
  credentialRef: ReferenceSchema.optional(),
  capabilities: PlatformCapabilityFlagsSchema.default({ documentBalanceCheck: false, badRowPolicy: 'flag', planVersions: false }),
  /** Role responsible for the data behind this connection (for example FinanceOwner). */
  ownerRole: z.string().regex(/^[A-Za-z][A-Za-z0-9_ .-]{0,59}$/).optional(),
  dataClassification: DataClassificationEnum.default('INTERNAL'),
  status: z.enum(['ACTIVE', 'DISABLED']).default('ACTIVE'),
  /** True only after live conformance evidence exists (docs/data/FABRIC-FIELD-EVIDENCE.md). */
  verified: z.boolean().default(false),
  verifiedAt: z.string().optional()
}).strict().refine((c) => (c.platformType !== 'fabric' && c.platformType !== 'datasphere') || !!c.endpointRef, {
  message: 'endpointRef is required for fabric and datasphere connections', path: ['endpointRef']
});
export type PlatformConnection = z.infer<typeof PlatformConnectionSchema>;

/* ------------------------------------------------------------------ query plan */

/** Rows per page the platform layer will ever ask for (plan.limit may be one more, to detect a next page). */
export const GOLD_MAX_PAGE = 5000;
export const QUERY_TEMPLATE_IDS = ['journal_lines', 'unbalanced_documents', 'plan_lines'] as const;
export type QueryTemplateId = (typeof QUERY_TEMPLATE_IDS)[number];

const PeriodString = z.string().regex(/^(0[1-9]|1[0-6])$/, 'period must be 01–16');

export const QueryPlanSchema = z.object({
  template: z.enum(QUERY_TEMPLATE_IDS),
  /** Always taken from the verified request context, never from model or user input. */
  tenantId: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/, 'invalid tenant id'),
  entities: z.array(z.string().regex(/^[A-Za-z0-9_]{1,10}$/, 'invalid company code')).min(1).max(50),
  fiscalYear: z.number().int().min(2000).max(2100),
  periodFrom: PeriodString,
  periodTo: PeriodString,
  businessUnit: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/, 'invalid business unit').optional(),
  /** Only for the plan_lines template (G2-13): which plan version to read. */
  dataVersion: PlanVersionEnum.optional(),
  limit: z.number().int().min(1).max(GOLD_MAX_PAGE + 1),
  offset: z.number().int().min(0).max(10_000_000)
}).strict()
  .refine((p) => p.periodFrom <= p.periodTo, { message: 'periodFrom must not be after periodTo', path: ['periodFrom'] })
  .refine((p) => !(p.template === 'unbalanced_documents' && p.businessUnit !== undefined), {
    message: 'the balance check covers whole documents and cannot be narrowed by business unit', path: ['businessUnit']
  })
  .refine((p) => (p.template === 'plan_lines') === (p.dataVersion !== undefined), {
    message: 'a plan version is required for plan_lines and not allowed for any other template', path: ['dataVersion']
  });
export type QueryPlan = z.infer<typeof QueryPlanSchema>;

/* ------------------------------------------------------------------ gold layer */

/**
 * Columns of gold.fin_journal_line that AGENT SRIA may select. `contract` columns map one-to-one
 * to FinanceRecord fields (a test keeps this in step with the FinanceRecord schema); `governance`
 * columns carry tenancy, document grouping and lineage and are never exposed outside the adapter.
 */
export const GOLD_FIN_JOURNAL_LINE_COLUMNS = {
  contract: {
    record_id: 'recordId', company_code: 'companyCode', fiscal_year: 'fiscalYear', fiscal_period: 'fiscalPeriod',
    posting_date: 'postingDate', gl_account: 'glAccount', account_type: 'accountType', amount: 'amount',
    currency: 'currency', debit_credit: 'debitCredit', business_unit: 'businessUnit', cost_center: 'costCenter'
  },
  governance: ['tenant_id', 'document_id', 'source_system']
} as const;

const NonNegativeDecimal = z.union([z.string(), z.number()]).transform((v) => String(v).trim())
  .refine((v) => /^\d+(\.\d+)?$/.test(v), 'not a non-negative decimal');

/** One raw row as read from the gold view. Strict: a column outside the contract is a contract violation. */
export const GoldJournalLineRowSchema = z.object({
  tenant_id: z.string().min(1),
  record_id: z.string().min(1).max(200),
  company_code: z.string().min(1).max(10),
  fiscal_year: z.union([z.number().int(), z.string().regex(/^\d{4}$/)]).transform(Number),
  fiscal_period: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  posting_date: z.union([z.string(), z.date()]),
  gl_account: z.string().min(1).max(20),
  account_type: z.enum(['REVENUE', 'EXPENSE', 'OTHER']),
  /** Absolute amount; direction is carried by debit_credit (see the sign convention in the gold contract). */
  amount: NonNegativeDecimal,
  currency: z.string().nullable().optional(),
  debit_credit: z.enum(['D', 'C']),
  business_unit: z.string().max(40).nullable().optional(),
  cost_center: z.string().max(40).nullable().optional(),
  document_id: z.string().max(100).nullable().optional(),
  source_system: z.string().max(60).nullable().optional()
}).strict();
export type GoldJournalLineRow = z.infer<typeof GoldJournalLineRowSchema>;

/** One row of the plan view (G2-13): the journal-line shape plus the plan version it belongs to. */
export const GoldPlanLineRowSchema = GoldJournalLineRowSchema.extend({ data_version: PlanVersionEnum }).strict();
export type GoldPlanLineRow = z.infer<typeof GoldPlanLineRowSchema>;
