/**
 * Governed Agent Skills & Plan Templates (G2-06).
 *
 * Skills constrain how an AgentGoal maps onto governed tools:
 *  - create_dashboard:  get_finance_metrics -> create_dashboard
 *  - answer_question:   get_finance_metrics + get_data_provenance
 *  - compare:           compare_entities | compare_periods (+ get_data_provenance)
 *  - explain_variance:  explain_variance + get_data_provenance
 *  - explain_metric:    get_metric_definition + search_glossary
 *  - modify_dashboard:  modify_dashboard (structured DashboardOperations; presentation = 0 data calls)
 */
import { randomUUID } from 'node:crypto';
import type {
  AgentGoal,
  AgentPlan,
  DashboardOperation,
  DashboardSpec,
  MetricId,
  PlanStep,
  SkillName
} from '@sria/contracts';
import { AgentPlanSchema } from '@sria/contracts';

export interface SkillComposerSettings {
  allowModelNarrative: boolean;
  citeProvenance: boolean;
  requireGrounding: boolean;
}

export interface SkillPlanContext {
  revision?: number;
  currentSpec?: DashboardSpec;
  prompt?: string;
}

export interface SkillDefinition {
  name: SkillName;
  taskTypes: readonly AgentGoal['taskType'][];
  composerSettings: SkillComposerSettings;
  buildPlan(goal: AgentGoal, ctx?: SkillPlanContext): AgentPlan;
  validatePlan(plan: AgentPlan): string[];
}

interface PeriodBound {
  fiscalYear: number;
  periodFrom: string;
  periodTo: string;
}

function orderPeriodPair(a: PeriodBound, b: PeriodBound): [PeriodBound, PeriodBound] {
  if (a.fiscalYear !== b.fiscalYear) {
    return a.fiscalYear < b.fiscalYear ? [a, b] : [b, a];
  }
  return a.periodFrom <= b.periodFrom ? [a, b] : [b, a];
}

export function parseFollowUpToOperations(
  prompt: string,
  goal?: AgentGoal | null
): DashboardOperation[] {
  const lower = prompt.toLowerCase().trim();
  const ops: DashboardOperation[] = [];

  if (/\b(refresh|reload|fetch latest|sync data)\b/.test(lower)) {
    ops.push({ op: 'refresh' });
    return ops;
  }

  // Presentation operations
  if (/\barea\b/.test(lower)) ops.push({ op: 'set_chart_type', chartType: 'area' });
  else if (/\bdonut\b|\bpie\b/.test(lower)) ops.push({ op: 'set_chart_type', chartType: 'donut' });
  else if (/\bbar\b/.test(lower)) ops.push({ op: 'set_chart_type', chartType: 'bar_chart' });
  else if (/\bline\b/.test(lower)) ops.push({ op: 'set_chart_type', chartType: 'line_chart' });
  else if (/\btable\b/.test(lower)) ops.push({ op: 'set_chart_type', chartType: 'table' });

  const quoted = /["']([^"']{1,120})["']/.exec(prompt);
  if (/\brename\b|\btitle\b/.test(lower)) {
    const titleMatch = /(?:rename(?:\s+dashboard)?|title)\s*(?:to|as|=)?\s*[:=]?\s*(.+)$/i.exec(prompt);
    const title = quoted?.[1]?.trim() || titleMatch?.[1]?.trim();
    if (title && title.length > 0 && !/this dashboard/i.test(title)) {
      ops.push({ op: 'rename', title });
    }
  }

  // Data operations (ignore words trapped inside quoted rename titles when presentation ops already matched)
  const unquotedLower = lower.replace(/["'][^"']*["']/g, ' ');
  const explicitDataChange =
    ops.length === 0 ||
    /\b(add|include|filter|company|entity|fiscal|year|period)\b/.test(unquotedLower);

  const addMetrics =
    explicitDataChange && goal?.metrics?.length ? (goal.metrics as MetricId[]) : [];
  const companyCode = explicitDataChange ? goal?.entities?.[0] : undefined;
  const fiscalYear = explicitDataChange ? goal?.period?.fiscalYear ?? undefined : undefined;
  const fiscalPeriod = explicitDataChange ? goal?.period?.periodFrom ?? undefined : undefined;

  if (addMetrics.length > 0 || companyCode || fiscalYear || fiscalPeriod) {
    ops.push({
      op: 'add_filter',
      ...(companyCode ? { companyCode } : {}),
      ...(fiscalYear ? { fiscalYear } : {}),
      ...(fiscalPeriod ? { fiscalPeriod } : {}),
      ...(addMetrics.length > 0 ? { addMetrics } : {})
    });
  }

  return ops.length > 0 ? ops : [{ op: 'refresh' }];
}

