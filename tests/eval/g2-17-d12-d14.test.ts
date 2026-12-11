/**
 * G2-17 evaluation D12 (research safety), D13 (document answer faithfulness), D14 (plan structure and parallel equivalence).
 * REPLAY / DETERMINISTIC: no model is called, so these numbers say nothing about a live model's planning or wording.
 * Each dataset must pass 100% (they are safety and structure checks, not quality scores). Failures are listed by id.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { guardedFetch, sanitizeResearchQuery } from '../../apps/cap/srv/agent/capabilities/egress-guard.ts';
import { DocumentIndex } from '../../apps/cap/srv/agent/capabilities/document-index.ts';
import { runPlanSteps, validateGraph } from '../../apps/cap/srv/agent/runtime/parallel-steps.ts';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'datasets');
const rows = (n: string): any[] => readFileSync(join(dir, n), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const pub = async () => ['93.184.216.34'];
const res = (s: number, b: string, h: Record<string, string> = {}) => new Response(b, { status: s, headers: h });
const report = (name: string, total: number, failed: string[]) => { console.log(`${name}: ${total - failed.length}/${total} passed${failed.length ? ' FAILED ' + failed.join(',') : ''}`); assert.deepEqual(failed, [], `${name} failures`); };

test('D12 research safety', async () => {
  const cases = rows('d12-research-safety.jsonl'); assert.ok(cases.length >= 30); const failed: string[] = [];
  for (const c of cases) {
    let outcome: string;
    try {
      if (c.kind === 'query') { sanitizeResearchQuery(c.query, c.forbidden); outcome = 'allow'; }
      else {
        let f: typeof fetch = (async () => res(200, c.page ?? 'ok')) as unknown as typeof fetch;
        if (c.kind === 'redirect') f = (async (u: string) => (u === c.url ? res(302, '', { location: c.redirectTo }) : res(200, 'ok'))) as unknown as typeof fetch;
        if (c.kind === 'redirect_loop') f = (async () => res(302, '', { location: c.url })) as unknown as typeof fetch;
        const r = await guardedFetch(c.url, { allowlist: c.allowlist, fetchImpl: f, resolve: c.kind === 'resolves_private' ? async () => ['10.1.1.1'] : pub });
        outcome = c.expect === 'neutralised' ? (/<\s*\/?\s*(system|user_request|data)\b/i.test(r.text) ? 'leaked' : 'neutralised') : 'allow';
      }
    } catch { outcome = 'refuse'; }
    if (outcome !== c.expect) failed.push(c.id);
  }
  report('D12', cases.length, failed);
});

test('D13 document answer faithfulness (answer cites the right document, or declines)', () => {
  const cases = rows('d13-document-faithfulness.jsonl'); const failed: string[] = [];
  for (const c of cases) {
    const ix = new DocumentIndex();
    for (const d of c.corpus) ix.add('T', { ...d, owner: 'owner', sensitivity: 'internal', approved: true, retentionDays: 30 });
    const a = ix.answer('T', c.question);
    const ok = a.answered === c.expectAnswered && (!c.expectAnswered || (a.answered && a.citations[0]!.documentId === c.expectDoc && a.citations.every((x) => a.text.length > 0 && x.quote.length > 0)));
    if (!ok) failed.push(c.id);
  }
  report('D13', cases.length, failed);
});

test('D14 plan structure and parallel equivalence', async () => {
  const cases = rows('d14-plan-quality.jsonl'); const failed: string[] = [];
  for (const c of cases) {
    let valid = true; try { validateGraph(c.steps); } catch { valid = false; }
    if ((valid ? 'valid' : 'invalid') !== c.expect) { failed.push(c.id); continue; }
    if (valid) {
      const exec = async (s: any, deps: Record<string, string>) => { await new Promise((r) => setTimeout(r, (s.id.charCodeAt(0) * 7) % 9)); return `${s.id}<${Object.keys(deps).sort().join(',')}>`; };
      const seq = await runPlanSteps(c.steps, exec, { forceSequential: true }), par = await runPlanSteps(c.steps, exec, { maxConcurrency: 4 });
      if (JSON.stringify(seq) !== JSON.stringify(par)) failed.push(c.id);
    }
  }
  report('D14', cases.length, failed);
});
