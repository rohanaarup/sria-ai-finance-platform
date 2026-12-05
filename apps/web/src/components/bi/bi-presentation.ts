/**
 * Pure presentation rules for data sources, data versions and BI links (G2-14).
 * Value imports only from @sria/contracts so this module runs under plain `node --test`.
 *
 * Honesty rules encoded here:
 *  - a data version is always named; an unknown value is shown as unknown, never as "Actual";
 *  - a version a source cannot serve is shown as unavailable, never offered;
 *  - a lakehouse is never called SAP, a fixture slot is never called live;
 *  - embedding is offered only when the server says it is on AND the report is embeddable, and the
 *    development stub is never presented as a working embedded report;
 *  - an external link is used only if it is https with no credentials.
 */
import { linkProblems } from '@sria/contracts';
import type { BiLink, DataSourceInfo } from '@sria/contracts';

export type DataVersionName = 'actual' | 'budget' | 'forecast' | 'scenario';
export const DATA_VERSIONS: readonly DataVersionName[] = ['actual', 'budget', 'forecast', 'scenario'];

const VERSION_LABELS: Record<DataVersionName, string> = { actual: 'Actual', budget: 'Budget', forecast: 'Forecast', scenario: 'Scenario' };

/** undefined means an older result that predates versions: those are actuals. Anything else unrecognised is shown as unknown. */
export function versionLabel(v: unknown): string {
  if (v === undefined || v === null) return VERSION_LABELS.actual;
  return typeof v === 'string' && (DATA_VERSIONS as readonly string[]).includes(v) ? VERSION_LABELS[v as DataVersionName] : 'Unknown version';
}

export const isPlanVersion = (v: unknown): boolean => v === 'budget' || v === 'forecast' || v === 'scenario';

const PLATFORM_LABELS: Record<DataSourceInfo['platformType'], string> = {
  mock: 'Synthetic demo data', s4hana: 'SAP S/4HANA', fabric: 'Microsoft Fabric lakehouse', datasphere: 'SAP Datasphere (fixture slot, not live)'
};

export function platformName(type: unknown): string {
  return typeof type === 'string' && type in PLATFORM_LABELS ? PLATFORM_LABELS[type as DataSourceInfo['platformType']] : 'Unknown platform';
}

/** "Microsoft Fabric lakehouse · synthetic · not verified" */
export function sourceOptionLabel(s: Pick<DataSourceInfo, 'platformType' | 'isSynthetic' | 'verified'>): string {
  const parts = [platformName(s.platformType)];
  if (s.isSynthetic && s.platformType !== 'mock' && s.platformType !== 'datasphere') parts.push('synthetic data');
  if (s.platformType !== 'mock') parts.push(s.verified ? 'verified' : 'not verified');
  return parts.join(' · ');
}

export interface VersionChoice { value: DataVersionName; label: string; available: boolean; reason?: string }

/** Every version, with the ones the chosen source cannot serve marked unavailable (and why). */
export function versionChoices(source: Pick<DataSourceInfo, 'dataVersions'> | undefined): VersionChoice[] {
  const served = new Set<string>(source?.dataVersions ?? ['actual']);
  return DATA_VERSIONS.map((value) => served.has(value)
    ? { value, label: VERSION_LABELS[value], available: true }
    : { value, label: VERSION_LABELS[value], available: false, reason: 'This source cannot serve this version.' });
}

/** The version to fall back to when the source changes and the current choice is no longer served. */
export function coerceVersion(current: DataVersionName, source: Pick<DataSourceInfo, 'dataVersions'> | undefined): DataVersionName {
  return versionChoices(source).find((c) => c.value === current && c.available) ? current : 'actual';
}

export type EmbedMode = 'link' | 'stub' | 'embed';
export interface EmbedPlan { mode: EmbedMode; note: string }

export function embedPlan(status: { enabled: boolean; stubProvider: boolean } | null | undefined, link: Pick<BiLink, 'embeddable'>): EmbedPlan {
  if (!link.embeddable) return { mode: 'link', note: 'This report opens in a new tab.' };
  if (!status?.enabled) return { mode: 'link', note: 'Embedded view is not enabled. The report opens in a new tab.' };
  if (status.stubProvider) return { mode: 'stub', note: 'Embedded view is a development stand-in and cannot show the report. Use the link to open it in a new tab.' };
  return { mode: 'embed', note: 'Embedded view.' };
}

/** The link only if it is safe to follow: https, no credentials, no fragment. */
export function safeExternalHref(url: unknown): string | undefined {
  return typeof url === 'string' && linkProblems(url).length === 0 ? url : undefined;
}

export interface BadgeParts { platform: string; version: string; synthetic: boolean; planData: boolean }

/** Text for the platform badge, from provenance v2 (or the parts of it that exist). */
export function badgeParts(v2: { sourceType?: unknown; isSynthetic?: unknown; dataVersion?: unknown } | undefined): BadgeParts {
  return {
    platform: platformName(v2?.sourceType), version: versionLabel(v2?.dataVersion),
    synthetic: v2?.isSynthetic === true || v2?.sourceType === 'mock', planData: isPlanVersion(v2?.dataVersion)
  };
}
