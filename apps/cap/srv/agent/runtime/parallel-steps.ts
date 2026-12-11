/**
 * G2-17 dependency-aware parallel execution (T17-06, ADR-029).
 * Independent READ steps in the same wave run concurrently (up to maxConcurrency); everything else runs alone in plan order.
 * Results are merged in plan order, never completion order, so the outcome equals a sequential run. Budget admission is decided
 * synchronously in plan order before any step starts, so concurrency cannot change which steps run. `forceSequential` is the rollback.
 */
export interface PlanStep { id: string; dependsOn: readonly string[]; readOnly: boolean }
export type StepStatus = 'DONE' | 'FAILED' | 'SKIPPED_DEPENDENCY' | 'SKIPPED_BUDGET';
export interface StepOutcome<R> { id: string; status: StepStatus; result?: R; error?: string }
export interface ParallelOptions { maxConcurrency?: number; maxSteps?: number; forceSequential?: boolean }
export class PlanGraphError extends Error { constructor(m: string) { super(m); this.name = 'PlanGraphError'; } }

export function validateGraph(steps: readonly PlanStep[]): void {
  const ids = new Set<string>();
  for (const s of steps) { if (ids.has(s.id)) throw new PlanGraphError(`Duplicate step id "${s.id}".`); ids.add(s.id); }
  for (const s of steps) for (const d of s.dependsOn) if (!ids.has(d)) throw new PlanGraphError(`Step "${s.id}" depends on unknown step "${d}".`);
  const done = new Set<string>(); let left = [...steps];
  while (left.length) {
    const ready = left.filter((s) => s.dependsOn.every((d) => done.has(d)));
    if (!ready.length) throw new PlanGraphError('The plan has a dependency cycle.');
    ready.forEach((s) => done.add(s.id)); left = left.filter((s) => !done.has(s.id));
  }
}

export async function runPlanSteps<R>(
  steps: readonly PlanStep[],
  exec: (step: PlanStep, deps: Readonly<Record<string, R>>) => Promise<R>,
  o: ParallelOptions = {}
): Promise<StepOutcome<R>[]> {
  validateGraph(steps);
  const conc = o.forceSequential ? 1 : Math.max(1, o.maxConcurrency ?? 4);
  let budget = o.maxSteps ?? Infinity;
  const out = new Map<string, StepOutcome<R>>();
  const okResults: Record<string, R> = {};
  let pending = [...steps]; // stays in plan order

  while (pending.length) {
    const ready = pending.filter((s) => s.dependsOn.every((d) => out.has(d)));
    pending = pending.filter((s) => !ready.includes(s));
    const runnable: PlanStep[] = [];
    for (const s of ready) { // plan order, synchronous admission
      if (s.dependsOn.some((d) => out.get(d)!.status !== 'DONE')) out.set(s.id, { id: s.id, status: 'SKIPPED_DEPENDENCY' });
      else if (budget <= 0) out.set(s.id, { id: s.id, status: 'SKIPPED_BUDGET' });
      else { budget--; runnable.push(s); }
    }
    const runOne = async (s: PlanStep) => {
      const deps = Object.fromEntries(s.dependsOn.map((d) => [d, okResults[d]]));
      try { const r = await exec(s, deps); okResults[s.id] = r; out.set(s.id, { id: s.id, status: 'DONE', result: r }); }
      catch (e) { out.set(s.id, { id: s.id, status: 'FAILED', error: e instanceof Error ? e.message : String(e) }); }
    };
    const reads = runnable.filter((s) => s.readOnly), others = runnable.filter((s) => !s.readOnly);
    for (let i = 0; i < reads.length; i += conc) await Promise.all(reads.slice(i, i + conc).map(runOne));
    for (const s of others) await runOne(s);
  }
  return steps.map((s) => out.get(s.id)!); // merge in plan order
}
