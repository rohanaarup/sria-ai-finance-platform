/**
 * SAP Datasphere source slot (G2-12) — FIXTURE-ONLY and NOT LIVE.
 *
 * It exists so the platform boundary is ready and testable (contract, conformance, registry, tier
 * rules) WITHOUT pretending a Datasphere connection exists. No SAP Datasphere entitlement, tenant or
 * route has been verified (decision D-23, docs/data/SAP-TO-GOLD-ROUTE.md). Therefore:
 *  - it is switched off unless DATASPHERE_SLOT=on, and then it serves synthetic fixtures only;
 *  - its capabilities say so in plain words and mark every result synthetic (provenance shows SYNTHETIC_DATA);
 *  - configuration refuses it in the pilot and production tiers;
 *  - no document or screen may describe it as live.
 * Replacing it with a real adapter later means implementing FinanceSourceAdapter against a verified
 * Datasphere view and passing the same conformance suite; nothing else in the platform changes.
 */
import type { AdapterCapabilities, FinanceRecord } from '@sria/contracts';
import { SYNTHETIC_FINANCE_RECORDS_V2 } from '@sria/contracts';
import { AdapterError, MockSourceAdapter } from '../adapter-contract.ts';
import type { FinanceSourceAdapter, AdapterQuery, AdapterPage, AdapterContext } from '../adapter-contract.ts';

export interface DatasphereSlotOptions {
  /** DATASPHERE_SLOT=on */
  enabled: boolean;
  records?: readonly FinanceRecord[];
  maxPageSize?: number;
}

export class DatasphereSourceAdapter implements FinanceSourceAdapter {
  private readonly enabled: boolean;
  private readonly inner: MockSourceAdapter;
  private readonly maxPage: number;

  constructor(options: DatasphereSlotOptions) {
    this.enabled = options.enabled;
    this.maxPage = options.maxPageSize ?? 500;
    this.inner = new MockSourceAdapter(options.records ?? SYNTHETIC_FINANCE_RECORDS_V2, this.maxPage);
  }

  capabilities(): AdapterCapabilities {
    return {
      adapterId: 'datasphere-fixture-slot', sourceType: 'datasphere', sourceSystem: 'SAP_DATASPHERE_FIXTURE_SLOT (NOT LIVE: synthetic fixtures)',
      apiName: 'fixture slot; no Datasphere connection exists', apiVersion: 'not-live', isSynthetic: true,
      dimensions: ['company_code', 'fiscal_period', 'business_unit'], pushdownFilters: ['companyCodes', 'fiscalYear', 'periodRange', 'businessUnit'],
      maxPageSize: this.maxPage, supportsAbort: true, freshnessTtlSeconds: 3600, queryLanguage: 'none', dataVersions: ['actual']
    };
  }

  async isAvailable(): Promise<boolean> { return this.enabled; }

  async fetchPage(q: AdapterQuery, ctx: AdapterContext, opts: { cursor?: string; pageSize: number; signal?: AbortSignal }): Promise<AdapterPage> {
    if (!this.enabled) throw new AdapterError('UNAVAILABLE', 'The SAP Datasphere connector is a fixture-only slot and is switched off (DATASPHERE_SLOT=off). It is not a live connection.');
    return this.inner.fetchPage(q, ctx, opts);
  }
}
