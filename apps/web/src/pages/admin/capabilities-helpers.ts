/**
 * Pure helpers for the G2-17 capability page and citation chips. No React, no network.
 */
export const CAPABILITY_CLASSES = ['external-network', 'document-read', 'scheduled-run', 'external-write'] as const;
export type CapabilityClassName = (typeof CAPABILITY_CLASSES)[number];

export interface CapabilityInfo { label: string; what: string; risk: string }
export const CAPABILITY_INFO: Record<CapabilityClassName, CapabilityInfo> = {
  'external-network': { label: 'Web research', what: 'Read pages from an approved list of websites and quote them with their address.', risk: 'Web pages are untrusted text. Only the approved domains can be read, and no company data is sent in a search.' },
  'document-read': { label: 'Approved documents', what: 'Answer questions from documents your organisation approved, with the passage shown.', risk: 'Only approved documents with a named owner are searched. If nothing supports an answer, it says so.' },
  'scheduled-run': { label: 'Recurring tasks', what: 'Run a request on a timetable, with an owner, a budget and a run limit.', risk: 'Runs happen without someone watching. They are read-only, pause after repeated failures and stop at their budget.' },
  'external-write': { label: 'Draft actions', what: 'Prepare a report or message for a second person to approve. Nothing is sent.', risk: 'The approval is tied to the exact text. Any edit voids it. Sending stays switched off.' }
};

export interface CapabilitiesSnapshot {
  switches: Record<CapabilityClassName, boolean>;
  audit: Array<{ at: string; tenantId: string; capability: CapabilityClassName; enabled: boolean; actorId: string }>;
  researchDomains: number;
}
export interface ScheduleRow { scheduleId: string; name: string; ownerId: string; status: string; runs: number; maxRuns: number; tokensUsed: number; totalTokens: number; intervalMinutes: number; stopReason?: string }

export interface DocumentRow { documentId: string; title: string; owner: string; sensitivity: string; retentionDays: number; chunks: number }
export interface DocumentDraft { documentId: string; title: string; text: string; owner: string; sensitivity: string; retentionDays: string }
/** same rules as the backend; the backend decides, this only saves a round trip */
export function checkDocumentDraft(d: DocumentDraft): string | null {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(d.documentId)) return 'Document id: 1-64 letters, digits, dot, dash or underscore.';
  if (!d.title.trim()) return 'A title is required.';
  if (!d.text.trim()) return 'The document text is required.';
  if (d.text.length > 100_000) return 'The document is too long (100,000 characters at most).';
  if (!d.owner.trim()) return 'A named owner is required.';
  const n = Number(d.retentionDays);
  if (!Number.isInteger(n) || n < 1 || n > 3650) return 'Retention must be a whole number of days from 1 to 3650.';
  return null;
}
export function parseDomainList(text: string): string[] { return [...new Set(text.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))]; }

export function onCount(s: CapabilitiesSnapshot): number { return CAPABILITY_CLASSES.filter((c) => s.switches[c]).length; }
export function describeState(s: CapabilitiesSnapshot, c: CapabilityClassName): string {
  if (!s.switches[c]) return 'Off';
  if (c === 'external-network' && s.researchDomains === 0) return 'On, but no websites are approved yet';
  return 'On';
}
export function scheduleLine(r: ScheduleRow): string {
  const every = r.intervalMinutes % 1440 === 0 ? `${r.intervalMinutes / 1440} day(s)` : r.intervalMinutes % 60 === 0 ? `${r.intervalMinutes / 60} hour(s)` : `${r.intervalMinutes} min`;
  return `${r.name}: every ${every}, run ${r.runs} of ${r.maxRuns}, ${r.tokensUsed}/${r.totalTokens} tokens`;
}

export interface CitationView { label: string; detail: string; key: string }
/** pulls document and web citations out of an allowlisted tool digest; anything else yields nothing */
export function extractCitations(digest: unknown): CitationView[] {
  if (!digest || typeof digest !== 'object') return [];
  const d = digest as Record<string, unknown>;
  const out: CitationView[] = [];
  const doc = (c: any) => { if (c && typeof c.documentId === 'string' && typeof c.title === 'string') out.push({ key: String(c.chunkId ?? c.documentId), label: c.title, detail: `Document ${c.documentId}, passage ${Number(c.ordinal ?? 0) + 1}` }); };
  if (Array.isArray(d.citations)) d.citations.forEach(doc);
  if (Array.isArray(d.hits)) d.hits.forEach((h: any) => doc(h?.citation));
  const c = d.citation as { url?: unknown } | undefined;
  if (c && typeof c.url === 'string') { try { const u = new URL(c.url); if (u.protocol === 'https:') out.push({ key: c.url, label: u.hostname, detail: c.url }); } catch { /* ignore */ } }
  const seen = new Set<string>();
  return out.filter((x) => (seen.has(x.key) ? false : (seen.add(x.key), true)));
}
