/** G2-19: HOW-THE-AGENT-RUNS.md must list exactly the run states and tools that exist in the code, and name only files that exist. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunStateEnum } from '@sria/contracts';
import { createGovernedToolRegistry } from '../../apps/cap/srv/agent/tools/index.ts';
import { createCapabilityRuntime } from '../../apps/cap/srv/agent/capabilities/runtime.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const doc = readFileSync(join(root, 'docs/learning/HOW-THE-AGENT-RUNS.md'), 'utf8');
const section = (name: string) => {
  const m = doc.match(new RegExp(`<!-- ${name}:start -->([\\s\\S]*?)<!-- ${name}:end -->`));
  assert.ok(m, `missing section ${name}`);
  return [...m[1].matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map((x) => x[1]);
};

test('run states in the explainer equal the code', () => assert.deepEqual([...section('states')].sort(), [...RunStateEnum.options].sort()));
test('tools in the explainer equal the registered tools', () => {
  const base = createGovernedToolRegistry().listManifests().map((m) => m.name);
  assert.deepEqual([...section('tools')].sort(), [...base].sort());
  const all = createGovernedToolRegistry({ capabilities: createCapabilityRuntime() }).listManifests().map((m) => m.name);
  assert.deepEqual([...section('capability-tools')].sort(), all.filter((n) => !base.includes(n)).sort());
});
test('every source file the explainer names exists', () => {
  const named = [...new Set([...doc.matchAll(/`((?:apps|srv|runtime|composer|events|planner|policy|approvals|context|tools|packages)[\w./-]*\.(?:ts|tsx))`/g)].map((m) => m[1]))];
  assert.ok(named.length >= 8);
  const roots = ['', 'apps/cap/', 'apps/cap/srv/', 'apps/cap/srv/agent/', 'apps/cap/srv/agent/runtime/', 'apps/cap/srv/agent/composer/', 'apps/cap/srv/agent/events/', 'apps/cap/srv/agent/planner/', 'apps/cap/srv/agent/policy/', 'apps/cap/srv/ai/goal/', 'apps/cap/srv/lib/auth/', 'apps/web/src/hooks/'];
  const missing = named.filter((f) => !roots.some((r) => existsSync(join(root, r + f))));
  assert.deepEqual(missing, []);
});
