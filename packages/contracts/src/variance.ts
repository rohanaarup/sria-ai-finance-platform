/**
 * Variance versus a plan version (G2-13). Always computed in the backend with exact decimals from two
 * separate data-product reads (actual and the plan version), never by a model and never across currencies.
 *
 *   variance        = actual − plan                         (to the metric's decimals)
 *   variancePercent = variance ÷ |plan| × 100               (CURRENCY metrics only; null when plan is zero)
 *   PERCENT metrics (for example profit margin): variance is in percentage points, variancePercent is null.
 */
import { z } from 'zod';
import { PlanVersionEnum } from './data-version.js';
import { ProvenanceV2Schema } from './data-product.js';

const Dec = z.string().regex(/^-?\d+(\.\d+)?$/);

export const VarianceEntrySchema = z.object({
  key: z.object({ companyCode: z.string().optional(), fiscalPeriod: z.string().optional(), businessUnit: z.string().optional() }),
  currency: z.string().length(3),
  metricId: z.string(),
  label: z.string(),
  unit: z.enum(['CURRENCY', 'PERCENT']),
  decimals: z.number().int(),
  actual: Dec.nullable(),
  plan: Dec.nullable(),
  variance: Dec.nullable(),
  variancePercent: Dec.nullable(),
  /** Which side had no data for this group (the variance is then null: it is never invented). */
  missing: z.enum(['actual', 'plan']).optional(),
  isZeroDenominator: z.boolean()
});
export type VarianceEntry = z.infer<typeof VarianceEntrySchema>;

export const VarianceResultSchema = z.object({
  query: z.object({
    entities: z.array(z.string()), fiscalYear: z.number().int(), periodFrom: z.string(), periodTo: z.string(),
    metrics: z.array(z.string()), groupBy: z.array(z.string()), businessUnit: z.string().optional(), compareTo: PlanVersionEnum
  }),
  entries: z.array(VarianceEntrySchema),
  provenance: z.object({ actual: ProvenanceV2Schema, plan: ProvenanceV2Schema }),
  converted: z.literal(false)
});
export type VarianceResult = z.infer<typeof VarianceResultSchema>;
