/**
 * What data sources a tenant may see and choose (G2-14).
 *
 * Built from the same registry the data product reads (tenant-scoped, ACTIVE connections) and the
 * server configuration. It returns what a user or a model may know: an alias, the platform type, a
 * label, whether it is synthetic/verified, and the data versions it can serve. It NEVER returns an
 * endpoint, a credential alias, a host or a capability JSON.
 *
 * `validateSourceChoice` is the single check applied to a `source` argument: an alias the tenant does
 * not have (including another tenant's alias) is refused with one message that does not reveal
 * whether the alias exists elsewhere.
 */
import type { DataSourceInfo } from '@sria/contracts';
import { loadConfig } from '../lib/config/app-config.ts';
import type { EnvironmentTier } from '../lib/config/app-config.ts';
import { resolveCapabilityFlags } from '../lib/providers/fabric/index.ts';
import { tenantConnections } from './access.ts';
import type { SourceRefRow } from './access.ts';
import { DataProductError } from './financial-performance.ts';

const LABELS: Record<DataSourceInfo['platformType'], string> = {
  mock: 'Synthetic demo data',
  s4hana: 'SAP S/4HANA',
  fabric: 'Microsoft Fabric lakehouse',
  datasphere: 'SAP Datasphere (fixture slot, not live)'
};
/** Honest, platform-aware wording for citations and badges (never calls a lakehouse "S/4HANA"). */
export function platformLabel(type: DataSourceInfo['platformType'], isSynthetic: boolean): string {
  return `${LABELS[type]}${isSynthetic && type !== 'mock' && type !== 'datasphere' ? ' (synthetic data)' : ''}`;
}
const PLATFORMS = new Set<string>(['mock', 's4hana', 'fabric', 'datasphere']);

function versionsFor(type: DataSourceInfo['platformType'], planVersions: boolean): DataSourceInfo['dataVersions'] {
  if (type === 'mock') return ['actual', 'budget'];
  if (type === 'fabric' && planVersions) return ['actual', 'budget', 'forecast', 'scenario'];
  return ['actual'];
}

function fromRow(r: SourceRefRow): DataSourceInfo | null {
  if (!PLATFORMS.has(r.sourceType)) return null;
  const type = r.sourceType as DataSourceInfo['platformType'];
  const cfg = loadConfig();
  const flags = resolveCapabilityFlags(r.capabilities, cfg);
  return {
    alias: r.alias, platformType: type, label: LABELS[type],
    isSynthetic: type === 'mock' || type === 'datasphere' || r.dataClassification === 'SYNTHETIC',
    verified: r.verified === true, status: (r.status ?? 'ACTIVE') === 'ACTIVE' ? 'ACTIVE' : 'DISABLED',
    dataVersions: versionsFor(type, flags.planVersions), isDefault: false
  };
}

export function listDataSources(tenant: string, _tier?: EnvironmentTier): DataSourceInfo[] {
  const rows = tenantConnections(tenant);
  const fromRegistry = rows.map(fromRow).filter((x): x is DataSourceInfo => x !== null);
  if (fromRegistry.length) {
    // exactly one is the default only when there is exactly one (more than one is refused by the data product)
    return fromRegistry.map((s) => ({ ...s, isDefault: fromRegistry.length === 1 }));
  }
  const cfg = loadConfig();
  const type = cfg.financeProvider;
  return [{
    alias: 'default', platformType: type, label: LABELS[type],
    isSynthetic: type === 'mock' || type === 'datasphere',
    verified: type === 'fabric' ? cfg.fabric.verified : false, status: 'ACTIVE',
    dataVersions: versionsFor(type, cfg.fabric.planVersions), isDefault: true
  }];
}

/** Refuses a source alias the tenant does not have. Returns the alias (or undefined when none was asked for). */
export function validateSourceChoice(tenant: string, alias: string | undefined, tier?: EnvironmentTier): string | undefined {
  if (alias === undefined) return undefined;
  const hit = listDataSources(tenant, tier).find((s) => s.alias === alias && s.status === 'ACTIVE');
  if (!hit) throw new DataProductError('BAD_QUERY', 'That data source is not available for this workspace.');
  return hit.alias;
}
