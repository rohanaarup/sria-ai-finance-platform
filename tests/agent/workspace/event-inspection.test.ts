/**
 * G2-09.2, G2-09.4 & G2-09.5 — Event Stream Chain-of-Thought Inspection & Production Bundle Verification.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import cds from '@sap/cds';
import { RunEngine } from '../../../apps/cap/srv/agent/runtime/run-engine.ts';
import { RunEventBus } from '../../../apps/cap/srv/agent/events/event-bus.ts';
import {
  projectEventForVisibility,
  projectRunViewForVisibility,
  scanForChainOfThought
} from '../../../apps/cap/srv/agent/visibility.ts';
import { connectTestDb } from '../../../apps/cap/test/helpers/test-db.ts';
import { ensureSemanticLoaded } from '../../../apps/cap/srv/semantic/runtime.ts';

describe('G2-09.2, G2-09.4 & G2-09.5 — Event Inspection, CoT Exclusion & Production Bundle Check', () => {
  it('G2-09.5: AgentRuns, AgentSteps, and AgentEvents contain zero chain-of-thought across storage and projections', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();

    const eventBus = new RunEventBus();
    const engine = new RunEngine({ eventBus });

    const run = await engine.startRun({
      prompt: 'Compare revenue for company 1000 vs 2000 in FY 2026',
      ctx: { organizationId: 'TENANT_A', userId: 'alice', userRoles: ['FinanceAnalyst'] },
      sync: true
    });
    assert.equal(run.state, 'COMPLETED');

    const dbEvents = await (cds.db as any).run(
      SELECT.from('sria.finance.AgentEvents').where({ run_ID: run.runId })
    );
    const dbSteps = await (cds.db as any).run(
      SELECT.from('sria.finance.AgentSteps').where({ run_ID: run.runId })
    );

    assert.ok(dbEvents.length >= 6);
    for (const row of dbEvents) {
      const payload = row.payloadJson ? JSON.parse(row.payloadJson) : {};
      assert.deepEqual(scanForChainOfThought(row), [], 'DB AgentEvent row leaked forbidden reasoning key');
      assert.deepEqual(scanForChainOfThought(payload), [], 'DB AgentEvent payload leaked forbidden key');
      assert.ok(typeof row.summary === 'string' && row.summary.length > 0);
    }
    assert.deepEqual(scanForChainOfThought(dbSteps), []);

    // Verify visibility projections strip sensitive diagnostics below `admin`
    const userRun = projectRunViewForVisibility(run, 'user');
    const detailsRun = projectRunViewForVisibility(run, 'details');
    const adminRun = projectRunViewForVisibility(run, 'admin');

    assert.equal(userRun.traceId, null);
    assert.equal(detailsRun.traceId, null);
    assert.ok(adminRun.traceId && adminRun.traceId.length > 0);
    assert.equal(userRun.policyDecisions, undefined);
    assert.ok(detailsRun.policyDecisions && detailsRun.policyDecisions.length > 0);

    // Explicitly verify CoT detector catches synthetic attack
    assert.ok(scanForChainOfThought({ nested: { chainOfThought: 'secret' } }).length > 0);
    assert.ok(scanForChainOfThought({ steps: [{ internalMonologue: 'leak' }] }).length > 0);

    // Event projection drops admin events below admin and strips tool args below details
    const rawEvents = await eventBus.getEvents(run.runId, { tenantId: 'TENANT_A', maxVisibility: 'admin' });
    const adminOnly = rawEvents.filter((e) => e.visibility === 'admin');
    assert.ok(adminOnly.length >= 1, 'Expected >=1 admin telemetry event per completed run');
    for (const ev of adminOnly) {
      assert.equal(projectEventForVisibility(ev, 'user'), null);
      assert.equal(projectEventForVisibility(ev, 'details'), null);
      assert.ok(projectEventForVisibility(ev, 'admin'));
    }
  });

  it('G2-09.2: production web dist bundle has zero client-side fallback classification or mock calculation flags active', () => {
    const distAssetsDir = resolve(process.cwd(), 'apps/web/dist/assets');
    if (!statSync(distAssetsDir, { throwIfNoEntry: false })) {
      assert.fail('Expected apps/web/dist/assets to exist (run vite build first).');
    }
    const jsFiles = readdirSync(distAssetsDir).filter((f) => f.endsWith('.js'));
    assert.ok(jsFiles.length >= 1);
    const bundleContent = jsFiles
      .map((f) => readFileSync(resolve(distAssetsDir, f), 'utf8'))
      .join('\n');

    // No retired processFollowUp client classifier in the bundle
    assert.equal(
      bundleContent.includes('processFollowUp'),
      false,
      'Production bundle must not contain retired client processFollowUp classifier'
    );
    // AGENT SRIA workspace label is bundled
    assert.ok(
      bundleContent.includes('AGENT SRIA'),
      'Production bundle must contain consolidated AGENT SRIA workspace strings'
    );
  });
});

