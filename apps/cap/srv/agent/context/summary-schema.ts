/**
 * Structured Summary Schema & Deterministic Validation (G2-07, §10).
 *
 * Every compacted summary MUST:
 *  1. Conform to `StructuredSummarySchema` (goals, confirmedParameters, decisions,
 *     openQuestions, artifactRefs, pinnedFacts, fromTurn..toTurn).
 *  2. Pass `validateStructuredSummary`: zero disallowed amounts, identifiers
 *     outside the allowlist, secrets, PII, raw ledger markers, or cross-tenant IDs.
 *  3. Drop or regenerate safely if validation fails ("drop on doubt").
 */
import { z } from 'zod';
import {
  StructuredSummarySchema,
  type PinnedFact,
  type StructuredSummary
} from '@sria/contracts';
import {
  findSensitiveViolationsInText,
  sanitizeTextForMemory,
  scanObjectForRawFinancialData,
  type SensitiveFilterOptions
} from './sensitive-filter.ts';

export { StructuredSummarySchema, type StructuredSummary };

export function structuredSummaryJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(StructuredSummarySchema, { target: 'draft-7' }) as Record<string, unknown>;
}

export interface SummaryValidationResult {
  valid: boolean;
  summary?: StructuredSummary;
  violations: string[];
}

export function validateStructuredSummary(
  candidate: unknown,
  opts: SensitiveFilterOptions = {}
): SummaryValidationResult {
  const parsed = StructuredSummarySchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      valid: false,
      violations: parsed.error.issues.map((i) => `schema:${i.path.join('.') || 'root'}:${i.message}`)
    };
  }

  const s = parsed.data;
  const violations: string[] = [];

  if (s.fromTurn > s.toTurn) {
    violations.push(`invalid_turn_range:${s.fromTurn}>${s.toTurn}`);
  }

  const rawScan = scanObjectForRawFinancialData(s, 'summary');
  violations.push(...rawScan);

  const checkField = (value: string, fieldPath: string, isRef = false) => {
    const v = findSensitiveViolationsInText(value, {
      ...opts,
      scrubDecimals: true,
      isReferenceIdField: isRef
    });
    for (const item of v) {
      violations.push(`${fieldPath}:${item}`);
    }
  };

  s.goals.forEach((g, idx) => checkField(g, `goals[${idx}]`));
  s.decisions.forEach((d, idx) => checkField(d, `decisions[${idx}]`));
  s.openQuestions.forEach((q, idx) => checkField(q, `openQuestions[${idx}]`));

  s.confirmedParameters.entities.forEach((e, idx) => checkField(e, `confirmedParameters.entities[${idx}]`));
  s.confirmedParameters.metrics.forEach((m, idx) => checkField(m, `confirmedParameters.metrics[${idx}]`));
  s.confirmedParameters.periods.forEach((p, idx) => checkField(p, `confirmedParameters.periods[${idx}]`));
  s.confirmedParameters.dimensions.forEach((d, idx) => checkField(d, `confirmedParameters.dimensions[${idx}]`));
  if (s.confirmedParameters.currency) {
    checkField(s.confirmedParameters.currency, 'confirmedParameters.currency');
  }

  s.artifactRefs.forEach((ref, idx) => {
    checkField(ref.id, `artifactRefs[${idx}].id`, true);
    checkField(ref.label, `artifactRefs[${idx}].label`, false);
  });

  s.pinnedFacts.forEach((pf, idx) => {
    checkField(pf.key, `pinnedFacts[${idx}].key`);
    checkField(pf.value, `pinnedFacts[${idx}].value`);
  });

  const uniqueViolations = [...new Set(violations)];
  if (uniqueViolations.length > 0) {
    return { valid: false, violations: uniqueViolations };
  }

  return { valid: true, summary: s, violations: [] };
}

/**
 * Deterministic safe builder / sanitizer ("drop on doubt") used offline in mock mode
 * or when a model-generated summary fails sensitive-value validation after retries.
 */
