/**
 * Test helper (G2-16): writes a TEMPORARY approval record so tests can exercise the live-provider gate without touching
 * docs/ai/PROVIDER-APPROVAL.md. The fields hold obviously fake test values. Nothing here approves a real provider.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function approvalRecordText(opts: { approved?: boolean; omit?: string[]; override?: Record<string, string> } = {}): string {
  const rows: Record<string, string> = {
    'Provider and model': 'test stand-in server (not a real provider)',
    'Approved by (role)': 'Test fixture role',
    'Approved by (name)': 'Test Fixture Person',
    'Approval date': '2000-01-01',
    'Data processing terms signed': 'yes (test fixture)',
    'Data residency': 'local test machine',
    'Provider retains or trains on prompts': 'no (test fixture)',
    'Data sent': 'Redacted request text only.',
    'Budget limits': '20000 tokens per run (test fixture)',
    'Price per million tokens (for estimates)': '1 / 2 (test fixture)',
    'Key storage': 'test temp directory',
    ...(opts.override ?? {})
  };
  for (const k of opts.omit ?? []) delete rows[k];
  return [
    '# Test approval record', '',
    opts.approved === false ? '**Status: NOT APPROVED.** test fixture' : '**Status: APPROVED.** test fixture', '',
    '| Item | Value |', '|---|---|',
    ...Object.entries(rows).map(([k, v]) => `| ${k} | ${v} |`), ''
  ].join('\n');
}

/** Writes a record into a fresh temp directory and returns its path (the caller removes the directory if it cares). */
export function writeApprovalRecord(opts: Parameters<typeof approvalRecordText>[0] = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'sria-approval-'));
  const p = join(dir, 'PROVIDER-APPROVAL.md');
  writeFileSync(p, approvalRecordText(opts));
  return p;
}
