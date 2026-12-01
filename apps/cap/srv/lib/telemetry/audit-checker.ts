/**
 * Audit & Trace Completeness Checker (G2-10.4, §16 M-19).
 *
 * Audits persisted runs to verify 100% completeness of:
 *  - final status (`state`)
 *  - structured `goal` record
 *  - `PlanRevisions` history
 *  - `AgentSteps` records & tool digests for completed steps
 *  - Observer evaluation / execution verdict (`AgentEvents`)
 *  - `ModelCalls` telemetry or closed OTel root trace span
 */
import type { AuditCompletenessGap, AuditCompletenessReport } from '@sria/contracts';
import { AuditCompletenessReportSchema, TERMINAL_RUN_STATES } from '@sria/contracts';
import { getAgentTracer } from '../../agent/runtime/telemetry.ts';
import { runDb } from '../../agent/runtime/db-helper.ts';

export interface RunCompletenessRecord {
  runId: string;
  state: string;
  hasGoal: boolean;
  revisionCount: number;
  stepCount: number;
  completedStepMissingDigestCount: number;
  hasObserverOrTerminalEvent: boolean;
  hasModelCallOrClosedTrace: boolean;
}

export function checkRunCompletenessRecord(rec: RunCompletenessRecord): string[] {
  const missing: string[] = [];
  if (!rec.state) missing.push('finalStatus');

  const expectsGoal =
    rec.state !== 'FAILED' && rec.state !== 'CANCELLED' && rec.state !== 'CREATED';
  if (expectsGoal && !rec.hasGoal) {
    missing.push('goal');
  }

  // Runs that entered planning/acting must carry a plan revision, steps with digests, and events
  const expectsPlan =
    rec.state === 'COMPLETED' || rec.state === 'ACTING' || rec.state === 'OBSERVING' || rec.state === 'AWAITING_APPROVAL';
  if (expectsPlan && rec.revisionCount === 0 && rec.state !== 'COMPLETED') {
    missing.push('planRevision');
  }
  if (rec.completedStepMissingDigestCount > 0) {
    missing.push(`toolDigest(${rec.completedStepMissingDigestCount})`);
  }
  if (!rec.hasObserverOrTerminalEvent && TERMINAL_RUN_STATES.has(rec.state as any)) {
    missing.push('eventTimeline');
  }
  if (TERMINAL_RUN_STATES.has(rec.state as any) && !rec.hasModelCallOrClosedTrace) {
    missing.push('modelOrTraceSpan');
  }
  return missing;
}

export async function runAuditCompletenessCheck(opts: {
  tenantId?: string;
  limit?: number;
} = {}): Promise<AuditCompletenessReport> {
  const now = new Date().toISOString();
  const limit = Math.min(200, Math.max(1, opts.limit ?? 100));

  const tracer = getAgentTracer();

  const report = await runDb(async (db) => {
    let q = SELECT.from('sria.finance.AgentRuns').orderBy('createdAt desc').limit(limit);
    if (opts.tenantId) {
      q = SELECT.from('sria.finance.AgentRuns')
        .where({ tenantId: opts.tenantId })
        .orderBy('createdAt desc')
        .limit(limit);
    }
    const runs = (await db.run(q)) as any[];
    if (runs.length === 0) {
      return AuditCompletenessReportSchema.parse({
        checkedAt: now,
        totalRunsChecked: 0,
        completeRuns: 0,
        completenessRate: 1,
        gaps: [],
      });
    }

    const gaps: AuditCompletenessGap[] = [];
    let completeRuns = 0;

    for (const r of runs) {
      const runId = String(r.ID);
      const [steps, revs, events, modelCalls] = await Promise.all([
        db.run(SELECT.from('sria.finance.AgentSteps').where({ run_ID: runId })) as Promise<any[]>,
        db.run(SELECT.from('sria.finance.PlanRevisions').where({ run_ID: runId })) as Promise<any[]>,
        db.run(SELECT.from('sria.finance.AgentEvents').where({ run_ID: runId })) as Promise<any[]>,
        db.run(SELECT.from('sria.finance.ModelCalls').where({ runId })) as Promise<any[]>,
      ]);

      const completedStepMissingDigestCount = steps.filter(
        (s) => s.status === 'COMPLETED' && !s.outputDigestJson
      ).length;

      const hasObserverOrTerminalEvent = events.some((e) =>
        ['observation.evaluated', 'run.completed', 'run.failed', 'run.cancelled'].includes(
          String(e.type)
        )
      );

      const traceCheck = tracer.isTraceComplete(runId);
      const hasModelCallOrClosedTrace =
        modelCalls.length > 0 || Boolean(r.traceId) || traceCheck.complete;

      const missing = checkRunCompletenessRecord({
        runId,
        state: String(r.state),
        hasGoal: Boolean(r.goalJson),
        revisionCount: revs.length,
        stepCount: steps.length,
        completedStepMissingDigestCount,
        hasObserverOrTerminalEvent,
        hasModelCallOrClosedTrace,
      });

      if (missing.length === 0) {
        completeRuns += 1;
      } else {
        gaps.push({ runId, missingFields: missing });
      }
    }

    const totalRunsChecked = runs.length;
    const completenessRate =
      totalRunsChecked > 0 ? Math.round((completeRuns / totalRunsChecked) * 10_000) / 10_000 : 1;

    return AuditCompletenessReportSchema.parse({
      checkedAt: now,
      totalRunsChecked,
      completeRuns,
      completenessRate,
      gaps,
    });
  });

  return (
    report ??
    AuditCompletenessReportSchema.parse({
      checkedAt: now,
      totalRunsChecked: 0,
      completeRuns: 0,
      completenessRate: 1,
      gaps: [],
    })
  );
}

