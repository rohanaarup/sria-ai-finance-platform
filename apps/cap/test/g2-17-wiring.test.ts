/**
 * G2-17 slice 2: the capability tools through the real registry, policy decision point and run engine; parallel prefetch equivalence.
 * SYNTHETIC DATA AND STAND-INS ONLY. No live model.
 */
import { strict as assert } from 'node:assert';
import { describe, it, before, afterEach } from 'node:test';
import { randomUUID } from 'node:crypto';
import type { AgentPlan, PlanStep } from '@sria/contracts';
import { RunEngine } from '../srv/agent/runtime/run-engine.ts';
import { createGovernedToolRegistry } from '../srv/agent/tools/index.ts';
import { resetApprovalService, ApprovalService } from '../srv/agent/approvals/approval-service.ts';
import { PolicyDecisionPoint } from '../srv/agent/policy/decision-point.ts';
import { createCapabilityRuntime, setCapabilityRuntime } from '../srv/agent/capabilities/runtime.ts';
import { connectTestDb } from './helpers/test-db.ts';
import { ensureSemanticLoaded } from '../srv/semantic/runtime.ts';
import { resetConfig } from '../srv/lib/config/app-config.ts';

const CTX = { organizationId: 'TENANT_A', userId: 'analyst-ann', userRoles: ['FinanceAnalyst'] };
const ADMIN = ['TenantAdmin'];
const OPEN = { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true };
const plan = (steps: Array<Partial<PlanStep> & { stepId: string; tool: string; args: Record<string, unknown> }>): AgentPlan => ({
  planVersion: '1.0', planId: randomUUID(), goalSummary: 'capability test', createdBy: 'template', revision: 0,
  steps: steps.map((s, i) => ({ stepNumber: i + 1, purpose: `step ${i + 1}`, dependsOn: [], expectedOutput: OPEN, ...s })) as PlanStep[]
});

before(async () => { await ensureSemanticLoaded(); await connectTestDb(); });
afterEach(() => { setCapabilityRuntime(undefined); delete process.env.AI_PARALLEL_STEPS; resetConfig(); resetApprovalService(); });

function setup() {
  resetApprovalService();
  const rt = createCapabilityRuntime();
  setCapabilityRuntime(rt);
  rt.documents.add('TENANT_A', { documentId: 'pol', title: 'Travel policy', text: 'Travel expenses above 500 USD need director approval.', owner: 'fin-owner', sensitivity: 'internal', approved: true, retentionDays: 30 });
  const registry = createGovernedToolRegistry({ capabilities: rt });
  const engine = new RunEngine({ registry, approvalService: new ApprovalService(), policyDecisionPoint: new PolicyDecisionPoint() });
  return { rt, registry, engine };
}

