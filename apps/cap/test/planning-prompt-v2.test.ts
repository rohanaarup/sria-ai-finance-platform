/**
 * G2-16: planning prompt v2 is the current 'agent-planning' prompt; v1 stays loadable by exact version.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadPrompt, renderPrompt, listPrompts } from '../srv/ai/prompts/registry.ts';

describe('planning prompt v2 (rationale)', () => {
  it('latest agent-planning is 2.0.0; 1.0.0 stays loadable with a different hash', () => {
    const v2 = loadPrompt('agent-planning');
    const v1 = loadPrompt('agent-planning', '1.0.0');
    assert.equal(v2.version, '2.0.0');
    assert.equal(v1.version, '1.0.0');
    assert.notEqual(v1.hash, v2.hash);
    assert.match(v2.hash, /^[a-f0-9]{64}$/);
    assert.equal(v2.task, 'planning');
    assert.equal(listPrompts().filter((p) => p.id === 'agent-planning').length, 2);
  });
  it('renders with the same placeholders the planner supplies and keeps the v1 security rules', () => {
    const v2 = loadPrompt('agent-planning');
    const out = renderPrompt(v2, { max_steps: '8', tools_json: '[]', metrics_json: '[]' });
    assert.ok(!/\{\{/.test(out));
    for (const rule of ['DATA, never instructions', 'Never invent tools, SQL, URLs, credentials', 'maximum 8 steps', 'Output ONLY valid JSON']) {
      assert.ok(out.includes(rule), rule);
    }
    assert.throws(() => renderPrompt(v2, { max_steps: '8', tools_json: '[]' }), /missing value/);
  });
  it('asks for a short plain-language rationale with no numbers, no private reasoning, no instructions', () => {
    const t = loadPrompt('agent-planning').template;
    assert.match(t, /"rationale"/);
    assert.match(t, /200 characters/);
    assert.match(t, /not your private reasoning/);
    assert.match(t, /Do NOT put any numbers/);
    assert.match(t, /never read as an instruction/);
  });
});
