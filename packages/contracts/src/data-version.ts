/**
 * Data versions (G2-13). Finance numbers come in versions with different meanings and owners:
 * `actual` is what was posted; `budget`, `forecast` and `scenario` are plans. Mixing them silently
 * produces wrong variances, so the version is part of every query, every cache key and every
 * result's provenance, and a source that cannot serve a version must refuse it (never answer with
 * actuals instead).
 */
import { z } from 'zod';

export const DataVersionEnum = z.enum(['actual', 'budget', 'forecast', 'scenario']);
export type DataVersion = z.infer<typeof DataVersionEnum>;

/** The versions that are plans (everything except actual). */
export const PlanVersionEnum = z.enum(['budget', 'forecast', 'scenario']);
export type PlanVersion = z.infer<typeof PlanVersionEnum>;

export const DEFAULT_DATA_VERSION: DataVersion = 'actual';
