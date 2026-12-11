/** G2-17: validation for the TenantAdmin intake of documents and research domains. Returns an error message, or the cleaned value. */
const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const MAX_DOCUMENT_CHARS = 100_000;
export const MAX_RESEARCH_DOMAINS = 20;

export function validateDocumentInput(d: { documentId?: string; title?: string; text?: string; owner?: string; sensitivity?: string; retentionDays?: number }): string | null {
  if (!d.documentId || !ID_RE.test(d.documentId)) return 'documentId must be 1-64 letters, digits, dot, dash or underscore.';
  if (!d.title || d.title.length > 200) return 'title is required (max 200 characters).';
  if (!d.text || !d.text.trim()) return 'text is required.';
  if (d.text.length > MAX_DOCUMENT_CHARS) return `text is too long (max ${MAX_DOCUMENT_CHARS} characters).`;
  if (!d.owner || !d.owner.trim() || d.owner.length > 100) return 'a named owner is required.';
  if (!['public', 'internal', 'confidential'].includes(d.sensitivity ?? '')) return 'sensitivity must be public, internal or confidential.';
  if (!Number.isInteger(d.retentionDays) || (d.retentionDays as number) < 1 || (d.retentionDays as number) > 3650) return 'retentionDays must be a whole number from 1 to 3650.';
  return null;
}

/** plain host names only: no schemes, paths, ports, wildcards, IP addresses or single-label hosts */
export function parseResearchDomains(raw: readonly string[]): string[] | string {
  if (raw.length > MAX_RESEARCH_DOMAINS) return `at most ${MAX_RESEARCH_DOMAINS} domains.`;
  const out: string[] = [];
  for (const r of raw) {
    const d = String(r).trim().toLowerCase();
    if (!DOMAIN_RE.test(d) || /^\d+(\.\d+)+$/.test(d)) return `"${String(r).slice(0, 60)}" is not a plain domain name (for example example.org).`;
    if (!out.includes(d)) out.push(d);
  }
  return out;
}
