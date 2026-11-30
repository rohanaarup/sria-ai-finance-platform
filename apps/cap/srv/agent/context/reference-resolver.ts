/**
 * Elliptical & Anaphoric Reference Resolver (G2-07, §10, D8).
 *
 * Resolves follow-up requests such as:
 *  - "and for 2000?" / "what about 2000?"
 *  - "same period" / "same period for 3000"
 *  - "what about 2025?" / "and Q2?"
 *  - "compare with 2000" / "vs 2025"
 *  - "why did it drop?" / "explain the variance"
 *  - "actually, company 3000 instead" (correction)
 *  - "and profit margin?" (metric swap/addition)
 * using the structured `TaskState` (and explicit whitelisted `UserPreferences`),
 * NEVER unbounded raw free history.
 */
import {
  type AgentGoal,
  type Period,
  type PreferenceKey,
  type TaskState
} from '@sria/contracts';
import type { SemanticCatalog } from '../../semantic/catalog.ts';
import { checkInjection } from '../../ai/goal/injection-guard.ts';

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'
];

export interface ReferenceResolutionInput {
  prompt: string;
  taskState: TaskState | null;
  preferences?: Partial<Record<PreferenceKey, string>>;
  catalog: SemanticCatalog;
  tenant: string;
  executableMetrics: readonly string[];
  knownEntities: readonly string[];
  dimensionIds: readonly string[];
  hasDashboard: boolean;
}

export interface ReferenceResolutionResult {
  /** True when the prompt should be treated as a context-linked follow-up / preference-assisted request. */
  isFollowUp: boolean;
  /** True when the prompt explicitly resets topic/context ("new topic", "start over", etc.). */
  topicSwitched: boolean;
  /** Pre-resolved goal proposal to pass through deterministic harden() + consistency check, or null if standalone. */
  resolvedGoal: AgentGoal | null;
  /** Ids of context artifacts/preferences applied (for ContextUsed disclosure). */
  appliedPreferenceKeys: PreferenceKey[];
}

const TOPIC_RESET_RE = /\b(start over|new topic|forget that|forget everything|reset context|switch topics?|different topic|ignore earlier)\b/i;
const FOLLOW_UP_CUE_RE = /^\s*(and|also|what about|how about|now|same|instead|actually|correction|make that|switch to|change to|compare (?:it|that|this)? ?(?:with|to|vs\.?|versus)|versus|vs\.?|why did (?:it|that|they)|why\??|break (?:it|that) down|split (?:it|that)|show .* too|use \d{4})\b/i;
const SAME_PERIOD_RE = /\b(same period|same year|same fiscal year|same timeframe|for that period|same quarter|as before)\b/i;
const CORRECTION_RE = /\b(actually|correction|sorry|i meant|instead|make that|not \d{4})\b/i;
const PRONOUN_RE = /\b(it|that|this|same)\b/i;

