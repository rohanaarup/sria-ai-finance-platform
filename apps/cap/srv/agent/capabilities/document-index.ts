/**
 * G2-17 approved-document index (T17-03, ADR-029). Lexical (BM25) search first; embeddings only if evaluation shows a need.
 * Only APPROVED documents are indexed. Every query is tenant-scoped. Document text is untrusted: returned quotes are neutralised.
 * An answer cites retrieved passages or says no source supports it. The answer is extractive (no model) so it cannot invent.
 */
import { neutralizeUserText } from '../../ai/goal/injection-guard.ts';

export type Sensitivity = 'public' | 'internal' | 'confidential';
export interface DocumentInput { documentId: string; title: string; text: string; owner: string; sensitivity: Sensitivity; approved: boolean; retentionDays: number }
export interface Citation { documentId: string; title: string; chunkId: string; ordinal: number; quote: string }
export interface SearchHit { score: number; citation: Citation }
export type AnswerResult = { answered: true; text: string; citations: Citation[] } | { answered: false; reason: 'NO_SOURCE'; text: string };

const STOP = new Set('a an and are as at be by for from has have in is it its of on or that the this to was were will with what which who how when where why do does did can could should would about into than then there their they them you your we our i not no yes'.split(' '));
/** crude stemmer: drop common suffixes, then keep the first 6 letters (so reimbursed / reimbursement meet). Lexical only; measured in D13. */
export const stem = (t: string): string => {
  let w = t;
  for (const suf of ['ments', 'ment', 'ings', 'ing', 'ies', 'ed', 'es', 's']) if (w.length > suf.length + 3 && w.endsWith(suf)) { w = w.slice(0, -suf.length); break; }
  return w.length > 6 ? w.slice(0, 6) : w;
};
export const tokenize = (s: string): string[] => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => !STOP.has(t) && t.length > 1).map(stem);

interface Chunk { tenantId: string; documentId: string; chunkId: string; ordinal: number; title: string; text: string; terms: Map<string, number>; len: number }
interface DocRecord { input: DocumentInput; tenantId: string; addedAtMs: number }

export function chunkText(text: string, target = 600): string[] {
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = []; let cur = '';
  for (const p of paras.length ? paras : [text.trim()]) {
    if (!p) continue;
    if (cur && (cur + ' ' + p).length > target) { out.push(cur); cur = ''; }
    cur = cur ? cur + ' ' + p : p;
    while (cur.length > target * 2) { out.push(cur.slice(0, target * 2)); cur = cur.slice(target * 2); }
  }
  if (cur) out.push(cur);
  return out;
}

export class DocumentIndex {
  private docs = new Map<string, DocRecord>();
  private chunks: Chunk[] = [];
  private readonly now: () => number;
  constructor(now: () => number = () => Date.now()) { this.now = now; }

  /** returns false (and indexes nothing) for a document that is not approved or has no owner */
  add(tenantId: string, d: DocumentInput, addedAtMs?: number): boolean {
    if (!d.approved || !d.owner.trim() || d.retentionDays <= 0) return false;
    this.remove(tenantId, d.documentId);
    this.docs.set(`${tenantId}\u0000${d.documentId}`, { input: d, tenantId, addedAtMs: addedAtMs ?? this.now() });
    chunkText(d.text).forEach((text, ordinal) => {
      const terms = new Map<string, number>(); const toks = tokenize(text);
      for (const t of toks) terms.set(t, (terms.get(t) ?? 0) + 1);
      this.chunks.push({ tenantId, documentId: d.documentId, chunkId: `${d.documentId}#${ordinal}`, ordinal, title: d.title, text, terms, len: toks.length || 1 });
    });
    return true;
  }
  remove(tenantId: string, documentId: string): void {
    this.docs.delete(`${tenantId}\u0000${documentId}`);
    this.chunks = this.chunks.filter((c) => !(c.tenantId === tenantId && c.documentId === documentId));
  }
  /** retention: drop documents older than their retentionDays */
  purgeExpired(): number {
    let n = 0;
    for (const [k, r] of [...this.docs]) if (this.now() - r.addedAtMs > r.input.retentionDays * 86_400_000) { this.remove(r.tenantId, r.input.documentId); n++; void k; }
    return n;
  }
  /** catalogue view: metadata only, never the text */
  list(tenantId: string): Array<Omit<DocumentInput, 'text'> & { chunks: number }> {
    return [...this.docs.values()].filter((r) => r.tenantId === tenantId).map((r) => {
      const { text: _t, ...meta } = r.input;
      return { ...meta, chunks: this.chunks.filter((c) => c.tenantId === tenantId && c.documentId === r.input.documentId).length };
    });
  }
  count(tenantId: string): number { return this.chunks.filter((c) => c.tenantId === tenantId).length; }

  search(tenantId: string, query: string, k = 5): SearchHit[] {
    const pool = this.chunks.filter((c) => c.tenantId === tenantId); // tenant isolation: other tenants' chunks never enter scoring
    const qs = [...new Set(tokenize(query))];
    if (!pool.length || !qs.length) return [];
    const avg = pool.reduce((s, c) => s + c.len, 0) / pool.length;
    const hits: SearchHit[] = [];
    for (const c of pool) {
      let score = 0;
      for (const t of qs) {
        const tf = c.terms.get(t); if (!tf) continue;
        const df = pool.filter((x) => x.terms.has(t)).length;
        score += Math.log(1 + (pool.length - df + 0.5) / (df + 0.5)) * ((tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * c.len / avg)));
      }
      if (score > 0) hits.push({ score, citation: { documentId: c.documentId, title: c.title, chunkId: c.chunkId, ordinal: c.ordinal, quote: neutralizeUserText(c.text.slice(0, 400)) } });
    }
    return hits.sort((a, b) => b.score - a.score || a.citation.chunkId.localeCompare(b.citation.chunkId)).slice(0, k);
  }

  /** Extractive answer with citations; below the evidence bar it says so instead of guessing. */
  answer(tenantId: string, question: string, minTermCoverage = 0.5): AnswerResult {
    const qs = [...new Set(tokenize(question))];
    const hits = this.search(tenantId, question, 3);
    const covered = hits.length ? qs.filter((t) => hits.some((h) => tokenize(h.citation.quote).includes(t))).length / (qs.length || 1) : 0;
    if (!hits.length || covered < minTermCoverage) return { answered: false, reason: 'NO_SOURCE', text: 'No approved document supports an answer to this question.' };
    const best = hits[0].citation;
    return { answered: true, text: best.quote, citations: hits.filter((h) => h.score >= hits[0].score * 0.5).map((h) => h.citation) };
  }
}