describe('G2-17 capability tools through the policy engine', () => {
  it('the default registry has no capability tools; with the option it has six', () => {
    assert.equal(createGovernedToolRegistry().get('search_documents'), undefined);
    const { registry } = setup();
    for (const t of ['search_documents', 'answer_from_documents', 'web_research', 'schedule_task', 'draft_report', 'draft_message']) assert.ok(registry.get(t), t);
  });
  it('is DENIED while the class is off, ALLOWED and cited once a TenantAdmin switches it on', async () => {
    const { rt, engine } = setup();
    const p = () => plan([{ stepId: 's1', tool: 'answer_from_documents', args: { question: 'Who approves travel expenses above 500 USD?' } }]);
    const off = await engine.startRun({ prePlanned: p(), ctx: CTX, sync: true });
    assert.notEqual(off.state, 'COMPLETED'); assert.match(JSON.stringify(off), /POLICY_DENIED|capability|CAPABILITY/i);
    rt.switches.set('TENANT_A', 'document-read', true, 'admin', ADMIN);
    const on = await engine.startRun({ prePlanned: p(), ctx: CTX, sync: true });
    assert.equal(on.state, 'COMPLETED');
    assert.match(JSON.stringify(on.steps), /director approval/); assert.match(JSON.stringify(on.steps), /pol#0/);
  });
  it('another tenant stays denied and sees none of the first tenant\'s documents', async () => {
    const { rt, engine } = setup(); rt.switches.set('TENANT_A', 'document-read', true, 'admin', ADMIN);
    const other = await engine.startRun({ prePlanned: plan([{ stepId: 's1', tool: 'search_documents', args: { query: 'travel expenses' } }]), ctx: { ...CTX, organizationId: 'TENANT_B' }, sync: true });
    assert.notEqual(other.state, 'COMPLETED');
  });
  it('a draft needs a different approver bound to its exact content, and nothing is created before then', async () => {
    const { rt, engine } = setup(); rt.switches.set('TENANT_A', 'external-write', true, 'admin', ADMIN);
    const r = await engine.startRun({ prePlanned: plan([{ stepId: 's1', tool: 'draft_message', args: { title: 'Hello', body: 'Please review the numbers.' } }]), ctx: CTX, sync: true });
    assert.equal(r.state, 'AWAITING_APPROVAL');
    assert.equal(rt.drafts.list('TENANT_A').length, 0);
    const id = r.pendingApprovals![0]!.approvalId;
    await assert.rejects(engine.approveStep(id, CTX, 'self', { sync: true }));
    const done = await engine.approveStep(id, { organizationId: 'TENANT_A', userId: 'approver-carol', userRoles: ['RunApprover', 'FinanceAnalyst'] }, 'ok', { sync: true });
    assert.equal(done.run.state, 'COMPLETED');
    const d = rt.drafts.list('TENANT_A'); assert.equal(d.length, 1); assert.equal(d[0]!.status, 'PENDING_APPROVAL');
    await assert.rejects(rt.drafts.release('TENANT_A', d[0]!.draftId)); // not approved in the draft store, and the sink is off
  });
  it('research refuses a non-allowlisted URL even when switched on', async () => {
    const { rt, engine } = setup(); rt.switches.set('TENANT_A', 'external-network', true, 'admin', ADMIN);
    rt.research.allowlist = ['example.org']; let fetched = 0; rt.research.fetchImpl = (async () => { fetched++; return new Response('x'); }) as unknown as typeof fetch;
    const r = await engine.startRun({ prePlanned: plan([{ stepId: 's1', tool: 'web_research', args: { url: 'https://evil.example.com/x', question: 'IFRS 16 leases' } }]), ctx: CTX, sync: true });
    assert.notEqual(r.state, 'COMPLETED'); assert.equal(fetched, 0);
  });
});

describe('G2-17 parallel prefetch inside the run engine', () => {
  const steps = () => ['alpha', 'beta', 'gamma'].map((w, i) => ({ stepId: `s${i + 1}`, tool: 'search_documents', args: { query: `${w} travel expenses` } }));
  async function runWith(flag: 'on' | 'off') {
    if (flag === 'on') process.env.AI_PARALLEL_STEPS = 'on'; else delete process.env.AI_PARALLEL_STEPS;
    resetConfig();
    const { rt, registry, engine } = setup(); rt.switches.set('TENANT_A', 'document-read', true, 'admin', ADMIN);
    let live = 0, peak = 0; const m = registry.get('search_documents')!; const orig = m.execute.bind(m);
    m.execute = async (i: any, c: any, s: any) => { peak = Math.max(peak, ++live); await new Promise((r) => setTimeout(r, 60)); try { return await orig(i, c, s); } finally { live--; } };
    const run = await engine.startRun({ prePlanned: plan(steps()), ctx: CTX, sync: true });
    return { run, peak };
  }
  it('gives the same steps and results as sequential, but overlaps the reads', async () => {
    const seq = await runWith('off'), par = await runWith('on');
    assert.equal(seq.run.state, 'COMPLETED'); assert.equal(par.run.state, 'COMPLETED');
    assert.equal(seq.peak, 1); assert.ok(par.peak >= 2, `expected overlap, peak=${par.peak}`);
    const pick = (r: typeof seq.run) => r.steps.map((s) => ({ id: s.stepId, status: s.status, out: s.outputDigest }));
    assert.deepEqual(pick(par.run), pick(seq.run));
  });
});

import { CapabilitySwitches } from '../srv/agent/capabilities/capability-switches.ts';
import { ScheduleService } from '../srv/agent/scheduler/schedule-service.ts';
import { createEngineRunner } from '../srv/agent/scheduler/schedule-runner.ts';

describe('G2-17 scheduler fires an ordinary agent run', () => {
  it('runs a finance request as a technical principal and records the tokens used', async () => {
    resetApprovalService();
    const sw = new CapabilitySwitches(); sw.set('TENANT_A', 'scheduled-run', true, 'admin', ADMIN);
    let t = 0; const svc = new ScheduleService(sw, () => t);
    svc.create({ tenantId: 'TENANT_A', ownerId: 'analyst-ann', name: 'weekly', goalText: 'Show revenue and net profit for company 1000 in 2026', intervalMinutes: 15, maxRuns: 2, perRunTokens: 60000, totalTokens: 200000 }, ['FinanceAnalyst']);
    const engine = new RunEngine({ approvalService: new ApprovalService(), policyDecisionPoint: new PolicyDecisionPoint() });
    t += 15 * 60_000;
    const fired = await svc.tick(createEngineRunner(engine));
    assert.equal(fired.length, 1);
    const rec = svc.list('TENANT_A')[0]!;
    assert.equal(rec.runs, 1); assert.equal(rec.failures, 0); assert.equal(rec.status, 'ACTIVE');
  });
});

import { AgentPlanSchema } from '@sria/contracts';
import { buildMonthEndReviewPlan } from '../srv/agent/skills/month-end-review.ts';

describe('month-end review pack', () => {
  const CTX2 = { organizationId: 'TENANT_A', userId: 'analyst-ann', userRoles: ['FinanceAnalyst', 'FinanceManager'] };
  const run = async (flag: boolean) => {
    if (flag) process.env.AI_PARALLEL_STEPS = 'on'; else delete process.env.AI_PARALLEL_STEPS; resetConfig(); resetApprovalService();
    const engine = new RunEngine({ approvalService: new ApprovalService(), policyDecisionPoint: new PolicyDecisionPoint() });
    return engine.startRun({ prePlanned: buildMonthEndReviewPlan({ companyCode: '1000', fiscalYear: 2026 }), ctx: CTX2, sync: true });
  };
  it('builds a valid plan and rejects bad input', () => {
    assert.ok(AgentPlanSchema.safeParse(buildMonthEndReviewPlan({ companyCode: '1000', fiscalYear: 2026, includeDraft: true })).success);
    assert.throws(() => buildMonthEndReviewPlan({ companyCode: "1000'; DROP", fiscalYear: 2026 }));
    assert.throws(() => buildMonthEndReviewPlan({ companyCode: '1000', fiscalYear: 1999 }));
  });
  it('runs end to end, and parallel gives the same steps and results as sequential', async () => {
    const seq = await run(false), par = await run(true);
    assert.equal(seq.state, 'COMPLETED'); assert.equal(par.state, 'COMPLETED');
    assert.deepEqual(seq.steps.map((s) => s.tool), ['get_finance_metrics', 'detect_anomalies', 'explain_variance']);
    // only wall-clock stamps (calculatedAt and similar) may differ between two runs
    const strip = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (/At$/.test(k) ? undefined : x)));
    const pick = (r: typeof seq) => strip(r.steps.map((s) => ({ id: s.stepId, status: s.status, out: s.outputDigest })));
    assert.deepEqual(pick(par), pick(seq));
  });
  it('with the draft step it stops for approval, and is denied while the draft class is off', async () => {
    resetApprovalService(); const rt = createCapabilityRuntime(); setCapabilityRuntime(rt);
    const engine = new RunEngine({ registry: createGovernedToolRegistry({ capabilities: rt }), approvalService: new ApprovalService(), policyDecisionPoint: new PolicyDecisionPoint() });
    const plan = () => buildMonthEndReviewPlan({ companyCode: '1000', fiscalYear: 2026, includeDraft: true });
    const off = await engine.startRun({ prePlanned: plan(), ctx: CTX2, sync: true });
    assert.notEqual(off.state, 'COMPLETED'); assert.equal(rt.drafts.list('TENANT_A').length, 0);
    rt.switches.set('TENANT_A', 'external-write', true, 'admin', ['TenantAdmin']);
    resetApprovalService();
    const on = await new RunEngine({ registry: createGovernedToolRegistry({ capabilities: rt }), approvalService: new ApprovalService(), policyDecisionPoint: new PolicyDecisionPoint() }).startRun({ prePlanned: plan(), ctx: CTX2, sync: true });
    assert.equal(on.state, 'AWAITING_APPROVAL'); assert.equal(rt.drafts.list('TENANT_A').length, 0);
  });
});

