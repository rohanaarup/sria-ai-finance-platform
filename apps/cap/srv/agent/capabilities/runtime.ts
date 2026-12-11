/**
 * G2-17 capability runtime: the one shared bundle of switches, document index, drafts, schedules and research settings.
 * Everything defaults to OFF/EMPTY. The policy decision point reads `switches` from here, so a tool cannot run unless a
 * TenantAdmin switched its class on.
 */
import { CapabilitySwitches } from './capability-switches.ts';
import { DocumentIndex } from './document-index.ts';
import { DraftStore } from './drafts.ts';
import { ScheduleService } from '../scheduler/schedule-service.ts';

export interface ResearchSettings {
  /** domains the research tool may fetch (decision D-32); empty = research refuses everything */
  allowlist: string[];
  /** terms that must never appear in an outgoing query, per tenant */
  forbiddenTerms: (tenantId: string) => string[];
  fetchImpl?: typeof fetch;
  resolve?: (host: string) => Promise<string[]>;
}

export interface CapabilityRuntime {
  switches: CapabilitySwitches;
  documents: DocumentIndex;
  drafts: DraftStore;
  schedules: ScheduleService;
  research: ResearchSettings;
}

export function createCapabilityRuntime(o: Partial<CapabilityRuntime> = {}): CapabilityRuntime {
  const switches = o.switches ?? new CapabilitySwitches();
  return {
    switches,
    documents: o.documents ?? new DocumentIndex(),
    drafts: o.drafts ?? new DraftStore(),
    schedules: o.schedules ?? new ScheduleService(switches),
    research: o.research ?? { allowlist: [], forbiddenTerms: (t) => [t] }
  };
}

let shared: CapabilityRuntime | undefined;
export function getCapabilityRuntime(): CapabilityRuntime { return (shared ??= createCapabilityRuntime()); }
/** tests only */
export function setCapabilityRuntime(r: CapabilityRuntime | undefined): void { shared = r; }
