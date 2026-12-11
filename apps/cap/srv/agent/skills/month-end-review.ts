/**
 * G2-17 month-end review pack (T17-10): a fixed, validated plan template for one company and fiscal year.
 *  s1 headline figures, s2 unusual months, s3 change versus the prior year: three INDEPENDENT reads (so they can run in parallel),
 *  optionally s4 a report draft that waits for approval. The draft holds the review outline only: figures stay in the tool results,
 *  because a plan cannot copy one step's numbers into another step's arguments.
 * It is a plan builder, not a new tool, so it passes through the same validator, policy engine and approvals as any plan.
 */
import { randomUUID } from 'node:crypto';
import type { AgentPlan, PlanStep } from '@sria/contracts';

const OPEN = { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true } as const;

export function buildMonthEndReviewPlan(o: { companyCode: string; fiscalYear: number; includeDraft?: boolean }): AgentPlan {
  if (!/^[A-Za-z0-9_]{1,10}$/.test(o.companyCode)) throw new Error('Invalid company code.');
  if (!Number.isInteger(o.fiscalYear) || o.fiscalYear < 2000 || o.fiscalYear > 2100) throw new Error('Invalid fiscal year.');
  const P = { periodFrom: '01', periodTo: '12' };
  const steps: Array<Partial<PlanStep> & Pick<PlanStep, 'stepId' | 'tool' | 'args' | 'purpose'>> = [
    { stepId: 's1', tool: 'get_finance_metrics', purpose: 'Headline figures for the year', args: { companyCode: o.companyCode, fiscalYear: o.fiscalYear, metrics: ['total_revenue'] } },
    { stepId: 's2', tool: 'detect_anomalies', purpose: 'Unusual months', args: { companyCode: o.companyCode, fiscalYear: o.fiscalYear, metric: 'total_revenue', thresholdSigma: 2 } },
    { stepId: 's3', tool: 'explain_variance', purpose: 'Change versus the prior year', args: { companyCode: o.companyCode, metric: 'total_revenue', baseline: { fiscalYear: o.fiscalYear - 1, ...P }, target: { fiscalYear: o.fiscalYear, ...P }, breakdownBy: 'business_unit' } }
  ];
  if (o.includeDraft) steps.push({ stepId: 's4', tool: 'draft_report', dependsOn: ['s1', 's2', 's3'], purpose: 'Draft the review outline for approval', args: { title: `Month-end review: company ${o.companyCode}, FY${o.fiscalYear}`, body: `Review outline for company ${o.companyCode}, fiscal year ${o.fiscalYear}.\n\n1. Headline figures (see step s1).\n2. Unusual months (see step s2).\n3. Change versus the prior year (see step s3).\n\nFigures are taken from the governed tool results, not typed here.` } });
  return {
    planVersion: '1.0', planId: randomUUID(), goalSummary: `Month-end review for company ${o.companyCode}, FY${o.fiscalYear}`, createdBy: 'template', revision: 0,
    steps: steps.map((s, i) => ({ stepNumber: i + 1, dependsOn: [], expectedOutput: OPEN, ...s })) as PlanStep[]
  };
}
