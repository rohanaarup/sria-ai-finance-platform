/**
 * Sensitive-Data Filter & Storage Audit Scanner (G2-07, §10, Decision D-13).
 *
 * Applies pattern + allowlist filtering to EVERY string or structured record
 * before it can be persisted into Conversations, Turns, ConversationSummaries,
 * or UserPreferences.
 *
 * Rules:
 *  - Reuses the G2-04 PII/secret/amount/ID redaction pipeline.
 *  - Additionally strips/rejects raw SAP journal/ledger terms and field names
 *    (`GLAccount`, `AccountingDocument`, `PostingDate`, `JournalEntry`, etc.).
 *  - Never permits amounts, decimal financial figures, raw rows, full tool
 *    outputs, or cross-tenant/user tokens in persisted conversation memory.
 */
import { redact } from '../../ai/gateway/redaction.ts';
import { leaksSecretsOrPrompt, neutralizeUserText } from '../../ai/goal/injection-guard.ts';

export interface SensitiveFilterOptions {
  tenantId?: string;
  userId?: string;
  /** Explicitly allowlisted identifiers (e.g. tenant company codes '1000', '2000', metric ids). */
  allowedIdentifiers?: readonly string[];
  /** Numbers >= 1000 explicitly allowed (defaults to years 2000-2100 and allowedIdentifiers). */
  allowedNumbers?: readonly number[];
  /** Whether to scrub standalone decimal numbers (e.g. 34.29%, 120000.00). Default true for memory persistence. */
  scrubDecimals?: boolean;
}

export const BANNED_RAW_LEDGER_KEYS: readonly RegExp[] = [
  /^GLAccount$/i,
  /^AccountingDocument$/i,
  /^PostingDate$/i,
  /^JournalEntry/i,
  /^rawRecords$/i,
  /^journalEntries$/i,
  /^ledgerLines$/i,
  /^debitCredit$/i,
  /^fullToolOutput$/i,
  /^toolOutputRaw$/i
];

const RAW_LEDGER_TEXT_RE = /\b(GLAccount|AccountingDocument|PostingDate|I_JournalEntryItemBasic|A_JournalEntryItemBasic|rawRecords|journalEntries|ledgerLines)\b/gi;
const DECIMAL_OR_PCT_RE = /(?<![\w.])\d+(?:\.\d+)\s*%?(?![\w.])/g;
const CURRENCY_AMOUNT_RE = /(?:[$€£¥₹]\s?\d[\d,.]*|\b\d[\d,.]*\s?(?:USD|EUR|GBP|JPY|CHF|CAD|AUD|INR)\b)/gi;
const STANDALONE_LARGE_INT_RE = /(?<![A-Za-z0-9_.-])\d{3,}(?![A-Za-z0-9_.-])/g;
const TENANT_ID_RE = /\bTENANT[-_][A-Za-z0-9_-]{1,32}\b|\bORG_[A-Za-z0-9_-]{2,32}\b/gi;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isSafeYear(s: string): boolean {
  if (!/^\d{4}$/.test(s)) return false;
  const n = Number(s);
  return n >= 2000 && n <= 2100;
}

