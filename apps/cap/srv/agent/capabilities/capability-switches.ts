/**
 * G2-17 capability switches (T17-02, ADR-029).
 *
 * Four capability policy classes, each DENY until a TenantAdmin switches it on for a tenant. The decision uses only trusted
 * inputs (tenant id, verified roles, the switch table). Free text never enters it. Every change is audited.
 * Storage here is in memory behind an interface; a persistent table is a later step (see G2-17-REPORT.md).
 */
export const CAPABILITY_CLASSES = ['external-network', 'document-read', 'scheduled-run', 'external-write'] as const;
export type CapabilityClass = (typeof CAPABILITY_CLASSES)[number];

/** which class each G2-17 tool belongs to (draft tools stage an external write, so they sit in external-write) */
export const TOOL_CAPABILITY: Readonly<Record<string, CapabilityClass>> = {
  web_research: 'external-network',
  search_documents: 'document-read',
  answer_from_documents: 'document-read',
  schedule_task: 'scheduled-run',
  draft_report: 'external-write',
  draft_message: 'external-write'
};

export type CapabilityDecision = 'ALLOW' | 'REQUIRE_APPROVAL' | 'DENY';
export interface CapabilityVerdict { decision: CapabilityDecision; reasonCode: 'CAPABILITY_OFF' | 'ROLE_NOT_PERMITTED' | 'CAPABILITY_ON' | 'CAPABILITY_ON_APPROVAL_REQUIRED' | 'UNKNOWN_TOOL'; capability?: CapabilityClass }
export interface SwitchAuditEntry { at: string; tenantId: string; capability: CapabilityClass; enabled: boolean; actorId: string }

export class CapabilityAuthError extends Error { constructor(m: string) { super(m); this.name = 'CapabilityAuthError'; } }

export class CapabilitySwitches {
  private readonly on = new Set<string>();
  private readonly log: SwitchAuditEntry[] = [];
  private readonly now: () => Date;
  constructor(now: () => Date = () => new Date()) { this.now = now; }

  isEnabled(tenantId: string, cap: CapabilityClass): boolean { return this.on.has(`${tenantId}\u0000${cap}`); }

  /** Only a verified TenantAdmin can change a switch. The change is audited. */
  set(tenantId: string, cap: CapabilityClass, enabled: boolean, actorId: string, roles: readonly string[]): void {
    if (!CAPABILITY_CLASSES.includes(cap)) throw new CapabilityAuthError(`Unknown capability class "${cap}".`);
    if (!roles.includes('TenantAdmin')) throw new CapabilityAuthError('Only a TenantAdmin can change a capability switch.');
    const key = `${tenantId}\u0000${cap}`;
    if (enabled) this.on.add(key); else this.on.delete(key);
    this.log.push({ at: this.now().toISOString(), tenantId, capability: cap, enabled, actorId });
  }

  /** start-up only: put back persisted state without the admin check (the rows were written by a checked `set`) */
  restore(tenantId: string, cap: CapabilityClass, enabled: boolean): void {
    if (CAPABILITY_CLASSES.includes(cap) && enabled) this.on.add(`${tenantId}\u0000${cap}`);
  }
  restoreAudit(entries: readonly SwitchAuditEntry[]): void { this.log.push(...entries); }

  /** the tenant's view: every class with its state (default off) */
  snapshot(tenantId: string): Record<CapabilityClass, boolean> {
    return Object.fromEntries(CAPABILITY_CLASSES.map((c) => [c, this.isEnabled(tenantId, c)])) as Record<CapabilityClass, boolean>;
  }

  audit(tenantId: string): readonly SwitchAuditEntry[] { return this.log.filter((e) => e.tenantId === tenantId); }

  /** Policy decision for one tool call. External writes are never plain ALLOW: they always need a bound approval. */
  decide(tenantId: string, toolName: string, roles: readonly string[]): CapabilityVerdict {
    const cap = TOOL_CAPABILITY[toolName];
    if (!cap) return { decision: 'DENY', reasonCode: 'UNKNOWN_TOOL' };
    if (!this.isEnabled(tenantId, cap)) return { decision: 'DENY', reasonCode: 'CAPABILITY_OFF', capability: cap };
    if (roles.length === 0) return { decision: 'DENY', reasonCode: 'ROLE_NOT_PERMITTED', capability: cap };
    return cap === 'external-write'
      ? { decision: 'REQUIRE_APPROVAL', reasonCode: 'CAPABILITY_ON_APPROVAL_REQUIRED', capability: cap }
      : { decision: 'ALLOW', reasonCode: 'CAPABILITY_ON', capability: cap };
  }
}