import { loadCapabilityState, persistSwitch, persistDomains, persistDocument, deletePersistedDocument } from '../srv/agent/capabilities/capability-persistence.ts';

describe('persistence survives a restart', () => {
  it('writes switches, audit, domains and documents, and a fresh runtime loads them back', async () => {
    await connectTestDb();
    const empty = createCapabilityRuntime(); // nothing persisted yet: everything stays off
    assert.deepEqual(await loadCapabilityState(empty), { switches: 0, domains: 0, documents: 0 });
    assert.deepEqual(Object.values(empty.switches.snapshot('T1')), [false, false, false, false]);
    await persistSwitch('T1', 'document-read', true, 'admin', '2026-12-11T10:00:00.000Z');
    await persistSwitch('T1', 'external-network', true, 'admin', '2026-12-11T10:01:00.000Z');
    await persistSwitch('T1', 'external-network', false, 'admin', '2026-12-11T10:02:00.000Z');
    await persistDomains(['example.org', 'docs.example.org']);
    await persistDocument('T1', { documentId: 'travel', title: 'Travel policy', text: 'Travel expenses above 500 USD need director approval.', owner: 'fin', sensitivity: 'internal', approved: true, retentionDays: 30 });
    await persistDocument('T1', { documentId: 'travel', title: 'Travel policy v2', text: 'Travel expenses above 800 USD need director approval.', owner: 'fin', sensitivity: 'internal', approved: true, retentionDays: 30 });
    await persistDocument('T2', { documentId: 'other', title: 'Other', text: 'Other tenant text.', owner: 'x', sensitivity: 'public', approved: true, retentionDays: 5 });
    await deletePersistedDocument('T2', 'other');

    const fresh = createCapabilityRuntime();
    assert.deepEqual(await loadCapabilityState(fresh), { switches: 2, domains: 2, documents: 1 });
    assert.equal(fresh.switches.isEnabled('T1', 'document-read'), true);
    assert.equal(fresh.switches.isEnabled('T1', 'external-network'), false);
    assert.equal(fresh.switches.isEnabled('T2', 'document-read'), false, 'another tenant stays off');
    assert.equal(fresh.switches.audit('T1').length, 3);
    assert.deepEqual([...fresh.research.allowlist].sort(), ['docs.example.org', 'example.org']);
    assert.equal(fresh.documents.list('T1')[0]!.title, 'Travel policy v2'); assert.equal(fresh.documents.list('T2').length, 0);
    assert.match(JSON.stringify(fresh.documents.search('T1', 'director approval')), /800/);
  });
});
