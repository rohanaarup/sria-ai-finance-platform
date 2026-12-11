/**
 * G2-17 governed capability tools (§11 manifests). Registered only when the registry is built with `capabilities: true`.
 * Every tool belongs to a capability class (see capability-switches.ts); the policy decision point denies it while that class is off.
 * Tool output that comes from documents or web pages is untrusted text and is neutralised before it is returned.
 */
import { z } from 'zod';
import type { ToolManifest } from '../manifest.ts';
import type { CapabilityRuntime } from '../../capabilities/runtime.ts';
import { guardedFetch, sanitizeResearchQuery } from '../../capabilities/egress-guard.ts';
import { tokenize } from '../../capabilities/document-index.ts';
import { neutralizeUserText } from '../../../ai/goal/injection-guard.ts';

const ROLES = ['FinanceAnalyst', 'FinanceManager', 'MetricApprover', 'RunApprover', 'TenantAdmin'] as const;
const CitationSchema = z.object({ documentId: z.string(), title: z.string(), chunkId: z.string(), ordinal: z.number(), quote: z.string() });

function base<I, O>(name: string, purpose: string, o: { input: z.ZodType<I>; output: z.ZodType<O>; risk: 'low' | 'medium' | 'high'; approval: 'never' | 'always'; idempotency: 'pure' | 'keyed' | 'unsafe'; dataClass: 'aggregate' | 'sensitive'; timeoutMs: number; digestFields: string[]; auditFields: string[]; failure: string; digest: (x: O) => Record<string, unknown>; execute: ToolManifest<I, O>['execute'] }): ToolManifest<I, O> {
  return {
    name, version: '1.0.0', family: 'platform', priority: 'P2', purpose,
    input: o.input, output: o.output, permissions: [...ROLES], risk: o.risk, approval: o.approval, idempotency: o.idempotency,
    timeoutMs: o.timeoutMs, retry: { max: 0, on: [] }, dataClass: o.dataClass, outputDigest: o.digest, digestFields: o.digestFields,
    audit: { action: `TOOL_${name.toUpperCase()}`, fields: o.auditFields }, failure: { userMessage: o.failure, recoverable: true }, execute: o.execute
  };
}

