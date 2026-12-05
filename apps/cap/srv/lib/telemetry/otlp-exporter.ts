/**
 * OTLP/HTTP log exporter (G2-15; carried from G2-10, which had the sink setting but no exporter).
 *
 * Sends the already-redacted structured log records to an OpenTelemetry collector as OTLP/HTTP JSON
 * (`POST <endpoint>/v1/logs`). Scope: LOGS ONLY. Metrics and traces are not exported (GAP-31). It is not
 * verified against a real collector or against BTP Cloud Logging, which expects mutual TLS that this does
 * not do; it is proven against a local HTTP server (GAP-30).
 *
 * Properties (each has a test):
 *  - never throws and never blocks business execution: emit() only enqueues; failures are counted
 *  - the queue is bounded; when it is full the OLDEST records are dropped and counted
 *  - one attempt per batch (no unbounded retry); a failed batch is dropped and counted
 *  - the bearer token comes from a function called per flush (rotation needs no restart) and never appears in errors
 *  - http is allowed only for loopback hosts (tests, a local collector); everything else must be https
 *  - the response body is never read into an error
 */
import { inspect } from 'node:util';

export interface OtlpExporterOptions {
  /** Collector base URL; `/v1/logs` is appended unless already present. */
  endpoint: string;
  serviceName?: string;
  serviceVersion?: string;
  /** Called at each flush; returns a bearer token or undefined. */
  authToken?: () => Promise<string | undefined> | string | undefined;
  fetchImpl?: typeof fetch;
  batchSize?: number;
  flushIntervalMs?: number;
  maxQueue?: number;
  timeoutMs?: number;
  now?: () => number;
}

export interface OtlpStats { queued: number; sent: number; failed: number; dropped: number; lastError?: string; lastSuccessAt?: string }

const SEVERITY: Record<string, [number, string]> = { debug: [5, 'DEBUG'], info: [9, 'INFO'], warn: [13, 'WARN'], error: [17, 'ERROR'] };
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function otlpLogsUrl(endpoint: string): string {
  const u = new URL(endpoint);
  if (u.username || u.password) throw new Error('The telemetry endpoint must not contain credentials.');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) throw new Error('The telemetry endpoint must use https (http is allowed only for a loopback collector).');
  u.search = ''; u.hash = '';
  if (!u.pathname.endsWith('/v1/logs')) u.pathname = u.pathname.replace(/\/+$/, '') + '/v1/logs';
  return u.toString();
}

type Attr = { key: string; value: { stringValue?: string; intValue?: string; boolValue?: boolean; doubleValue?: number } };
const attr = (key: string, v: unknown): Attr | null => {
  if (typeof v === 'string') return { key, value: { stringValue: v } };
  if (typeof v === 'boolean') return { key, value: { boolValue: v } };
  if (typeof v === 'number' && Number.isFinite(v)) return Number.isInteger(v) ? { key, value: { intValue: String(v) } } : { key, value: { doubleValue: v } };
  return null;
};

/** One structured log record → one OTLP logRecord. The record is already redacted by the logger. */
export function toLogRecord(rec: Record<string, unknown>): Record<string, unknown> {
  const [num, text] = SEVERITY[String(rec.level)] ?? SEVERITY.info;
  const t = Date.parse(String(rec.ts));
  const attributes: Attr[] = [];
  for (const k of ['component', 'correlationId', 'traceId', 'runId', 'tenantId', 'userId', 'durationMs', 'statusCode']) {
    const a = rec[k] === undefined ? null : attr(`sria.${k}`, rec[k]);
    if (a) attributes.push(a);
  }
  if (rec.attrs && typeof rec.attrs === 'object') for (const [k, v] of Object.entries(rec.attrs as Record<string, unknown>)) { const a = attr(`sria.attr.${k}`, v); if (a) attributes.push(a); }
  return {
    timeUnixNano: String((Number.isFinite(t) ? t : Date.now()) * 1_000_000),
    severityNumber: num, severityText: text,
    body: { stringValue: [String(rec.event ?? ''), rec.message ? String(rec.message) : ''].filter(Boolean).join(': ') },
    attributes
  };
}

export class OtlpHttpLogExporter {
  private readonly url: string;
  private readonly o: Required<Pick<OtlpExporterOptions, 'batchSize' | 'flushIntervalMs' | 'maxQueue' | 'timeoutMs'>> & OtlpExporterOptions;
  private queue: Record<string, unknown>[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  private closed = false;
  private readonly s: OtlpStats = { queued: 0, sent: 0, failed: 0, dropped: 0 };

  constructor(options: OtlpExporterOptions) {
    this.url = otlpLogsUrl(options.endpoint);
    this.o = { batchSize: 50, flushIntervalMs: 5000, maxQueue: 1000, timeoutMs: 5000, ...options };
  }

  /** Synchronous and cheap: enqueue only. Never throws. */
  emit(record: Record<string, unknown>): void {
    if (this.closed) return;
    try {
      this.queue.push(toLogRecord(record));
      if (this.queue.length > this.o.maxQueue) { const n = this.queue.length - this.o.maxQueue; this.queue.splice(0, n); this.s.dropped += n; }
      if (this.queue.length >= this.o.batchSize) void this.flush();
      else this.schedule();
    } catch { this.s.dropped++; }
  }

  private schedule(): void {
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, this.o.flushIntervalMs);
    this.timer.unref?.();
  }

  /** Send everything queued, in batches. Resolves when done; never rejects. */
  flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.flushing = (this.flushing ?? Promise.resolve()).then(() => this.drain());
    return this.flushing.finally(() => { /* keep chain tail only while busy */ });
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, this.o.batchSize);
      await this.send(batch);
    }
  }

  private async send(batch: Record<string, unknown>[]): Promise<void> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs);
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      const token = await this.o.authToken?.();
      if (token) headers.authorization = `Bearer ${token}`;
      const body = JSON.stringify({
        resourceLogs: [{
          resource: { attributes: [attr('service.name', this.o.serviceName ?? 'sria-cap-backend'), attr('service.version', this.o.serviceVersion ?? '0.1.0')].filter(Boolean) },
          scopeLogs: [{ scope: { name: 'sria.structured-logger' }, logRecords: batch }]
        }]
      });
      const res = await (this.o.fetchImpl ?? fetch)(this.url, { method: 'POST', headers, body, signal: ctl.signal });
      if (res.status >= 200 && res.status < 300) {
        this.s.sent += batch.length; this.s.lastSuccessAt = new Date((this.o.now ?? Date.now)()).toISOString(); delete this.s.lastError;
      } else {
        this.s.failed += batch.length; this.s.lastError = `collector answered HTTP ${res.status}`;
      }
    } catch (e) {
      this.s.failed += batch.length;
      // a fixed message: the underlying error may quote the URL or headers
      this.s.lastError = ctl.signal.aborted ? 'collector did not answer in time' : 'collector could not be reached';
      void e;
    } finally {
      clearTimeout(timer);
    }
  }

  stats(): OtlpStats { return { ...this.s, queued: this.queue.length }; }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    await this.flush();
  }

  toJSON() { return '[otlp exporter]'; }
  [inspect.custom]() { return '[otlp exporter]'; }
}
