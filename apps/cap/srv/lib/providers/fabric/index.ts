/**
 * Factory for the Fabric lakehouse adapter (G2-12): endpoint and credential references are resolved
 * from server-side configuration; the audit sink writes metadata only, in its own transaction.
 *
 * No secret passes through this file: the client secret is fetched by the token source from the
 * secret source when a token is needed (EnvSecretSource today, a managed secret store in G2-15).
 */
import { PlatformCapabilityFlagsSchema } from '@sria/contracts';
import { loadConfig } from '../../config/app-config.ts';
import type { AppConfig } from '../../config/app-config.ts';
import { AdapterError } from '../adapter-contract.ts';
import { FabricLakehouseAdapter } from './fabric-adapter.ts';
import type { PlatformAuditEvent } from './fabric-adapter.ts';
import { TdsTransport } from './sql-transport.ts';
import type { SqlTransport } from './sql-transport.ts';
import { ClientCredentialsTokenSource } from './token-source.ts';
import { createSecretSource } from '../../secrets/index.ts';
import type { SecretSource } from './token-source.ts';

export { FabricLakehouseAdapter } from './fabric-adapter.ts';
export type { PlatformAuditEvent, FabricAdapterOptions } from './fabric-adapter.ts';
export * from './errors.ts';
export * from './mapper.ts';
export * from './sql-transport.ts';
export * from './token-source.ts';

/** Metadata-only audit row: never row values, hosts or credentials. */
export async function auditPlatformCall(e: PlatformAuditEvent): Promise<void> {
  const cds = (await import('@sap/cds')).default as any;
  if (!cds.db) return;
  const details = `platform=${e.platform} view=${e.view} template=${e.template} queryHash=${e.queryHash} rows=${e.rowCount} ms=${e.durationMs} attempts=${e.attempts} outcome=${e.outcome}${e.correlationId ? ` correlationId=${e.correlationId}` : ''}`;
  await cds.db.tx({ user: new cds.User.Privileged() }, (tx: any) => tx.run(INSERT.into('sria.finance.AuditEvents').entries({
    organizationId: e.tenant, workspaceId: 'PLATFORM', userId: e.userId, action: 'PLATFORM_FETCH', sourceSystem: 'FABRIC', metricVersion: null, details: details.slice(0, 1000)
  })));
}

/** The correlation id of the current HTTP request, when there is one (set by the server middleware). */
function currentCorrelationId(): string | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cds: any = (globalThis as any).cds ?? undefined;
    const v = cds?.context?.http?.res?.getHeader?.('X-Correlation-Id');
    return typeof v === 'string' ? v.slice(0, 64) : undefined;
  } catch { return undefined; }
}

export interface FabricConnectionInput {
  alias: string;
  endpointRef?: string | null;
  credentialRef?: string | null;
  /** JSON text from the registry (documentBalanceCheck, badRowPolicy). */
  capabilities?: string | null;
}

/** Parse the registry's capability JSON; unspecified keys fall back to configuration. A malformed value is a configuration error. */
export function resolveCapabilityFlags(json: string | null | undefined, cfg: AppConfig): { documentBalanceCheck: boolean; badRowPolicy: 'flag' | 'refuse'; planVersions: boolean } {
  let raw: unknown = {};
  if (json && json.trim()) {
    try { raw = JSON.parse(json); } catch { throw new AdapterError('NOT_FOUND', 'The connection\'s capabilities are not valid JSON.'); }
  }
  const parsed = PlatformCapabilityFlagsSchema.partial().safeParse(raw);
  if (!parsed.success) throw new AdapterError('NOT_FOUND', 'The connection\'s capabilities contain unknown or invalid settings.');
  return { documentBalanceCheck: parsed.data.documentBalanceCheck ?? cfg.fabric.balanceCheck, badRowPolicy: parsed.data.badRowPolicy ?? cfg.fabric.badRowPolicy, planVersions: parsed.data.planVersions ?? cfg.fabric.planVersions };
}

type TransportFactory = (endpointRef: string) => SqlTransport;
let transportFactory: TransportFactory | null = null;
let auditSink: (e: PlatformAuditEvent) => Promise<void> | void = auditPlatformCall;
let secretSource: SecretSource | null = null;
const cache = new Map<string, FabricLakehouseAdapter>();

/** @internal tests: replace the transport (for example with the lakehouse simulator). */
export function setFabricTransportFactory(f: TransportFactory | null): void { transportFactory = f; cache.clear(); }
/** @internal tests: capture audit events instead of writing them (an own-transaction write opens a second in-memory connection in HTTP tests). */
export function setFabricAuditSink(f: ((e: PlatformAuditEvent) => Promise<void> | void) | null): void { auditSink = f ?? auditPlatformCall; cache.clear(); }
/** @internal tests and G2-15: replace where secrets come from. */
export function setFabricSecretSource(s: SecretSource | null): void { secretSource = s; cache.clear(); }
/** @internal tests */
export function resetFabricAdapterCache(): void { cache.clear(); }

/** The transport for a configured endpoint (the simulator when a test factory is set). Scripts use it too, so configuration and secret handling are identical. */
export function createFabricTransport(endpointRef: string, credentialRef: string | null | undefined, cfg: AppConfig = loadConfig()): SqlTransport {
  if (transportFactory) return transportFactory(endpointRef);
  const ep = cfg.fabric.endpoints[endpointRef];
  if (!ep) throw new AdapterError('NOT_FOUND', `The platform endpoint "${endpointRef}" is not configured (FABRIC_ENDPOINTS).`);
  return new TdsTransport({
    label: endpointRef, host: ep.host, database: ep.database, allowedHosts: cfg.fabric.allowedHosts,
    tokenSource: new ClientCredentialsTokenSource({
      tenantId: ep.tenantId, clientId: ep.clientId, credentialRef: credentialRef ?? ep.credentialRef ?? endpointRef,
      scope: cfg.fabric.tokenScope, secrets: secretSource ?? createSecretSource(cfg)
    })
  });
}

/** One adapter per endpoint and capability set, so health and breaker state are shared. */
export function createFabricAdapter(conn: FabricConnectionInput, cfg: AppConfig = loadConfig()): FabricLakehouseAdapter {
  const ref = conn.endpointRef || cfg.fabric.defaultEndpoint;
  const flags = resolveCapabilityFlags(conn.capabilities, cfg);
  const key = JSON.stringify([ref, conn.credentialRef ?? null, flags]);
  const hit = cache.get(key);
  if (hit) return hit;
  const transport = createFabricTransport(ref, conn.credentialRef, cfg);
  const adapter = new FabricLakehouseAdapter({
    transport, view: cfg.fabric.goldView, planView: cfg.fabric.planView, planVersions: flags.planVersions, documentBalanceCheck: flags.documentBalanceCheck, badRowPolicy: flags.badRowPolicy,
    audit: (e) => auditSink(e), correlationId: currentCorrelationId
  });
  cache.set(key, adapter);
  return adapter;
}
