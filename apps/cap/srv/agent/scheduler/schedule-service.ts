/**
 * G2-17 scheduler for recurring agent tasks (T17-08, ADR-029).
 * A schedule is a stored DEFINITION (never code) with an owner, a per-run and a total budget and a stop condition. Each firing is
 * an ordinary agent run started through an injected runner under a technical principal. Failures and budget overruns pause it.
 */
import type { CapabilitySwitches } from './../capabilities/capability-switches.ts';

export type ScheduleStatus = 'ACTIVE' | 'PAUSED' | 'PAUSED_FAILURES' | 'STOPPED_BUDGET' | 'COMPLETED';
export interface ScheduleDefinition { scheduleId: string; tenantId: string; ownerId: string; name: string; goalText: string; intervalMinutes: number; maxRuns: number; perRunTokens: number; totalTokens: number }
export interface ScheduleRecord extends ScheduleDefinition { status: ScheduleStatus; runs: number; tokensUsed: number; failures: number; nextRunAtMs: number; stopReason?: string }
export interface RunRequest { tenantId: string; principal: string; goalText: string; maxTokens: number }
export interface RunReport { ok: boolean; tokensUsed: number }
export type Runner = (r: RunRequest) => Promise<RunReport>;
export class ScheduleError extends Error {
  readonly code: 'CAPABILITY_OFF' | 'INVALID' | 'NOT_FOUND' | 'FORBIDDEN';
  constructor(code: ScheduleError['code'], m: string) { super(m); this.name = 'ScheduleError'; this.code = code; }
}
export const MIN_INTERVAL_MINUTES = 15;
export const MAX_CONSECUTIVE_FAILURES = 3;

export class ScheduleService {
  private items = new Map<string, ScheduleRecord>();
  private seq = 0;
  private readonly switches: CapabilitySwitches;
  private readonly now: () => number;
  private readonly notifyOwner: (r: ScheduleRecord, why: string) => void;
  constructor(switches: CapabilitySwitches, now: () => number = () => Date.now(), notifyOwner: (r: ScheduleRecord, why: string) => void = () => {}) { this.switches = switches; this.now = now; this.notifyOwner = notifyOwner; }

  create(d: Omit<ScheduleDefinition, 'scheduleId'>, roles: readonly string[]): ScheduleRecord {
    if (this.switches.decide(d.tenantId, 'schedule_task', roles).decision === 'DENY') throw new ScheduleError('CAPABILITY_OFF', 'Scheduled runs are switched off for this tenant.');
    if (!d.ownerId.trim()) throw new ScheduleError('INVALID', 'A schedule needs an owner.');
    if (!(d.perRunTokens > 0) || !(d.totalTokens >= d.perRunTokens)) throw new ScheduleError('INVALID', 'A schedule needs a per-run and a total token budget.');
    if (!Number.isInteger(d.maxRuns) || d.maxRuns < 1) throw new ScheduleError('INVALID', 'A schedule needs a stop condition (maxRuns >= 1).');
    if (d.intervalMinutes < MIN_INTERVAL_MINUTES) throw new ScheduleError('INVALID', `Interval must be at least ${MIN_INTERVAL_MINUTES} minutes.`);
    if (!d.goalText.trim() || d.goalText.length > 1000) throw new ScheduleError('INVALID', 'Goal text must be 1 to 1000 characters.');
    const r: ScheduleRecord = { ...d, scheduleId: `sched-${++this.seq}`, status: 'ACTIVE', runs: 0, tokensUsed: 0, failures: 0, nextRunAtMs: this.now() + d.intervalMinutes * 60_000 };
    this.items.set(r.scheduleId, r); return { ...r };
  }
  list(tenantId: string): ScheduleRecord[] { return [...this.items.values()].filter((s) => s.tenantId === tenantId).map((s) => ({ ...s })); }
  private own(tenantId: string, id: string, userId: string, roles: readonly string[]): ScheduleRecord {
    const s = this.items.get(id); if (!s || s.tenantId !== tenantId) throw new ScheduleError('NOT_FOUND', 'Schedule not found.');
    if (s.ownerId !== userId && !roles.includes('TenantAdmin')) throw new ScheduleError('FORBIDDEN', 'Only the owner or a TenantAdmin can change a schedule.');
    return s;
  }
  pause(tenantId: string, id: string, userId: string, roles: readonly string[]): void { const s = this.own(tenantId, id, userId, roles); if (s.status === 'ACTIVE') s.status = 'PAUSED'; }
  resume(tenantId: string, id: string, userId: string, roles: readonly string[]): void {
    const s = this.own(tenantId, id, userId, roles);
    if (s.status === 'PAUSED' || s.status === 'PAUSED_FAILURES') { s.status = 'ACTIVE'; s.failures = 0; s.nextRunAtMs = this.now() + s.intervalMinutes * 60_000; delete s.stopReason; }
  }
  delete(tenantId: string, id: string, userId: string, roles: readonly string[]): void { this.own(tenantId, id, userId, roles); this.items.delete(id); }

  /** fires every due ACTIVE schedule whose tenant switch is still on; returns the ids that ran */
  async tick(runner: Runner): Promise<string[]> {
    const fired: string[] = [];
    for (const s of [...this.items.values()].sort((a, b) => a.nextRunAtMs - b.nextRunAtMs || a.scheduleId.localeCompare(b.scheduleId))) {
      if (s.status !== 'ACTIVE' || s.nextRunAtMs > this.now()) continue;
      if (!this.switches.isEnabled(s.tenantId, 'scheduled-run')) { s.status = 'PAUSED'; s.stopReason = 'Capability switched off.'; continue; }
      const allowance = Math.min(s.perRunTokens, s.totalTokens - s.tokensUsed);
      if (allowance <= 0) { this.stop(s, 'STOPPED_BUDGET', 'Total token budget used up.'); continue; }
      let rep: RunReport;
      try { rep = await runner({ tenantId: s.tenantId, principal: `technical:schedule:${s.scheduleId}`, goalText: s.goalText, maxTokens: allowance }); }
      catch { rep = { ok: false, tokensUsed: 0 }; }
      fired.push(s.scheduleId); s.runs++; s.tokensUsed += rep.tokensUsed; s.nextRunAtMs = this.now() + s.intervalMinutes * 60_000;
      s.failures = rep.ok ? 0 : s.failures + 1;
      if (rep.tokensUsed > allowance) this.stop(s, 'STOPPED_BUDGET', 'A run exceeded its token allowance.');
      else if (s.tokensUsed >= s.totalTokens) this.stop(s, 'STOPPED_BUDGET', 'Total token budget used up.');
      else if (s.failures >= MAX_CONSECUTIVE_FAILURES) this.stop(s, 'PAUSED_FAILURES', `${MAX_CONSECUTIVE_FAILURES} failed runs in a row.`);
      else if (s.runs >= s.maxRuns) this.stop(s, 'COMPLETED', 'Reached its run limit.');
    }
    return fired;
  }
  private stop(s: ScheduleRecord, status: ScheduleStatus, why: string) { s.status = status; s.stopReason = why; if (status !== 'COMPLETED') this.notifyOwner({ ...s }, why); }
}
