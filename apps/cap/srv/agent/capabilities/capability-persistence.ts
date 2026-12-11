/**
 * G2-17: write-through persistence for the TenantAdmin-set capability state (switches, research domains, approved documents).
 * In memory stays the working copy; every change is also written, and `loadCapabilityState` puts it back at start-up.
 * Without a database (`runDb` returns null) everything stays in memory, as before. Schedules and drafts are not persisted yet.
 */
import { randomUUID } from 'node:crypto';
import { runDb } from '../runtime/db-helper.ts';
import { CAPABILITY_CLASSES, type CapabilityClass } from './capability-switches.ts';
import type { CapabilityRuntime } from './runtime.ts';
import type { DocumentInput, Sensitivity } from './document-index.ts';

const T = { sw: 'sria.finance.CapabilitySwitches', au: 'sria.finance.CapabilitySwitchAudit', dom: 'sria.finance.ResearchDomains', doc: 'sria.finance.ApprovedDocuments' };

export async function persistSwitch(tenantId: string, capability: CapabilityClass, enabled: boolean, actorId: string, atIso: string): Promise<void> {
  await runDb(async (db) => {
    const n = await db.run(UPDATE(T.sw).set({ enabled, changedBy: actorId }).where({ tenantId, capability }));
    if (!n) await db.run(INSERT.into(T.sw).entries({ tenantId, capability, enabled, changedBy: actorId }));
    await db.run(INSERT.into(T.au).entries({ ID: randomUUID(), tenantId, capability, enabled, actorId, at: atIso }));
  });
}

export async function persistDomains(domains: readonly string[]): Promise<void> {
  await runDb(async (db) => {
    await db.run(DELETE.from(T.dom));
    if (domains.length) await db.run(INSERT.into(T.dom).entries(domains.map((domain) => ({ domain }))));
  });
}

export async function persistDocument(tenantId: string, d: DocumentInput): Promise<void> {
  await runDb(async (db) => {
    await db.run(DELETE.from(T.doc).where({ tenantId, documentId: d.documentId }));
    await db.run(INSERT.into(T.doc).entries({ tenantId, documentId: d.documentId, title: d.title, owner: d.owner, sensitivity: d.sensitivity, retentionDays: d.retentionDays, text: d.text }));
  });
}

export async function deletePersistedDocument(tenantId: string, documentId: string): Promise<void> {
  await runDb(async (db) => { await db.run(DELETE.from(T.doc).where({ tenantId, documentId })); });
}

/** start-up: restore everything that was persisted (no-op without a database) */
export async function loadCapabilityState(rt: CapabilityRuntime): Promise<{ switches: number; domains: number; documents: number }> {
  const out = { switches: 0, domains: 0, documents: 0 };
  await runDb(async (db) => {
    for (const r of (await db.run(SELECT.from(T.sw))) as Array<{ tenantId: string; capability: string; enabled: boolean }>) {
      if ((CAPABILITY_CLASSES as readonly string[]).includes(r.capability)) { rt.switches.restore(r.tenantId, r.capability as CapabilityClass, Boolean(r.enabled)); out.switches++; }
    }
    rt.switches.restoreAudit(((await db.run(SELECT.from(T.au).orderBy('at'))) as Array<{ tenantId: string; capability: CapabilityClass; enabled: boolean; actorId: string; at: string }>).map((a) => ({ at: new Date(a.at).toISOString(), tenantId: a.tenantId, capability: a.capability, enabled: Boolean(a.enabled), actorId: a.actorId })));
    const doms = (await db.run(SELECT.from(T.dom))) as Array<{ domain: string }>;
    rt.research.allowlist = doms.map((d) => d.domain); out.domains = doms.length;
    for (const r of (await db.run(SELECT.from(T.doc))) as Array<{ tenantId: string; documentId: string; title: string; text: string; owner: string; sensitivity: string; retentionDays: number; createdAt?: string }>) {
      const at = r.createdAt ? Date.parse(r.createdAt) : undefined;
      if (rt.documents.add(r.tenantId, { documentId: r.documentId, title: r.title, text: r.text, owner: r.owner, sensitivity: r.sensitivity as Sensitivity, approved: true, retentionDays: r.retentionDays }, Number.isFinite(at) ? at : undefined)) out.documents++;
    }
  });
  return out;
}
