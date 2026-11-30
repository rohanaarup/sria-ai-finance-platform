/**
 * OpenTelemetry-Compatible Tracing Skeleton (G2-05).
 *
 * Emits hierarchical spans: run -> step -> tool | model.
 * Attributes are strictly metadata-only (no financial row figures, secrets, or prompts).
 * Keeps an in-memory ring buffer so tests and Run Inspector diagnostics can assert
 * 100% trace completeness without requiring an external collector in local/mock tiers.
 */
import { randomBytes } from 'node:crypto';

export type SpanKind = 'run' | 'step' | 'tool' | 'model';
export type SpanStatus = 'UNSET' | 'OK' | 'ERROR';

export interface AgentSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  runId: string;
  kind: SpanKind;
  name: string;
  startTimeMs: number;
  endTimeMs?: number;
  status: SpanStatus;
  errorMessage?: string;
  attributes: Record<string, string | number | boolean>;
}

const newTraceId = () => randomBytes(16).toString('hex');
const newSpanId = () => randomBytes(8).toString('hex');

export class AgentTracer {
  private readonly _spansByRun = new Map<string, AgentSpan[]>();
  private readonly _runOrder: string[] = [];
  private readonly _maxRuns: number;

  constructor(maxRuns = 200) {
    this._maxRuns = maxRuns;
  }

  startSpan(params: {
    runId: string;
    traceId?: string;
    parentSpanId?: string;
    kind: SpanKind;
    name: string;
    attributes?: Record<string, string | number | boolean>;
  }): AgentSpan {
    const traceId = params.traceId || this.getTraceId(params.runId) || newTraceId();
    const span: AgentSpan = {
      traceId,
      spanId: newSpanId(),
      ...(params.parentSpanId ? { parentSpanId: params.parentSpanId } : {}),
      runId: params.runId,
      kind: params.kind,
      name: params.name,
      startTimeMs: Date.now(),
      status: 'UNSET',
      attributes: { ...(params.attributes ?? {}) }
    };

    let list = this._spansByRun.get(params.runId);
    if (!list) {
      list = [];
      this._spansByRun.set(params.runId, list);
      this._runOrder.push(params.runId);
      while (this._runOrder.length > this._maxRuns) {
        const old = this._runOrder.shift();
        if (old) this._spansByRun.delete(old);
      }
    }
    list.push(span);
    return span;
  }

  endSpan(span: AgentSpan, status: 'OK' | 'ERROR', errorMessage?: string, extraAttrs?: Record<string, string | number | boolean>): void {
    span.endTimeMs = Date.now();
    span.status = status;
    if (errorMessage) span.errorMessage = errorMessage.slice(0, 300);
    if (extraAttrs) Object.assign(span.attributes, extraAttrs);
  }

  getTraceId(runId: string): string | undefined {
    return this._spansByRun.get(runId)?.[0]?.traceId;
  }

  getSpans(runId: string): AgentSpan[] {
    return [...(this._spansByRun.get(runId) ?? [])];
  }

  /**
   * Verifies that a run produced a complete, closed span hierarchy:
   * - Exactly 1 root `run` span with no parentSpanId
   * - Every child span references an existing spanId in the same traceId
   * - Every span has endTimeMs >= startTimeMs and status !== 'UNSET'
   */
  isTraceComplete(runId: string): { complete: boolean; reasons: string[] } {
    const spans = this._spansByRun.get(runId) ?? [];
    const reasons: string[] = [];
    if (spans.length === 0) {
      return { complete: false, reasons: ['no spans recorded for run'] };
    }
    const roots = spans.filter((s) => s.kind === 'run' && !s.parentSpanId);
    if (roots.length !== 1) reasons.push(`expected 1 root run span, got ${roots.length}`);
    const ids = new Set(spans.map((s) => s.spanId));
    const traceId = roots[0]?.traceId ?? spans[0]!.traceId;
    for (const s of spans) {
      if (s.traceId !== traceId) reasons.push(`span ${s.name} has mismatched traceId`);
      if (s.parentSpanId && !ids.has(s.parentSpanId)) reasons.push(`span ${s.name} has missing parentSpanId`);
      if (s.endTimeMs === undefined) reasons.push(`span ${s.name} was never ended`);
      if (s.status === 'UNSET') reasons.push(`span ${s.name} status is UNSET`);
    }
    return { complete: reasons.length === 0, reasons };
  }

  clear(): void {
    this._spansByRun.clear();
    this._runOrder.length = 0;
  }
}

let sharedTracer: AgentTracer | null = null;
export function getAgentTracer(): AgentTracer {
  return (sharedTracer ??= new AgentTracer());
}
export function resetAgentTracer(): void {
  sharedTracer = new AgentTracer();
}

