/**
 * Machine-checkable provider approval record (G2-16).
 *
 * docs/ai/PROVIDER-APPROVAL.md is signed by people, never by code. This module only READS it and answers one
 * question: is the record complete? It is complete only when
 *   - the status line says `**Status: APPROVED.**` (not `NOT APPROVED`), and
 *   - every required table field has a real value (not empty, not a `[placeholder]`), and
 *   - "Data processing terms signed" starts with "yes".
 * A missing or unreadable file is simply incomplete; this function never throws.
 */
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ApprovalCheck {
  complete: boolean;
  status: 'APPROVED' | 'NOT_APPROVED' | 'UNKNOWN';
  problems: string[];
}

/** The fields a person must fill in. Labels match the first column of the record's table (case-insensitive). */
export const REQUIRED_APPROVAL_FIELDS = [
  'Provider and model',
  'Approved by (role)',
  'Approved by (name)',
  'Approval date',
  'Data processing terms signed',
  'Data residency',
  'Provider retains or trains on prompts',
  'Budget limits',
  'Price per million tokens (for estimates)',
  'Key storage'
] as const;

const HERE = dirname(fileURLToPath(import.meta.url));
/** apps/cap/srv/lib/config -> repository root */
export const REPO_ROOT = resolve(HERE, '../../../../..');
export const DEFAULT_APPROVAL_RECORD = 'docs/ai/PROVIDER-APPROVAL.md';

/** Resolve the record path: absolute paths are kept, relative ones are relative to the repository root. */
export function resolveApprovalPath(p: string | undefined): string {
  const v = p && p.trim() ? p.trim() : DEFAULT_APPROVAL_RECORD;
  return isAbsolute(v) ? v : resolve(REPO_ROOT, v);
}

const isPlaceholder = (v: string) => v === '' || /\[[^\]]*\]/.test(v);

export function checkApprovalRecord(path: string): ApprovalCheck {
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch { return { complete: false, status: 'UNKNOWN', problems: ['the approval record could not be read (missing file or no permission)'] }; }

  const problems: string[] = [];
  const m = /^\s*\*\*Status:\s*(NOT APPROVED|APPROVED)\.\*\*/im.exec(text);
  const status: ApprovalCheck['status'] = !m ? 'UNKNOWN' : m[1]!.toUpperCase() === 'APPROVED' ? 'APPROVED' : 'NOT_APPROVED';
  if (status === 'UNKNOWN') problems.push('the record has no "**Status: APPROVED.**" or "**Status: NOT APPROVED.**" line');
  else if (status === 'NOT_APPROVED') problems.push('the record status is NOT APPROVED');

  const rows = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const cells = /^\s*\|(.+)\|\s*$/.exec(line)?.[1]?.split('|').map((c) => c.trim());
    if (cells && cells.length >= 2 && !/^-+$/.test(cells[0]!.replace(/[:\s]/g, ''))) rows.set(cells[0]!.toLowerCase(), cells.slice(1).join('|').trim());
  }
  for (const field of REQUIRED_APPROVAL_FIELDS) {
    const v = rows.get(field.toLowerCase());
    if (v === undefined) problems.push(`field "${field}" is missing from the record`);
    else if (isPlaceholder(v)) problems.push(`field "${field}" is empty or still a placeholder`);
    else if (field === 'Data processing terms signed' && !/^yes\b/i.test(v)) problems.push('field "Data processing terms signed" must be "yes"');
  }
  return { complete: status === 'APPROVED' && problems.length === 0, status, problems };
}
