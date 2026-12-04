/**
 * Honest labels for the data platform behind an answer (G2-12). A platform is never named after
 * another one: a lakehouse is not "SAP", and a fixture slot is never presented as live.
 */
import type { PlatformType } from '@sria/contracts';

export const PLATFORM_TYPES: readonly PlatformType[] = ['mock', 's4hana', 'fabric', 'datasphere'];

/** Narrow an unknown backend value to a platform type, or undefined. */
export function toPlatformType(v: unknown): PlatformType | undefined {
  return typeof v === 'string' && (PLATFORM_TYPES as readonly string[]).includes(v) ? (v as PlatformType) : undefined;
}

export function providerLabel(mode: string | undefined | null): string {
  switch (mode) {
    case 's4hana': return 'SAP S/4HANA OData';
    case 'fabric': return 'Microsoft Fabric lakehouse (gold layer)';
    case 'datasphere': return 'SAP Datasphere (fixture slot, not live)';
    default: return 'Mock Synthetic Provider';
  }
}
