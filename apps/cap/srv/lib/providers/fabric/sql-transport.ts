/**
 * SQL transport for the Fabric adapter (G2-12).
 *
 * The adapter talks to a `SqlTransport`, never to a driver. Two implementations exist:
 *  - TdsTransport: the production transport over the lakehouse SQL analytics endpoint (TDS, TLS,
 *    Microsoft Entra access token). The driver (`tedious`) is loaded lazily and is an OPTIONAL
 *    dependency: it is installed at the live-connect step (docs/data/PLATFORM-CONNECTIVITY-RUNBOOK.md),
 *    so the repository carries no extra supply-chain surface until a tenant is actually connected.
 *    Everything except the real network call is unit-tested with an injected fake driver.
 *  - LakehouseSimulator (test helper): runs the same statements on an in-memory SQL engine.
 *
 * TdsTransport is READ-ONLY: the adapter validates every statement (query-validator.ts) immediately
 * before calling it, and as a last guard the transport itself refuses anything that is not a single
 * SELECT. It enforces the egress allowlist before any socket is opened and never copies driver error
 * text into its errors.
 */
import { hostMatchesAllowlist } from '../../config/egress.ts';
import type { BuiltStatement, Dialect } from '../../../dataproduct/platform/query-builder.ts';
import { AdapterError } from '../adapter-contract.ts';
import { SqlTransportError, classifyDriverError } from './errors.ts';
import type { TokenSource } from './token-source.ts';

export type SqlRow = Record<string, unknown>;

export interface SqlTransport {
  /** True for simulators: results are never presented as live data. */
  readonly simulated: boolean;
  /** SQL dialect the endpoint speaks. Default 'tsql' (Fabric); the simulator declares 'sqlite'. */
  readonly dialect?: Dialect;
  /** Short, non-sensitive label for provenance and audit (an endpoint alias, never a host with credentials). */
  describe(): string;
  query(stmt: BuiltStatement, opts: { signal?: AbortSignal; timeoutMs: number }): Promise<SqlRow[]>;
}

/** Minimal shape of the parts of the `tedious` API this transport uses (lets tests inject a fake). */
export interface TdsDriver {
  Connection: new (config: Record<string, unknown>) => any;
  Request: new (sql: string, cb: (err?: unknown) => void) => any;
  TYPES: { Int: unknown; NVarChar: unknown };
}

export interface TdsTransportOptions {
  /** Endpoint alias, used only as a label. */
  label: string;
  host: string;
  database: string;
  tokenSource: TokenSource;
  allowedHosts: readonly string[];
  loadDriver?: () => Promise<TdsDriver>;
  port?: number;
}

async function defaultLoadDriver(): Promise<TdsDriver> {
  const name = 'tedious'; // variable specifier: the package is optional and must not be required to compile or to run the tests
  try {
    const mod: any = await import(name);
    return (mod.default ?? mod) as TdsDriver;
  } catch {
    throw new SqlTransportError('NOT_FOUND', 'The SQL driver is not installed.');
  }
}

export class TdsTransport implements SqlTransport {
  readonly simulated = false;
  private readonly o: TdsTransportOptions;
  constructor(options: TdsTransportOptions) { this.o = options; }
  describe(): string { return `endpoint ${this.o.label}`; }

  async query(stmt: BuiltStatement, opts: { signal?: AbortSignal; timeoutMs: number }): Promise<SqlRow[]> {
    // Last guard (the adapter has already validated the statement): a single read-only SELECT, nothing else.
    if (!/^SELECT\s/.test(stmt.text) || /;|--|\/\*/.test(stmt.text)) throw new AdapterError('BAD_QUERY', 'Only a single read-only SELECT may be sent to the platform.');
    // Egress allowlist: checked before anything touches the network.
    if (!hostMatchesAllowlist(this.o.host, this.o.allowedHosts)) throw new AdapterError('BAD_QUERY', 'The platform host is not covered by the egress allowlist (FABRIC_ALLOWED_HOSTS).');
    if (opts.signal?.aborted) throw new AdapterError('ABORTED', 'The request was cancelled.');
    const token = await this.o.tokenSource.getToken(opts.signal);
    const driver = await (this.o.loadDriver ?? defaultLoadDriver)();
    return new Promise<SqlRow[]>((resolve, reject) => {
      let settled = false;
      const connection = new driver.Connection({
        server: this.o.host,
        authentication: { type: 'azure-active-directory-access-token', options: { token } },
        options: { database: this.o.database, port: this.o.port ?? 1433, encrypt: true, connectTimeout: opts.timeoutMs, requestTimeout: opts.timeoutMs, rowCollectionOnRequestCompletion: false }
      });
      const done = (err: unknown | null, rows?: SqlRow[]) => {
        if (settled) return;
        settled = true;
        opts.signal?.removeEventListener('abort', onAbort);
        try { connection.close(); } catch { /* already closed */ }
        if (err) reject(err instanceof AdapterError || err instanceof SqlTransportError ? err : classifyDriverError(err));
        else resolve(rows ?? []);
      };
      const onAbort = () => { try { connection.cancel?.(); } catch { /* ignore */ } done(new AdapterError('ABORTED', 'The request was cancelled.')); };
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      connection.on('error', (err: unknown) => done(err));
      connection.on('connect', (err?: unknown) => {
        if (err) return done(err);
        const rows: SqlRow[] = [];
        const request = new driver.Request(stmt.text, (reqErr?: unknown) => done(reqErr ?? null, rows));
        for (const p of stmt.params) request.addParameter(p.name, p.type === 'int' ? driver.TYPES.Int : driver.TYPES.NVarChar, p.value);
        request.on('row', (columns: Array<{ metadata: { colName: string }; value: unknown }>) => {
          const row: SqlRow = {};
          for (const c of columns) row[c.metadata.colName] = c.value;
          rows.push(row);
        });
        connection.execSql(request);
      });
      // tedious opens the socket on connect(); some versions connect on construction
      if (typeof connection.connect === 'function') connection.connect();
    });
  }

  toJSON() { return '[tds transport]'; }
}