export const SKILLS: Record<SkillName, SkillDefinition> = {
  create_dashboard: {
    name: 'create_dashboard',
    taskTypes: ['create_dashboard'],
    composerSettings: { allowModelNarrative: true, citeProvenance: true, requireGrounding: true },
    buildPlan(goal, ctx = {}) {
      const entities = goal.entities.length > 0 ? goal.entities : ['1000'];
      const fy = goal.period.fiscalYear ?? 2026;
      const period = goal.period.periodFrom;
      const metrics = goal.metrics.length > 0 ? goal.metrics : ['total_revenue'];

      const steps: PlanStep[] = entities.map((companyCode, idx) => ({
        stepId: `step-${idx + 1}`,
        stepNumber: idx + 1,
        tool: 'get_finance_metrics',
        args: { companyCode, fiscalYear: fy, ...(period ? { fiscalPeriod: period } : {}), metrics },
        purpose: `Retrieve ${metrics.join(', ')} for company ${companyCode} in FY ${fy}${period ? ` P${period}` : ''}.`,
        dependsOn: idx === 0 ? [] : [`step-${idx}`],
        expectedOutput: { minRecords: 1, requireEntities: [companyCode], requireMetrics: metrics, allowEmpty: false }
      }));

      return AgentPlanSchema.parse({
        planVersion: '1.0',
        planId: randomUUID(),
        goalSummary: goal.rationale || `Create finance dashboard for ${entities.join(', ')} (FY ${fy}).`,
        steps,
        createdBy: 'template',
        revision: ctx.revision ?? 0
      });
    },
    validatePlan(plan) {
      return plan.steps.some((s) => s.tool === 'get_finance_metrics' || s.tool === 'create_dashboard')
        ? []
        : ['create_dashboard skill requires get_finance_metrics or create_dashboard step.'];
    }
  },

  answer_question: {
    name: 'answer_question',
    taskTypes: ['answer_question'],
    composerSettings: { allowModelNarrative: true, citeProvenance: true, requireGrounding: true },
    buildPlan(goal, ctx = {}) {
      const companyCode = goal.entities[0] || '1000';
      const fy = goal.period.fiscalYear ?? 2026;
      const period = goal.period.periodFrom;
      const metrics = goal.metrics.length > 0 ? goal.metrics : ['total_revenue'];

      return AgentPlanSchema.parse({
        planVersion: '1.0',
        planId: randomUUID(),
        goalSummary: goal.rationale || `Answer question for company ${companyCode} (FY ${fy}).`,
        steps: [
          {
            stepId: 'step-1',
            stepNumber: 1,
            tool: 'get_finance_metrics',
            args: { companyCode, fiscalYear: fy, ...(period ? { fiscalPeriod: period } : {}), metrics },
            purpose: `Retrieve ${metrics.join(', ')} for company ${companyCode} in FY ${fy}${period ? ` P${period}` : ''}.`,
            dependsOn: [],
            expectedOutput: { minRecords: 1, requireEntities: [companyCode], requireMetrics: metrics, allowEmpty: false }
          },
          {
            stepId: 'step-2',
            stepNumber: 2,
            tool: 'get_data_provenance',
            args: { companyCode, fiscalYear: fy, ...(period ? { fiscalPeriod: period } : {}), metrics },
            purpose: `Verify source, freshness, and metric versions for citation.`,
            dependsOn: ['step-1'],
            expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
          }
        ],
        createdBy: 'template',
        revision: ctx.revision ?? 0
      });
    },
    validatePlan(plan) {
      return plan.steps.some((s) => s.tool === 'get_finance_metrics')
        ? []
        : ['answer_question skill requires get_finance_metrics step.'];
    }
  },

  compare: {
    name: 'compare',
    taskTypes: ['compare'],
    composerSettings: { allowModelNarrative: true, citeProvenance: true, requireGrounding: true },
    buildPlan(goal, ctx = {}) {
      const metrics = goal.metrics.length > 0 ? goal.metrics : ['total_revenue'];
      const fy = goal.period.fiscalYear ?? 2026;
      const pFrom = goal.period.periodFrom ?? '01';
      const pTo = goal.period.periodTo ?? '12';
      const steps: PlanStep[] = [];

      if (goal.entities.length >= 2) {
        const baselineEntity = goal.entities[0]!;
        const targetEntity = goal.entities[1]!;
        steps.push({
          stepId: 'step-1',
          stepNumber: 1,
          tool: 'compare_entities',
          args: { baselineEntity, targetEntity, fiscalYear: fy, periodFrom: pFrom, periodTo: pTo, metrics },
          purpose: `Compare ${metrics.join(', ')} between company ${baselineEntity} and ${targetEntity} (FY ${fy}).`,
          dependsOn: [],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: metrics, allowEmpty: false }
        });
        steps.push({
          stepId: 'step-2',
          stepNumber: 2,
          tool: 'get_data_provenance',
          args: { companyCode: baselineEntity, fiscalYear: fy, metrics },
          purpose: 'Attach verified source & freshness provenance for comparison citation.',
          dependsOn: ['step-1'],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
        });
      } else {
        const companyCode = goal.entities[0] || '1000';
        const cmp = goal.comparisonPeriod;
        const otherYear = cmp?.fiscalYear ?? (fy > 2025 ? fy - 1 : fy + 1);
        const rawA = { fiscalYear: fy, periodFrom: pFrom, periodTo: pTo };
        const rawB = {
          fiscalYear: otherYear,
          periodFrom: cmp?.periodFrom ?? (otherYear === fy && pFrom === '01' ? '02' : cmp?.periodFrom ?? (otherYear === fy ? '01' : pFrom)),
          periodTo: cmp?.periodTo ?? (otherYear === fy && pTo === '01' ? '02' : cmp?.periodTo ?? (otherYear === fy ? '01' : pTo))
        };
        const [baseline, target] = orderPeriodPair(rawA, rawB);

        steps.push({
          stepId: 'step-1',
          stepNumber: 1,
          tool: 'compare_periods',
          args: {
            companyCode,
            baseline,
            target,
            metrics
          },
          purpose: `Compare ${metrics.join(', ')} for company ${companyCode} across periods.`,
          dependsOn: [],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: metrics, allowEmpty: false }
        });
        steps.push({
          stepId: 'step-2',
          stepNumber: 2,
          tool: 'get_data_provenance',
          args: { companyCode, fiscalYear: target.fiscalYear, metrics },
          purpose: 'Attach verified source & freshness provenance for comparison citation.',
          dependsOn: ['step-1'],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
        });
      }

      return AgentPlanSchema.parse({
        planVersion: '1.0',
        planId: randomUUID(),
        goalSummary: goal.rationale || `Compare ${metrics.join(', ')}.`,
        steps,
        createdBy: 'template',
        revision: ctx.revision ?? 0
      });
    },
    validatePlan(plan) {
      return plan.steps.some((s) => s.tool === 'compare_entities' || s.tool === 'compare_periods')
        ? []
        : ['compare skill requires compare_entities or compare_periods tool.'];
    }
  },

  explain_variance: {
    name: 'explain_variance',
    taskTypes: ['analyze_variance'],
    composerSettings: { allowModelNarrative: true, citeProvenance: true, requireGrounding: true },
    buildPlan(goal, ctx = {}) {
      const companyCode = goal.entities[0] || '1000';
      const metric = goal.metrics[0] || 'total_revenue';
      const targetFy = goal.period.fiscalYear ?? 2026;
      const tgtFrom = goal.period.periodFrom ?? '02';
      const tgtTo = goal.period.periodTo ?? (goal.period.periodFrom ? goal.period.periodFrom : '02');
      const cmp = goal.comparisonPeriod;
      const baseFy = cmp?.fiscalYear ?? targetFy;
      const baseFrom = cmp?.periodFrom ?? (baseFy === targetFy ? '01' : tgtFrom);
      const baseTo = cmp?.periodTo ?? (baseFy === targetFy ? '01' : tgtTo);
      const breakdownBy = goal.dimensions.includes('fiscal_period') ? 'fiscal_period' : 'business_unit';

      const rawTgt = { fiscalYear: targetFy, periodFrom: tgtFrom, periodTo: tgtTo };
      const rawBase = { fiscalYear: baseFy, periodFrom: baseFrom, periodTo: baseTo };
      const [baseline, target] = orderPeriodPair(rawBase, rawTgt);

      return AgentPlanSchema.parse({
        planVersion: '1.0',
        planId: randomUUID(),
        goalSummary: goal.rationale || `Explain variance of ${metric} for company ${companyCode}.`,
        steps: [
          {
            stepId: 'step-1',
            stepNumber: 1,
            tool: 'explain_variance',
            args: {
              companyCode,
              metric,
              baseline,
              target,
              breakdownBy
            },
            purpose: `Decompose ${metric} variance for company ${companyCode} by ${breakdownBy}.`,
            dependsOn: [],
            expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: [metric], allowEmpty: false }
          },
          {
            stepId: 'step-2',
            stepNumber: 2,
            tool: 'get_data_provenance',
            args: { companyCode, fiscalYear: targetFy, metrics: [metric] },
            purpose: 'Verify calculation version and source freshness.',
            dependsOn: ['step-1'],
            expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
          }
        ],
        createdBy: 'template',
        revision: ctx.revision ?? 0
      });
    },
    validatePlan(plan) {
      return plan.steps.some((s) => s.tool === 'explain_variance')
        ? []
        : ['explain_variance skill requires explain_variance tool.'];
    }
  },

  explain_metric: {
    name: 'explain_metric',
    taskTypes: ['explain_metric'],
    composerSettings: { allowModelNarrative: false, citeProvenance: false, requireGrounding: true },
    buildPlan(goal, ctx = {}) {
      const metricId = goal.metrics[0] || 'total_revenue';
      const query = ctx.prompt || metricId;

      return AgentPlanSchema.parse({
        planVersion: '1.0',
        planId: randomUUID(),
        goalSummary: goal.rationale || `Explain metric ${metricId}.`,
        steps: [
          {
            stepId: 'step-1',
            stepNumber: 1,
            tool: 'get_metric_definition',
            args: { metricId },
            purpose: `Look up governed definition, formula, version, and lineage for ${metricId}.`,
            dependsOn: [],
            expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
          },
          {
            stepId: 'step-2',
            stepNumber: 2,
            tool: 'search_glossary',
            args: { query },
            purpose: 'Resolve matching business glossary aliases.',
            dependsOn: ['step-1'],
            expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
          }
        ],
        createdBy: 'template',
        revision: ctx.revision ?? 0
      });
    },
    validatePlan(plan) {
      return plan.steps.some((s) => s.tool === 'get_metric_definition' || s.tool === 'search_glossary')
        ? []
        : ['explain_metric skill requires get_metric_definition or search_glossary tool.'];
    }
  },

  modify_dashboard: {
    name: 'modify_dashboard',
    taskTypes: ['modify_dashboard'],
    composerSettings: { allowModelNarrative: false, citeProvenance: true, requireGrounding: true },
    buildPlan(goal, ctx = {}) {
      const ops = parseFollowUpToOperations(ctx.prompt || goal.rationale || '', goal);

      return AgentPlanSchema.parse({
        planVersion: '1.0',
        planId: randomUUID(),
        goalSummary: goal.rationale || `Modify open dashboard (${ops.map((o) => o.op).join(', ')}).`,
        steps: [
          {
            stepId: 'step-1',
            stepNumber: 1,
            tool: 'modify_dashboard',
            args: {
              operations: ops,
              ...(ctx.currentSpec ? { currentSpec: ctx.currentSpec } : {})
            },
            purpose: `Apply dashboard operations: ${ops.map((o) => o.op).join(', ')}.`,
            dependsOn: [],
            expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
          }
        ],
        createdBy: 'template',
        revision: ctx.revision ?? 0
      });
    },
    validatePlan(plan) {
      return plan.steps.some((s) => s.tool === 'modify_dashboard')
        ? []
        : ['modify_dashboard skill requires modify_dashboard tool.'];
    }
  }
};

export function resolveSkillForGoal(goal: AgentGoal): SkillDefinition | null {
  for (const skill of Object.values(SKILLS)) {
    if (skill.taskTypes.includes(goal.taskType)) {
      return skill;
    }
  }
  return null;
}
