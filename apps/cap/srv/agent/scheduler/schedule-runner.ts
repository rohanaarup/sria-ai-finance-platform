/**
 * G2-17 schedule runner: turns a firing schedule into an ORDINARY agent run (same policy, approvals, budgets and audit as a typed
 * request) under a technical principal. The principal holds only the FinanceAnalyst role, so it can never approve anything, and any
 * step that needs approval simply stops the run (a failed run, which counts toward pausing the schedule).
 * The timer is never started automatically; the host must call startScheduler on purpose.
 */
import type { RunEngine } from '../runtime/run-engine.ts';
import type { Runner, ScheduleService } from './schedule-service.ts';

export function createEngineRunner(engine: Pick<RunEngine, 'startRun'>): Runner {
  return async (r) => {
    const run = await engine.startRun({
      prompt: r.goalText,
      ctx: { organizationId: r.tenantId, userId: r.principal, userRoles: ['FinanceAnalyst'] },
      budget: { maxTokens: Math.min(500_000, Math.max(100, r.maxTokens)) },
      sync: true
    });
    return { ok: run.state === 'COMPLETED', tokensUsed: run.usage.tokens };
  };
}

/** call once at host start-up when scheduled runs are wanted; returns a stop function */
export function startScheduler(svc: ScheduleService, runner: Runner, everyMs = 60_000): () => void {
  let busy = false;
  const t = setInterval(() => { if (busy) return; busy = true; svc.tick(runner).catch(() => {}).finally(() => { busy = false; }); }, everyMs);
  t.unref?.();
  return () => clearInterval(t);
}
