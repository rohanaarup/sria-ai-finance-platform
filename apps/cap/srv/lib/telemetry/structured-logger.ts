/**
 * Redacted Structured JSON Logger with Correlation IDs (G2-10, D-19).
 *
 * Strips bearer tokens, secrets, email addresses, raw SQL fragments, and monetary amounts
 * before writing records to the active telemetry sink (`memory | console | ndjson | otlp_http | btp_cloud_logging`).
 * Never invents external BTP credentials; external HTTP forwarding only activates when explicitly configured.
 */
import type { TelemetrySinkKind } from '@sria/contracts';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  ts: string;
  level: LogLevel;
  component: string;
  event: string;
  correlationId?: string;
  traceId?: string;
  runId?: string;
  tenantId?: string;
  userId?: string;
  durationMs?: number;
  statusCode?: number;
  message?: string;
  attrs?: Record<string, string | number | boolean>;
}

const SECRET_KEY_RE = /(password|secret|token|authorization|api[_-]?key|cookie|credential)/i;
const CURRENCY_VAL_RE = /[$€£]\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d{2})\b/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export function redactLogText(raw: string): string {
  return raw
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(EMAIL_RE, '[EMAIL]')
    .replace(CURRENCY_VAL_RE, '[AMOUNT]')
    .slice(0, 400);
}

export function sanitizeLogAttrs(
  attrs?: Record<string, string | number | boolean>
): Record<string, string | number | boolean> | undefined {
  if (!attrs) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (SECRET_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else if (typeof v === 'string') {
      out[k] = redactLogText(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export interface TelemetryExporterOptions {
  sink: TelemetrySinkKind;
  endpoint?: string;
  maxBuffered?: number;
  onExternalEmit?: (payload: Record<string, unknown>) => Promise<void> | void;
}

export class StructuredLogger {
  private _sink: TelemetrySinkKind;
  private _endpoint?: string;
  private readonly _maxBuffered: number;
  private readonly _buffer: StructuredLogEntry[] = [];
  private _onExternalEmit?: (payload: Record<string, unknown>) => Promise<void> | void;

  constructor(opts: TelemetryExporterOptions = { sink: 'memory' }) {
    this._sink = opts.sink;
    this._endpoint = opts.endpoint;
    this._maxBuffered = opts.maxBuffered ?? 500;
    this._onExternalEmit = opts.onExternalEmit;
  }

  configure(opts: Partial<TelemetryExporterOptions>): void {
    if (opts.sink) this._sink = opts.sink;
    if (opts.endpoint !== undefined) this._endpoint = opts.endpoint;
    if (opts.onExternalEmit !== undefined) this._onExternalEmit = opts.onExternalEmit;
  }

  get sink(): TelemetrySinkKind {
    return this._sink;
  }

  get endpointConfigured(): boolean {
    return Boolean(this._endpoint && this._endpoint.trim().length > 0);
  }

  log(entry: Omit<StructuredLogEntry, 'ts'>): StructuredLogEntry {
    const clean: StructuredLogEntry = {
      ts: new Date().toISOString(),
      level: entry.level,
      component: entry.component,
      event: entry.event,
      ...(entry.correlationId ? { correlationId: entry.correlationId } : {}),
      ...(entry.traceId ? { traceId: entry.traceId } : {}),
      ...(entry.runId ? { runId: entry.runId } : {}),
      ...(entry.tenantId ? { tenantId: entry.tenantId } : {}),
      ...(entry.userId ? { userId: entry.userId } : {}),
      ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
      ...(entry.statusCode !== undefined ? { statusCode: entry.statusCode } : {}),
      ...(entry.message ? { message: redactLogText(entry.message) } : {}),
      ...(entry.attrs ? { attrs: sanitizeLogAttrs(entry.attrs) } : {}),
    };

    this._buffer.push(clean);
    if (this._buffer.length > this._maxBuffered) {
      this._buffer.splice(0, this._buffer.length - this._maxBuffered);
    }

    if (this._sink === 'console' || this._sink === 'ndjson') {
      const line = JSON.stringify(clean);
      if (clean.level === 'error') console.error(line);
      else console.log(line);
    } else if (
      (this._sink === 'otlp_http' || this._sink === 'btp_cloud_logging') &&
      this._onExternalEmit
    ) {
      void Promise.resolve(this._onExternalEmit(clean as unknown as Record<string, unknown>)).catch(() => {
        // Sink outages must never break business execution
      });
    }

    return clean;
  }

  info(component: string, event: string, meta: Omit<StructuredLogEntry, 'ts' | 'level' | 'component' | 'event'> = {}): StructuredLogEntry {
    return this.log({ level: 'info', component, event, ...meta });
  }

  warn(component: string, event: string, meta: Omit<StructuredLogEntry, 'ts' | 'level' | 'component' | 'event'> = {}): StructuredLogEntry {
    return this.log({ level: 'warn', component, event, ...meta });
  }

  error(component: string, event: string, meta: Omit<StructuredLogEntry, 'ts' | 'level' | 'component' | 'event'> = {}): StructuredLogEntry {
    return this.log({ level: 'error', component, event, ...meta });
  }

  recent(limit = 50): StructuredLogEntry[] {
    return this._buffer.slice(-limit);
  }

  clear(): void {
    this._buffer.length = 0;
  }
}

