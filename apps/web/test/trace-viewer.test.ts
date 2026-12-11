/** G2-19 trace viewer helpers: every event type is explained; bundled recordings equal the golden-trace fixtures; navigation is clamped. */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVENT_EXPLANATIONS, KNOWN_EVENT_TYPES, explain, moveIndex, stepLabel, systemsUsed, type TraceRecord } from '../src/trace/trace-helpers.ts';

process.env.NODE_ENV = 'test';
const here = dirname(fileURLToPath(import.meta.url));
const bundled = join(here, '../src/trace/traces');
const golden = join(here, '../../../tests/fixtures/traces');

describe('trace viewer', () => {
  it('explains every agent event type with a file, a system and a caption', () => {
    for (const t of KNOWN_EVENT_TYPES) { const x = EVENT_EXPLANATIONS[t]; assert.ok(x && x.caption.length > 20 && x.file.endsWith('.ts') && x.system, t); }
    assert.equal(Object.keys(EVENT_EXPLANATIONS).length, KNOWN_EVENT_TYPES.length, 'no explanation for an event type that does not exist');
  });
  it('bundled recordings are identical to the golden-trace fixtures', () => {
    const files = readdirSync(golden).filter((f) => f.endsWith('.json')).sort();
    assert.equal(files.length, 5);
    assert.deepEqual(readdirSync(bundled).filter((f) => f.endsWith('.json')).sort(), files);
    for (const f of files) assert.deepEqual(JSON.parse(readFileSync(join(bundled, f), 'utf8')), JSON.parse(readFileSync(join(golden, f), 'utf8')), f);
  });
  it('every recorded event has an explanation, and recordings contain no figures', () => {
    for (const f of readdirSync(bundled).filter((x) => x.endsWith('.json'))) {
      const t = JSON.parse(readFileSync(join(bundled, f), 'utf8')) as TraceRecord;
      assert.equal(t.state, 'COMPLETED');
      for (const e of t.events) assert.notEqual(explain(e).caption, 'An event the viewer has no explanation for.', `${f}: ${e.type}`);
      assert.ok(systemsUsed(t).length >= 3);
      assert.ok(!/\d{4,}/.test(JSON.stringify(t.events)), `${f}: events hold no figures`);
    }
  });
  it('labels steps and clamps navigation', () => {
    assert.equal(stepLabel({ type: 'tool.selected', tool: 'compare_entities' }), 'tool.selected (compare_entities)');
    assert.equal(moveIndex(0, -1, 5), 0); assert.equal(moveIndex(4, 1, 5), 4); assert.equal(moveIndex(1, 1, 5), 2); assert.equal(moveIndex(0, 1, 0), 0);
  });
});