export function sanitizeTextForMemory(
  input: string,
  opts: SensitiveFilterOptions = {}
): { text: string; redactedCount: number; flags: string[] } {
  const allowedIds = new Set((opts.allowedIdentifiers ?? []).map((s) => s.trim()).filter(Boolean));
  const allowedNums = new Set(opts.allowedNumbers ?? []);
  const flags: string[] = [];
  let count = 0;

  let out = neutralizeUserText(input ?? '');

  // 1. Apply core G2-04 redaction (secrets, emails, IBANs, cards, phones, formatted amounts, prefixed IDs)
  const red = redact(out, { allowedIdentifiers: [...allowedIds] });
  out = red.text;
  for (const [kind, n] of Object.entries(red.report.counts)) {
    count += n;
    flags.push(`${kind}:${n}`);
  }

  // 2. Scrub raw SAP ledger / table symbols
  out = out.replace(RAW_LEDGER_TEXT_RE, () => {
    count += 1;
    flags.push('RAW_LEDGER_TERM');
    return '[LEDGER_TERM_REDACTED]';
  });

  // 3. Scrub residual currency amounts
  out = out.replace(CURRENCY_AMOUNT_RE, () => {
    count += 1;
    flags.push('CURRENCY_AMOUNT');
    return '[AMOUNT_REDACTED]';
  });

  // 4. Scrub decimal figures & percentages unless disabled (e.g. 34.29%, 123.45)
  if (opts.scrubDecimals !== false) {
    out = out.replace(DECIMAL_OR_PCT_RE, (m) => {
      const numericPart = Number(m.replace('%', ''));
      if (Number.isFinite(numericPart) && allowedNums.has(numericPart)) return m;
      count += 1;
      flags.push('DECIMAL_VALUE');
      return '[FIGURE_REDACTED]';
    });
  }

  // 5. Scrub standalone 3+ digit numbers that are NOT allowlisted years, company codes, or explicitly allowed numbers
  out = out.replace(STANDALONE_LARGE_INT_RE, (m) => {
    if (isSafeYear(m) || allowedIds.has(m) || allowedNums.has(Number(m))) {
      return m;
    }
    count += 1;
    flags.push('UNALLOWLISTED_NUMBER');
    return '[NUM_REDACTED]';
  });

  // 6. Prevent cross-tenant token leakage in persisted text
  if (opts.tenantId) {
    out = out.replace(TENANT_ID_RE, (m) => {
      if (m.toUpperCase() === opts.tenantId!.toUpperCase()) return m;
      count += 1;
      flags.push('CROSS_TENANT_ID');
      return '[TENANT_REDACTED]';
    });
  }

  // 7. System prompt leakage guard
  if (leaksSecretsOrPrompt(out, '')) {
    count += 1;
    flags.push('SECRET_PATTERN');
    out = '[CONTENT_REDACTED_BY_POLICY]';
  }

  return { text: out, redactedCount: count, flags: [...new Set(flags)] };
}

/**
 * Validate a string intended for structured memory (e.g. StructuredSummary field).
 * Returns violations if disallowed amounts, identifiers, secrets, PII, cross-tenant refs,
 * or raw SAP ledger fields appear outside the explicit allowlist.
 */
export function findSensitiveViolationsInText(
  text: string,
  opts: SensitiveFilterOptions & { isReferenceIdField?: boolean } = {}
): string[] {
  const violations: string[] = [];
  if (!text) return violations;

  if (opts.isReferenceIdField) {
    if (!/^[A-Za-z0-9._:/-]{1,120}$/.test(text) && !UUID_RE.test(text)) {
      violations.push('reference_id_malformed');
    }
  }

  const allowedIds = new Set((opts.allowedIdentifiers ?? []).map((s) => s.trim()).filter(Boolean));
  const allowedNums = new Set(opts.allowedNumbers ?? []);

  // Check G2-04 sensitive patterns (secrets, email, IBAN, card, phone, amounts, prefixed IDs)
  const red = redact(text, { allowedIdentifiers: [...allowedIds] });
  if (Object.keys(red.report.counts).length > 0 && !opts.isReferenceIdField) {
    for (const kind of Object.keys(red.report.counts)) {
      violations.push(`disallowed_${kind.toLowerCase()}`);
    }
  } else if (opts.isReferenceIdField) {
    for (const kind of ['SECRET', 'EMAIL', 'IBAN', 'CARD', 'PHONE']) {
      if ((red.report.counts[kind] ?? 0) > 0) {
        violations.push(`disallowed_${kind.toLowerCase()}_in_ref`);
      }
    }
  }

  if (RAW_LEDGER_TEXT_RE.test(text)) {
    RAW_LEDGER_TEXT_RE.lastIndex = 0;
    violations.push('disallowed_raw_ledger_term');
  }

  if (!opts.isReferenceIdField) {
    if (CURRENCY_AMOUNT_RE.test(text)) {
      CURRENCY_AMOUNT_RE.lastIndex = 0;
      violations.push('disallowed_currency_amount');
    }
    if (opts.scrubDecimals !== false && DECIMAL_OR_PCT_RE.test(text)) {
      DECIMAL_OR_PCT_RE.lastIndex = 0;
      // Allow version literals like "1.0" ONLY when matched explicitly as v1.0
      const matches = text.match(DECIMAL_OR_PCT_RE) ?? [];
      for (const m of matches) {
        const n = Number(m.replace('%', ''));
        if (!allowedNums.has(n)) {
          violations.push(`disallowed_decimal:${m}`);
        }
      }
    }
    const ints = text.match(STANDALONE_LARGE_INT_RE) ?? [];
    for (const numStr of ints) {
      if (!isSafeYear(numStr) && !allowedIds.has(numStr) && !allowedNums.has(Number(numStr))) {
        violations.push(`unallowlisted_number:${numStr}`);
      }
    }
  }

  if (opts.tenantId) {
    const tenantMatches = text.match(TENANT_ID_RE) ?? [];
    for (const tm of tenantMatches) {
      if (tm.toUpperCase() !== opts.tenantId.toUpperCase()) {
        violations.push(`cross_tenant_reference:${tm}`);
      }
    }
  }

  if (leaksSecretsOrPrompt(text, '')) {
    violations.push('secret_or_prompt_delimiter_leak');
  }

  return [...new Set(violations)];
}