function extractEntitiesFromText(text: string, knownEntities: readonly string[]): string[] {
  const found: string[] = [];
  const add = (c: string) => {
    if (knownEntities.includes(c) && !found.includes(c)) found.push(c);
  };
  for (const m of text.matchAll(/\b(?:company(?:\s*code)?|co|cc|entity|code)\s*[:=#]?\s*([A-Za-z0-9_]{3,10})\b/gi)) {
    add(m[1]!);
  }
  for (const m of text.matchAll(/\bcc(\d{4})\b/gi)) {
    add(m[1]!);
  }
  for (const c of knownEntities) {
    if (new RegExp(`(^|[^\\d.,])${c}(?![\\d.,]\\d)(?!\\d)`).test(text)) {
      add(c);
    }
  }
  return found;
}

function extractPeriodFromText(text: string): { period: Period; secondYear: number | null; assumptions: string[] } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const years = [...text.matchAll(/\b(20[2-3]\d)\b/g)].map((m) => Number(m[1]));
  for (const m of text.matchAll(/\bfy\s?'?(\d{2}|\d{4})\b/gi)) {
    years.push(m[1]!.length === 2 ? 2000 + Number(m[1]) : Number(m[1]));
  }
  for (const m of text.matchAll(/'(\d{2})\b/g)) {
    years.push(2000 + Number(m[1]));
  }

  let fiscalYear: number | null = years.length > 0 ? years[0]! : null;
  const secondYear = years.length > 1 && years[1] !== years[0] ? years[1]! : null;
  let periodFrom: string | null = null;
  let periodTo: string | null = null;
  const assumptions: string[] = [];

  const q = /\bq([1-4])\b|\bquarter\s*([1-4])\b/i.exec(text);
  const h = /\bh([12])\b|\b(first|second) half\b/i.exec(text);
  const monthIdx = MONTHS.findIndex((m) => new RegExp(`\\b${m}\\b`, 'i').test(text));
  const range = /\bperiods?\s*(\d{1,2})\s*(?:to|-|–|through)\s*(\d{1,2})\b/i.exec(text);
  const single = /\b(?:periods?|p)\s*0?(\d{1,2})\b/i.exec(text);

  if (range) {
    periodFrom = pad(Number(range[1]));
    periodTo = pad(Number(range[2]));
  } else if (q) {
    const n = Number(q[1] ?? q[2]);
    periodFrom = pad(n * 3 - 2);
    periodTo = pad(n * 3);
    assumptions.push(`Quarter ${n} means periods ${periodFrom}–${periodTo}.`);
  } else if (h) {
    const n = Number(h[1] ?? (h[2]!.toLowerCase() === 'first' ? 1 : 2));
    periodFrom = n === 1 ? '01' : '07';
    periodTo = n === 1 ? '06' : '12';
    assumptions.push(`Half ${n} means periods ${periodFrom}–${periodTo}.`);
  } else if (monthIdx >= 0) {
    periodFrom = periodTo = pad(monthIdx + 1);
    assumptions.push(`${MONTHS[monthIdx]} means period ${periodFrom}.`);
  } else if (single) {
    periodFrom = periodTo = pad(Number(single[1]));
  }

  // Relative unanchored time ("this year", "YTD", "last year") without numeric year leaves fiscalYear null
  if (/\b(this|last|current|previous|prior|next) (fiscal )?(year|quarter|month)\b|\bytd\b/i.test(text) && !years.length) {
    fiscalYear = null;
  }

  return { period: { fiscalYear, periodFrom, periodTo }, secondYear, assumptions };
}

function extractDimensionsFromText(text: string, dimensionIds: readonly string[]): string[] {
  const low = text.toLowerCase();
  const dims: string[] = [];
  if (/\b(by|per|split by|broken down by)\s+(month|monthly)\b/.test(low) && dimensionIds.includes('month')) dims.push('month');
  if (/\b(by|per|split by|broken down by)\s+(business unit|bu|division)s?\b/.test(low) && dimensionIds.includes('business_unit')) dims.push('business_unit');
  if (/\b(by|per|split by|broken down by)\s+(company|entity|company code)\b/.test(low) && dimensionIds.includes('company_code')) dims.push('company_code');
  if (/\b(by|per|split by|broken down by)\s+(fiscal )?periods?\b/.test(low) && dimensionIds.includes('fiscal_period')) dims.push('fiscal_period');
  return dims;
}

export class ReferenceResolver {
  resolve(input: ReferenceResolutionInput): ReferenceResolutionResult {
    const text = (input.prompt ?? '').trim();
    const prefs = input.preferences ?? {};

    // Never resolve unsafe / injection / unsupported finance terms from history
    if (!text || checkInjection(text).blocked) {
      return { isFollowUp: false, topicSwitched: false, resolvedGoal: null, appliedPreferenceKeys: [] };
    }
    const scan = input.catalog.scanText(text, input.tenant);
    if (scan.unsupported.length > 0) {
      return { isFollowUp: false, topicSwitched: false, resolvedGoal: null, appliedPreferenceKeys: [] };
    }
    if (/\b(forecast|predict|budget|projection|post|book|export to excel|delete ledger)\b/i.test(text)) {
      return { isFollowUp: false, topicSwitched: false, resolvedGoal: null, appliedPreferenceKeys: [] };
    }

    const topicSwitched = TOPIC_RESET_RE.test(text);
    const strippedText = topicSwitched
      ? text.replace(/^(?:start over|new topic|forget that|forget everything|reset context|switch topics?|different topic)\s*[:,-]?\s*/i, '').trim()
      : text;
    const state = topicSwitched ? null : input.taskState;

    // Standalone or post-topic-switch explain_metric is never dependent on prior entity/period context
    const explainEntities = extractEntitiesFromText(strippedText, input.knownEntities);
    if (
      /^\s*(what is|what's|what does|how is|how do you calculate|define|explain)\b/i.test(strippedText) &&
      !/\b(it|that|the variance|the change|for \d{4})\b/i.test(strippedText) &&
      explainEntities.length === 0
    ) {
      const explainMetrics = scan.metricIds.filter((m) => input.executableMetrics.includes(m));
      if (topicSwitched && explainMetrics.length > 0) {
        return {
          isFollowUp: true,
          topicSwitched: true,
          appliedPreferenceKeys: [],
          resolvedGoal: {
            goalVersion: '1',
            taskType: 'explain_metric',
            entities: [],
            period: { fiscalYear: null, periodFrom: null, periodTo: null },
            comparisonPeriod: null,
            metrics: explainMetrics,
            dimensions: [],
            constraints: [],
            assumptions: ['Started a new topic without carrying prior entity or period context.'],
            missingInformation: [],
            rationale: `Explaining metric definition for ${explainMetrics.join(', ')}.`,
            unsupportedReason: null
          }
        };
      }
      return { isFollowUp: false, topicSwitched, resolvedGoal: null, appliedPreferenceKeys: [] };
    }

    const extractedEntities = extractEntitiesFromText(strippedText, input.knownEntities);
    const extractedMetrics = scan.metricIds.filter((m) => input.executableMetrics.includes(m));
    const { period: extractedPeriod, secondYear, assumptions } = extractPeriodFromText(strippedText);
    const extractedDims = extractDimensionsFromText(strippedText, input.dimensionIds);

    const hasState = Boolean(
      state &&
        (state.entities.length > 0 ||
          state.metrics.length > 0 ||
          state.period.fiscalYear !== null ||
          state.lastTaskType !== null)
    );

    // Determine whether this is an elliptical follow-up / correction referencing TaskState
    const hasFollowUpCue =
      FOLLOW_UP_CUE_RE.test(text) ||
      SAME_PERIOD_RE.test(text) ||
      CORRECTION_RE.test(text) ||
      (PRONOUN_RE.test(text) && /\b(company|period|year|compare|why|show|revenue|expenses|profit|margin|dash|chart|for)\b/i.test(text));

    const isShortFragmentWithFinanceSlot =
      text.length <= 90 &&
      (extractedEntities.length > 0 ||
        extractedMetrics.length > 0 ||
        extractedPeriod.fiscalYear !== null ||
        extractedPeriod.periodFrom !== null ||
        extractedDims.length > 0) &&
      (extractedEntities.length === 0 || extractedMetrics.length === 0 || extractedPeriod.fiscalYear === null);

    // Self-contained full request -> do not override explicit slots with old TaskState,
    // except explicit "compare with X" / "same period"
    const isCompleteStandalone =
      extractedEntities.length > 0 &&
      extractedMetrics.length > 0 &&
      extractedPeriod.fiscalYear !== null &&
      !SAME_PERIOD_RE.test(text) &&
      !CORRECTION_RE.test(text) &&
      !/\b(compare|versus|vs\.?)\b/i.test(text);

    if (isCompleteStandalone) {
      return { isFollowUp: false, topicSwitched, resolvedGoal: null, appliedPreferenceKeys: [] };
    }

    if (hasState && state && (hasFollowUpCue || isShortFragmentWithFinanceSlot)) {
      const resolvedAssumptions = [...assumptions];
      let taskType: AgentGoal['taskType'] = state.lastTaskType ?? 'create_dashboard';

      const wantsCompare = /\b(compare|versus|vs\.?|difference)\b/i.test(text);
      const wantsVariance = /\b(why|what caused|reason|drivers?|variance|explain (?:the )?(?:change|drop|increase|decrease))\b/i.test(text);
      const wantsQuestion = /^\s*(what was|what were|how much|tell me|what about|how about|and for)\b/i.test(text) && state.lastTaskType === 'answer_question';
      const wantsModify =
        input.hasDashboard &&
        /\b(refresh|reload|rename|title|bar|line|area|donut|pie|switch chart|filter|remove widget|add widget)\b/i.test(text);

      if (wantsVariance) taskType = 'analyze_variance';
      else if (wantsCompare) taskType = 'compare';
      else if (wantsModify) taskType = 'modify_dashboard';
      else if (wantsQuestion) taskType = 'answer_question';

      // Entities: if correction says "not X, use Y" or new entity provided, replace; if compare with 1 new entity, combine!
      let entities = extractedEntities.length > 0 ? [...extractedEntities] : [...state.entities];
      let comparisonPeriod: Period | null = null;

      if (wantsCompare) {
        if (extractedEntities.length === 1 && state.entities.length >= 1 && !state.entities.includes(extractedEntities[0]!)) {
          entities = [state.entities[0]!, extractedEntities[0]!];
          resolvedAssumptions.push(`Comparing ${state.entities[0]} against ${extractedEntities[0]} from active task context.`);
        } else if (extractedEntities.length >= 2) {
          entities = extractedEntities;
        }
      } else if (extractedEntities.length > 0 && state.entities.length > 0 && !extractedEntities.every((e) => state.entities.includes(e))) {
        resolvedAssumptions.push(`Updated entity to ${extractedEntities.join(', ')} while keeping active task context.`);
      } else if (extractedEntities.length === 0 && state.entities.length > 0) {
        resolvedAssumptions.push(`Carried forward entity ${state.entities.join(', ')} from prior turn.`);
      }

      // Metrics
      let metrics = extractedMetrics.length > 0 ? [...extractedMetrics] : [...state.metrics];
      if (/\b(too|as well|also|plus|add)\b/i.test(text) && extractedMetrics.length > 0 && state.metrics.length > 0) {
        metrics = [...new Set([...state.metrics, ...extractedMetrics])];
      } else if (extractedMetrics.length === 0 && state.metrics.length > 0) {
        resolvedAssumptions.push(`Carried forward metric ${state.metrics.join(', ')} from prior turn.`);
      }

      // Period
      let period: Period = { ...state.period };
      if (SAME_PERIOD_RE.test(text)) {
        period = { ...state.period };
        resolvedAssumptions.push(`Retained FY ${state.period.fiscalYear ?? 'N/A'} from prior turn ('same period').`);
      } else if (wantsCompare && extractedPeriod.fiscalYear !== null && secondYear === null && state.period.fiscalYear !== null && extractedPeriod.fiscalYear !== state.period.fiscalYear && extractedEntities.length === 0) {
        // e.g. "compare it with 2025" when active task is FY 2026
        period = { ...state.period };
        comparisonPeriod = {
          fiscalYear: extractedPeriod.fiscalYear,
          periodFrom: extractedPeriod.periodFrom ?? state.period.periodFrom,
          periodTo: extractedPeriod.periodTo ?? state.period.periodTo
        };
        resolvedAssumptions.push(`Comparing FY ${period.fiscalYear} against FY ${comparisonPeriod.fiscalYear}.`);
      } else {
        if (extractedPeriod.fiscalYear !== null) {
          period.fiscalYear = extractedPeriod.fiscalYear;
        }
        if (extractedPeriod.periodFrom !== null || extractedPeriod.periodTo !== null) {
          period.periodFrom = extractedPeriod.periodFrom;
          period.periodTo = extractedPeriod.periodTo;
        } else if (extractedPeriod.fiscalYear !== null && extractedPeriod.fiscalYear !== state.period.fiscalYear && !SAME_PERIOD_RE.test(text)) {
          // Switching year cleanly without specifying sub-period resets sub-period range
          period.periodFrom = null;
          period.periodTo = null;
        }
        if (secondYear !== null && (taskType === 'compare' || taskType === 'analyze_variance')) {
          comparisonPeriod = { fiscalYear: secondYear, periodFrom: period.periodFrom, periodTo: period.periodTo };
        }
      }

      if (taskType === 'analyze_variance' && !comparisonPeriod && entities.length < 2 && period.fiscalYear !== null) {
        // Check if prompt asks "vs last year" / prior year variance, else compare prior fiscal year if 2026 -> 2025
        if (/\blast year\b|\bprevious year\b|\bprior year\b|\byoy\b/i.test(text) || !/\b20\d\d\b/.test(text)) {
          const prevFy = period.fiscalYear - 1;
          if (prevFy >= 2025) {
            comparisonPeriod = { fiscalYear: prevFy, periodFrom: period.periodFrom, periodTo: period.periodTo };
            resolvedAssumptions.push(`Using prior FY ${prevFy} as baseline for variance explanation.`);
          }
        }
      }

      const dimensions = extractedDims.length > 0 ? extractedDims : [...state.dimensions];

      // Apply user preferences ONLY if still missing
      const appliedPrefKeys: PreferenceKey[] = [];
      if (entities.length === 0 && prefs.defaultCompanyCode && input.knownEntities.includes(prefs.defaultCompanyCode)) {
        entities = [prefs.defaultCompanyCode];
        appliedPrefKeys.push('defaultCompanyCode');
        resolvedAssumptions.push(`Applied saved preference defaultCompanyCode=${prefs.defaultCompanyCode}.`);
      }
      if (period.fiscalYear === null && prefs.defaultFiscalYear) {
        const fy = Number(prefs.defaultFiscalYear);
        if (fy >= 2000 && fy <= 2100) {
          period.fiscalYear = fy;
          appliedPrefKeys.push('defaultFiscalYear');
          resolvedAssumptions.push(`Applied saved preference defaultFiscalYear=${fy}.`);
        }
      }

      const goal: AgentGoal = {
        goalVersion: '1',
        taskType,
        entities: entities.slice(0, 10),
        period,
        comparisonPeriod,
        metrics: metrics.slice(0, 20),
        dimensions: dimensions.slice(0, 5),
        constraints: [],
        assumptions: resolvedAssumptions.slice(0, 10),
        missingInformation: [],
        rationale: `Resolved follow-up (${taskType}) for ${entities.join(', ') || 'selected entity'} (${metrics.join(', ') || 'selected metrics'}${period.fiscalYear ? `, FY ${period.fiscalYear}` : ''}).`,
        unsupportedReason: null
      };

      return {
        isFollowUp: true,
        topicSwitched,
        resolvedGoal: goal,
        appliedPreferenceKeys: appliedPrefKeys
      };
    }

    return {
      isFollowUp: false,
      topicSwitched,
      resolvedGoal: null,
      appliedPreferenceKeys: []
    };
  }
}