export function createCapabilityTools(rt: CapabilityRuntime): ToolManifest<any, any>[] {
  const searchIn = z.object({ query: z.string().min(2).max(300), limit: z.number().int().min(1).max(10).optional() }).strict();
  const searchOut = z.object({ hits: z.array(z.object({ score: z.number(), citation: CitationSchema })) });
  const searchDocuments = base('search_documents', 'Search the approved document folder and return cited passages. args: {query, limit?}', {
    input: searchIn, output: searchOut, risk: 'low', approval: 'never', idempotency: 'pure', dataClass: 'sensitive', timeoutMs: 5000,
    digestFields: ['hits'], auditFields: ['query'], failure: 'Unable to search the approved documents.', digest: (o) => ({ hits: o.hits }),
    async execute(i, ctx) { return { hits: rt.documents.search(ctx.organizationId, i.query, i.limit ?? 5) }; }
  });

  const ansIn = z.object({ question: z.string().min(2).max(300) }).strict();
  const ansOut = z.discriminatedUnion('answered', [
    z.object({ answered: z.literal(true), text: z.string(), citations: z.array(CitationSchema) }),
    z.object({ answered: z.literal(false), reason: z.literal('NO_SOURCE'), text: z.string() })
  ]);
  const answerFromDocuments = base('answer_from_documents', 'Answer a question from approved documents with citations, or say no source supports an answer. args: {question}', {
    input: ansIn, output: ansOut, risk: 'low', approval: 'never', idempotency: 'pure', dataClass: 'sensitive', timeoutMs: 5000,
    digestFields: ['answered', 'text', 'citations', 'reason'], auditFields: ['question'], failure: 'Unable to answer from the approved documents.',
    digest: (o) => ({ ...o }), async execute(i, ctx) { return rt.documents.answer(ctx.organizationId, i.question); }
  });

  const resIn = z.object({ url: z.string().url().max(500), question: z.string().min(3).max(300) }).strict();
  const resOut = z.object({ finalUrl: z.string(), truncated: z.boolean(), snippet: z.string(), citation: z.object({ url: z.string() }) });
  const webResearch = base('web_research', 'Read one allowlisted web page and return a cited extract relevant to a question. No tenant data leaves the system. args: {url, question}', {
    input: resIn, output: resOut, risk: 'medium', approval: 'never', idempotency: 'keyed', dataClass: 'aggregate', timeoutMs: 15000,
    digestFields: ['finalUrl', 'truncated', 'snippet', 'citation'], auditFields: ['url'], failure: 'Unable to read the requested page.', digest: (o) => ({ ...o }),
    async execute(i, ctx, signal) {
      sanitizeResearchQuery(i.question, rt.research.forbiddenTerms(ctx.organizationId));
      const page = await guardedFetch(i.url, { allowlist: rt.research.allowlist, fetchImpl: rt.research.fetchImpl, resolve: rt.research.resolve });
      void signal;
      const qs = new Set(tokenize(i.question));
      const sentences = page.text.replace(/<[^>]+>/g, ' ').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 20);
      const best = sentences.map((s) => ({ s, n: tokenize(s).filter((t) => qs.has(t)).length })).sort((a, b) => b.n - a.n)[0];
      const snippet = neutralizeUserText(best && best.n > 0 ? best.s.slice(0, 500) : 'No passage on the page matched the question.');
      return { finalUrl: page.finalUrl, truncated: page.truncated, snippet, citation: { url: page.finalUrl } };
    }
  });

  const schedIn = z.object({ name: z.string().min(1).max(80), goalText: z.string().min(1).max(1000), intervalMinutes: z.number().int().min(15).max(10080), maxRuns: z.number().int().min(1).max(1000), perRunTokens: z.number().int().min(100).max(200000), totalTokens: z.number().int().min(100).max(10000000) }).strict();
  const schedOut = z.object({ scheduleId: z.string(), status: z.string(), nextRunAtMs: z.number() });
  const scheduleTask = base('schedule_task', 'Create a recurring read-only agent task with an owner, a token budget and a run limit. args: {name, goalText, intervalMinutes, maxRuns, perRunTokens, totalTokens}', {
    input: schedIn, output: schedOut, risk: 'medium', approval: 'never', idempotency: 'unsafe', dataClass: 'aggregate', timeoutMs: 5000,
    digestFields: ['scheduleId', 'status', 'nextRunAtMs'], auditFields: ['name', 'intervalMinutes', 'maxRuns'], failure: 'Unable to create the schedule.', digest: (o) => ({ ...o }),
    async execute(i, ctx) { const r = rt.schedules.create({ ...i, tenantId: ctx.organizationId, ownerId: ctx.userId }, ctx.userRoles); return { scheduleId: r.scheduleId, status: r.status, nextRunAtMs: r.nextRunAtMs }; }
  });

  const draftIn = z.object({ title: z.string().min(1).max(200), body: z.string().min(1).max(15000) }).strict();
  const draftOut = z.object({ draftId: z.string(), kind: z.string(), revision: z.number(), contentHash: z.string(), status: z.string() });
  const mkDraft = (name: 'draft_report' | 'draft_message', kind: 'report' | 'message') => base(name, `Prepare a ${kind} draft for approval. Nothing is sent; the approval is bound to this exact content. args: {title, body}`, {
    input: draftIn, output: draftOut, risk: 'high', approval: 'always', idempotency: 'keyed', dataClass: 'sensitive', timeoutMs: 5000,
    digestFields: ['draftId', 'kind', 'revision', 'contentHash', 'status'], auditFields: ['title'], failure: 'Unable to prepare the draft.', digest: (o) => ({ ...o }),
    async execute(i, ctx) { const d = rt.drafts.create(ctx.organizationId, kind, i.title, i.body, ctx.userId); return { draftId: d.draftId, kind: d.kind, revision: d.revision, contentHash: d.contentHash, status: d.status }; }
  });

  return [searchDocuments, answerFromDocuments, webResearch, scheduleTask, mkDraft('draft_report', 'report'), mkDraft('draft_message', 'message')];
}