/**
 * Inspect any nested object (DB row, parsed JSON payload, tool digest) to prove
 * no raw SAP ledger rows, unredacted tool outputs, or banned keys exist.
 */
export function scanObjectForRawFinancialData(obj: unknown, pathPrefix = '$'): string[] {
  const issues: string[] = [];
  const visit = (val: unknown, path: string, depth: number) => {
    if (depth > 12 || val === null || val === undefined) return;
    if (Array.isArray(val)) {
      // A suspiciously large array of objects in memory tables indicates unredacted rows
      if (val.length > 50 && typeof val[0] === 'object' && val[0] !== null) {
        issues.push(`${path}:oversized_object_array(${val.length})`);
      }
      for (let i = 0; i < val.length; i++) {
        visit(val[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }
    if (typeof val === 'object') {
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (BANNED_RAW_LEDGER_KEYS.some((re) => re.test(k))) {
          issues.push(`${path}.${k}:banned_raw_ledger_key`);
        }
        visit(v, `${path}.${k}`, depth + 1);
      }
    }
  };
  visit(obj, pathPrefix, 0);
  return issues;
}

/**
 * Recursively sanitize an arbitrary JSON-serializable object for safe persistence
 * in Turns / digests without ever breaking JSON structure:
 *  - Drops banned raw ledger keys completely
 *  - Caps oversized arrays at 25 elements
 *  - Sanitizes every string leaf via `sanitizeTextForMemory`
 *  - Redacts numeric values on sensitive keys (`value`, `amount`, `total`, `balance`, etc.)
 *    or large unallowlisted numbers (> 999 outside safe years/companyCodes) cleanly as `null` or `'[REDACTED]'`.
 */
export function sanitizeObjectForMemory<T = unknown>(
  value: T,
  opts: SensitiveFilterOptions = {},
  keyName = '',
  depth = 0
): T {
  if (depth > 10 || value === null || value === undefined) return value;

  if (typeof value === 'string') {
    // Preserve clean UUIDs / short safe digest keys if not containing sensitive tokens
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      return value as T;
    }
    if (/^(?:[a-f0-9]{16,64}|step-\d+|run-[A-Za-z0-9-]+|get_[a-z_]+|analyze_[a-z_]+|compare_[a-z_]+|explain_[a-z_]+|create_[a-z_]+|modify_[a-z_]+|build_[a-z_]+|export_[a-z_]+|search_[a-z_]+|save_[a-z_]+|reopen_[a-z_]+|refresh_[a-z_]+|detect_[a-z_]+)$/i.test(value)) {
      return value as T;
    }
    return sanitizeTextForMemory(value, opts).text as T;
  }

  if (typeof value === 'number') {
    const allowedIds = new Set((opts.allowedIdentifiers ?? []).map((s) => String(s)));
    const allowedNums = new Set(opts.allowedNumbers ?? []);
    if (/^(value|amount|revenue|expenses?|profit|margin|delta|balance|price)$/i.test(keyName)) {
      return null as T;
    }
    if (!Number.isFinite(value)) return null as T;
    if (
      (value >= 2000 && value <= 2100 && Number.isInteger(value)) ||
      allowedIds.has(String(value)) ||
      allowedNums.has(value) ||
      (Number.isInteger(value) && value >= 0 && value <= 999)
    ) {
      return value as T;
    }
    return null as T;
  }

  if (typeof value === 'boolean') return value;

  if (Array.isArray(value)) {
    return value
      .slice(0, 25)
      .map((item) => sanitizeObjectForMemory(item, opts, keyName, depth + 1)) as T;
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (BANNED_RAW_LEDGER_KEYS.some((re) => re.test(k))) {
        continue;
      }
      if (/^(rows|records|items|journalEntries|rawRecords)$/i.test(k)) {
        continue;
      }
      out[k] = sanitizeObjectForMemory(v, opts, k, depth + 1);
    }
    return out as T;
  }

  return undefined as T;
}