export function buildSafeStructuredSummary(input: {
  fromTurn: number;
  toTurn: number;
  priorSummary?: StructuredSummary | null;
  turnGoals: Array<{
    turnNumber: number;
    taskType?: string | null;
    rationale?: string | null;
    entities?: string[];
    metrics?: string[];
    fiscalYear?: number | null;
    periodLabel?: string | null;
    dimensions?: string[];
    currency?: string | null;
    openQuestion?: string | null;
    runId?: string | null;
    dashboardId?: string | null;
  }>;
  pinnedFacts: PinnedFact[];
  filterOpts?: SensitiveFilterOptions;
}): StructuredSummary {
  const filterOpts = input.filterOpts ?? {};
  const prior = input.priorSummary ?? null;

  const goalsSet = new Set<string>(prior?.goals ?? []);
  const entitiesSet = new Set<string>(prior?.confirmedParameters.entities ?? []);
  const metricsSet = new Set<string>(prior?.confirmedParameters.metrics ?? []);
  const yearsSet = new Set<number>(prior?.confirmedParameters.fiscalYears ?? []);
  const periodsSet = new Set<string>(prior?.confirmedParameters.periods ?? []);
  const dimensionsSet = new Set<string>(prior?.confirmedParameters.dimensions ?? []);
  const decisionsSet = new Set<string>(prior?.decisions ?? []);
  const openQuestionsSet = new Set<string>(prior?.openQuestions ?? []);
  const artifactMap = new Map<string, { kind: 'run' | 'dashboard' | 'comparison' | 'variance' | 'report' | 'trend'; id: string; label: string }>();

  for (const ref of prior?.artifactRefs ?? []) {
    artifactMap.set(`${ref.kind}:${ref.id}`, ref);
  }

  let currency: string | null = prior?.confirmedParameters.currency ?? null;

  for (const tg of input.turnGoals) {
    if (tg.rationale) {
      const cleaned = sanitizeTextForMemory(tg.rationale, filterOpts).text.slice(0, 150).trim();
      if (cleaned) goalsSet.add(cleaned);
    } else if (tg.taskType) {
      goalsSet.add(`Task ${tg.taskType} (turn ${tg.turnNumber})`.slice(0, 150));
    }

    for (const e of tg.entities ?? []) {
      const cleanedE = sanitizeTextForMemory(e, filterOpts).text.slice(0, 16);
      if (/^[A-Za-z0-9_]{1,10}$/.test(cleanedE)) entitiesSet.add(cleanedE);
    }
    for (const m of tg.metrics ?? []) {
      if (/^[a-z][a-z0-9_]{1,49}$/.test(m)) metricsSet.add(m);
    }
    if (typeof tg.fiscalYear === 'number' && tg.fiscalYear >= 2000 && tg.fiscalYear <= 2100) {
      yearsSet.add(tg.fiscalYear);
    }
    if (tg.periodLabel) {
      const pClean = sanitizeTextForMemory(tg.periodLabel, filterOpts).text.slice(0, 16);
      if (pClean) periodsSet.add(pClean);
    }
    for (const d of tg.dimensions ?? []) {
      if (/^[a-z][a-z0-9_]{1,49}$/.test(d)) dimensionsSet.add(d);
    }
    if (tg.currency && /^[A-Z]{3}$/.test(tg.currency)) {
      currency = tg.currency;
    }
    if (tg.openQuestion) {
      const qClean = sanitizeTextForMemory(tg.openQuestion, filterOpts).text.slice(0, 175).trim();
      if (qClean) openQuestionsSet.add(qClean);
    }
    if (tg.runId) {
      artifactMap.set(`run:${tg.runId}`, {
        kind: 'run',
        id: tg.runId.slice(0, 80),
        label: `Run T${tg.turnNumber} (${tg.taskType ?? 'task'})`.slice(0, 120)
      });
    }
    if (tg.dashboardId) {
      artifactMap.set(`dashboard:${tg.dashboardId}`, {
        kind: 'dashboard',
        id: tg.dashboardId.slice(0, 80),
        label: `Dashboard T${tg.turnNumber}`.slice(0, 120)
      });
    }
  }

  for (const pf of input.pinnedFacts) {
    const val = sanitizeTextForMemory(pf.value, filterOpts).text.slice(0, 80);
    decisionsSet.add(`Pinned ${pf.kind}:${pf.key}=${val}`.slice(0, 175));
  }

  // Deduplicate pinnedFacts by (kind, key), preserving latest value
  const pinnedMap = new Map<string, PinnedFact>();
  for (const pf of prior?.pinnedFacts ?? []) {
    pinnedMap.set(`${pf.kind}:${pf.key}`, pf);
  }
  for (const pf of input.pinnedFacts) {
    pinnedMap.set(`${pf.kind}:${pf.key}`, {
      ...pf,
      value: sanitizeTextForMemory(pf.value, filterOpts).text.slice(0, 120)
    });
  }

  const fromTurn = Math.min(input.fromTurn, prior?.fromTurn ?? input.fromTurn);
  const toTurn = Math.max(input.fromTurn, input.toTurn);

  return StructuredSummarySchema.parse({
    summaryVersion: '1',
    fromTurn,
    toTurn,
    goals: [...goalsSet].slice(-12),
    confirmedParameters: {
      entities: [...entitiesSet].slice(0, 10),
      metrics: [...metricsSet].slice(0, 20),
      fiscalYears: [...yearsSet].slice(0, 10),
      periods: [...periodsSet].slice(0, 16),
      dimensions: [...dimensionsSet].slice(0, 8),
      currency
    },
    decisions: [...decisionsSet].slice(-18),
    openQuestions: [...openQuestionsSet].slice(-8),
    artifactRefs: [...artifactMap.values()].slice(-18),
    pinnedFacts: [...pinnedMap.values()].slice(-40)
  });
}

