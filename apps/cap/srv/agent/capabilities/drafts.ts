/**
 * G2-17 draft artefacts with content-bound approval (T17-09, ADR-029).
 * A draft is prepared, never sent. Approval is bound to a SHA-256 of the exact content; any edit voids it.
 * Releasing goes through a sink that is OFF by default and throws. No SAP or external write exists here.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../runtime/idempotency.ts';

export type DraftKind = 'report' | 'message';
export type DraftStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
export interface Draft { draftId: string; tenantId: string; kind: DraftKind; title: string; body: string; requesterId: string; revision: number; contentHash: string; status: DraftStatus; approvedHash?: string; decidedBy?: string }
export class DraftError extends Error {
  readonly code: 'TOO_LARGE' | 'NOT_FOUND' | 'SAME_PERSON' | 'NOT_APPROVED' | 'CONTENT_CHANGED' | 'SINK_DISABLED';
  constructor(code: DraftError['code'], m: string) { super(m); this.name = 'DraftError'; this.code = code; }
}
export const MAX_DRAFT_CHARS = 20_000;
export const hashContent = (kind: DraftKind, title: string, body: string) => createHash('sha256').update(canonicalJson({ kind, title, body })).digest('hex');

/** where an approved draft would go; the default never delivers */
export interface DraftSink { deliver(d: Draft): Promise<void> }
export const DISABLED_SINK: DraftSink = { async deliver() { throw new DraftError('SINK_DISABLED', 'External delivery is switched off.'); } };

export class DraftStore {
  private drafts = new Map<string, Draft>();
  private seq = 0;
  private readonly sink: DraftSink;
  constructor(sink: DraftSink = DISABLED_SINK) { this.sink = sink; }

  create(tenantId: string, kind: DraftKind, title: string, body: string, requesterId: string): Draft {
    if (title.length + body.length > MAX_DRAFT_CHARS) throw new DraftError('TOO_LARGE', 'Draft is too large.');
    const d: Draft = { draftId: `draft-${++this.seq}`, tenantId, kind, title, body, requesterId, revision: 1, contentHash: hashContent(kind, title, body), status: 'PENDING_APPROVAL' };
    this.drafts.set(d.draftId, d); return { ...d };
  }
  private get(tenantId: string, id: string): Draft {
    const d = this.drafts.get(id); if (!d || d.tenantId !== tenantId) throw new DraftError('NOT_FOUND', 'Draft not found.'); return d;
  }
  /** editing changes the hash and voids any approval */
  edit(tenantId: string, id: string, title: string, body: string): Draft {
    const d = this.get(tenantId, id);
    if (title.length + body.length > MAX_DRAFT_CHARS) throw new DraftError('TOO_LARGE', 'Draft is too large.');
    d.title = title; d.body = body; d.revision++; d.contentHash = hashContent(d.kind, title, body); d.status = 'PENDING_APPROVAL'; delete d.approvedHash; delete d.decidedBy;
    return { ...d };
  }
  /** the approver confirms the hash they saw; a different person than the requester is required */
  decide(tenantId: string, id: string, deciderId: string, approve: boolean, seenHash: string): Draft {
    const d = this.get(tenantId, id);
    if (deciderId === d.requesterId) throw new DraftError('SAME_PERSON', 'A different person must decide.');
    if (seenHash !== d.contentHash) throw new DraftError('CONTENT_CHANGED', 'The draft changed after it was shown.');
    d.status = approve ? 'APPROVED' : 'REJECTED'; d.decidedBy = deciderId; if (approve) d.approvedHash = d.contentHash;
    return { ...d };
  }
  /** delivery needs an approval whose hash equals the current content, then the (off by default) sink */
  async release(tenantId: string, id: string): Promise<void> {
    const d = this.get(tenantId, id);
    if (d.status !== 'APPROVED' || d.approvedHash !== hashContent(d.kind, d.title, d.body)) throw new DraftError('NOT_APPROVED', 'No valid approval for this exact content.');
    await this.sink.deliver({ ...d });
  }
  list(tenantId: string): Draft[] { return [...this.drafts.values()].filter((d) => d.tenantId === tenantId).map((d) => ({ ...d })); }
}
