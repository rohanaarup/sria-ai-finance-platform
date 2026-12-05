/**
 * Logical query plan (G2-12, ADR-023).
 *
 * The data product / platform adapter describes WHAT it wants as a typed plan. The plan has no field
 * for SQL text, table names or column names, so neither a model nor a user can express them:
 * the schema is strict, the template is one of a fixed list, and every value is validated.
 * `query-builder.ts` is the only code that turns a plan into SQL text, and `query-validator.ts`
 * re-checks the result before anything is sent.
 */
import { createHash } from 'node:crypto';
import { QueryPlanSchema, GOLD_MAX_PAGE, QUERY_TEMPLATE_IDS } from '@sria/contracts';
import type { QueryPlan, QueryTemplateId } from '@sria/contracts';
import type { AdapterQuery } from '../../lib/providers/adapter-contract.ts';

export { QueryPlanSchema, GOLD_MAX_PAGE, QUERY_TEMPLATE_IDS };
export type { QueryPlan, QueryTemplateId };

/** Stable identifier of a plan for audit and run-level reuse. The hash covers values, never row data. */
export function planHash(plan: QueryPlan): string {
  const canonical = JSON.stringify({
    t: plan.template, tenant: plan.tenantId, e: [...plan.entities].sort(), fy: plan.fiscalYear, pf: plan.periodFrom, pt: plan.periodTo,
    bu: plan.businessUnit ?? null, limit: plan.limit, offset: plan.offset,
    // G2-13: a plan version is part of the audited identity (added only when present, so existing hashes are unchanged)
    ...(plan.dataVersion ? { dv: plan.dataVersion } : {})
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Build a plan from an adapter query plus the verified request context. `limit` is `pageSize + 1`:
 * the extra row only tells the adapter that another page exists and is never returned.
 * Throws a ZodError when anything is outside the schema (callers convert it to BAD_QUERY).
 */
export function makePlan(template: QueryTemplateId, q: AdapterQuery, tenantId: string, page: { offset: number; pageSize: number }): QueryPlan {
  return QueryPlanSchema.parse({
    template, tenantId, entities: [...new Set(q.companyCodes)], fiscalYear: q.fiscalYear, periodFrom: q.periodFrom, periodTo: q.periodTo,
    ...(q.businessUnit !== undefined && (template === 'journal_lines' || template === 'plan_lines') ? { businessUnit: q.businessUnit } : {}),
    ...(template === 'plan_lines' ? { dataVersion: q.dataVersion } : {}),
    limit: page.pageSize + 1, offset: page.offset
  });
}
