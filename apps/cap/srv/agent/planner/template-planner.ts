/**
 * Deterministic Template Planner (G2-05).
 *
 * Builds an AgentPlan deterministically from either a validated AgentGoal or
 * a legacy DashboardRequest. Serves as:
 *  - The fast deterministic path for standard dashboard creation
 *  - The safe fallback when the LLM planner is unavailable or returns malformed output
 */
import { randomUUID } from 'node:crypto';
import type { AgentGoal, AgentPlan, DashboardRequest, DashboardSpec, PlanStep } from '@sria/contracts';
import { AgentPlanSchema } from '@sria/contracts';
import { resolveSkillForGoal } from '../skills/skill-registry.ts';

export class TemplatePlanner {
  fromGoal(
    goal: AgentGoal,
    revision = 0,
    ctx?: { currentSpec?: DashboardSpec; prompt?: string }
  ): AgentPlan {
    const skill = resolveSkillForGoal(goal);
    if (skill) {
      return skill.buildPlan(goal, {
        revision,
        currentSpec: ctx?.currentSpec,
        prompt: ctx?.prompt
      });
    }

    const entities = goal.entities.length > 0 ? goal.entities : ['1000'];
    const fy = goal.period.fiscalYear ?? 2026;
    const period = goal.period.periodFrom;
    const metrics = goal.metrics.length > 0 ? goal.metrics : ['total_revenue'];

    const steps: PlanStep[] = entities.map((companyCode, idx) => ({
      stepId: `step-${idx + 1}`,
      stepNumber: idx + 1,
      tool: 'get_finance_metrics',
      args: {
        companyCode,
        fiscalYear: fy,
        ...(period ? { fiscalPeriod: period } : {}),
        metrics
      },
      purpose: `Retrieve ${metrics.join(', ')} for company ${companyCode} in FY ${fy}${period ? ` period ${period}` : ''}.`,
      dependsOn: idx === 0 ? [] : [`step-${idx}`],
      expectedOutput: {
        minRecords: 1,
        requireEntities: [companyCode],
        requireMetrics: metrics,
        allowEmpty: false
      }
    }));

    return AgentPlanSchema.parse({
      planVersion: '1.0',
      planId: randomUUID(),
      goalSummary: goal.rationale || `Create finance dashboard for ${entities.join(', ')} (FY ${fy}).`,
      steps,
      createdBy: 'template',
      revision
    });
  }

  fromDashboardRequest(request: DashboardRequest, revision = 0): AgentPlan {
    const companyCode = request.filters?.companyCode || '';
    const fiscalYear = request.filters?.fiscalYear || 2026;
    const period = request.filters?.periodFrom;

    const step: PlanStep = {
      stepId: 'step-1',
      stepNumber: 1,
      tool: 'get_finance_metrics',
      args: {
        companyCode,
        fiscalYear,
        ...(period ? { fiscalPeriod: period } : {}),
        metrics: request.metricIds
      },
      purpose: `Retrieve ${request.metricIds.join(', ')} for company ${companyCode} in FY ${fiscalYear}${period ? ` period ${period}` : ''}.`,
      dependsOn: [],
      expectedOutput: {
        minRecords: 1,
        requireEntities: companyCode ? [companyCode] : null,
        requireMetrics: request.metricIds,
        allowEmpty: false
      }
    };

    return AgentPlanSchema.parse({
      planVersion: '1.0',
      planId: randomUUID(),
      goalSummary: `Fetch ${request.metricIds.join(', ')} for company ${companyCode} (FY ${fiscalYear}).`,
      steps: [step],
      createdBy: 'template',
      revision
    });
  }
}

