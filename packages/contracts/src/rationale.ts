/**
 * Step rationale sanitizer (G2-16).
 *
 * A "rationale" is a one-sentence, plain-language "why" that a model may attach to a plan step so
 * a person can follow the plan. It is DISPLAY TEXT ONLY and is NEVER used for any decision:
 * the plan validator, policy engine, approvals and budgets must ignore it. It is also not a
 * security boundary: it only removes the kinds of content that must never reach a screen, a log or
 * an event (markup, links, e-mail addresses, secret-looking tokens, money amounts and other
 * figures). Numbers shown to users come only from deterministic code, never from model text.
 *
 * Pure function, no I/O, never throws.
 */

export const RATIONALE_MAX_LENGTH = 200;

export interface SanitizeRationaleOptions {
  /** Short identifiers that may stay verbatim (for example company codes such as "1000"). */
  allowedIdentifiers?: readonly string[];
}

const CURRENCY_CODES = 'USD|EUR|GBP|INR|JPY|CNY|AUD|CAD|CHF|SGD|AED|Rs';
const MAGNITUDE = 'k|m|mn|bn|b|thousand|million|billion|trillion|lakh|lakhs|crore|crores|percent';
const TLDS = 'com|net|org|io|dev|co|in|de|uk|us|biz|info|app|ai|cloud|xyz|ru|cn|me|edu|gov';

// Control characters, zero-width and bidirectional-override characters.
const HIDDEN = new RegExp('[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]', 'g');
const TAGS = /<[^>]*>?/g;
const URLS = /\b(?:https?|ftp|file|data|javascript|vbscript):[^\s]*|\bwww\.[^\s]+/gi;
const EMAILS = /[^\s@<>()]+@[^\s@<>()]+/g;
const BARE_DOMAINS = new RegExp(`\\b(?:[a-z0-9-]+\\.)+(?:${TLDS})\\b(?:/[^\\s]*)?`, 'gi');
// Long opaque tokens (keys, hashes, base64 blobs) of 24+ characters.
const SECRETISH = /[A-Za-z0-9_\-+/=]{24,}/g;
const MARKUP_CHARS = /[<>`{}[\]\\|*#~^]/g;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isYear(core: string): boolean {
  return /^(?:19|20)\d{2}$/.test(core);
}

/**
 * Returns a redacted, single-line "why" of at most 200 characters (empty string when nothing safe
 * remains). Never use the result to make a decision.
 */
export function sanitizeRationale(text: unknown, opts: SanitizeRationaleOptions = {}): string {
  if (typeof text !== 'string' || text.length === 0) return '';
  // Bound the work done on hostile, very large input before any regex runs.
  let s = text.slice(0, 4000).normalize('NFKC');

  s = s.replace(HIDDEN, ' ');
  s = s.replace(/\s+/g, ' ');
  s = s.replace(TAGS, ' ');
  s = s.replace(URLS, ' ').replace(EMAILS, ' ').replace(BARE_DOMAINS, ' ');
  s = s.replace(SECRETISH, ' ');

  const allowed = [...new Set((opts.allowedIdentifiers ?? []).map((x) => String(x).trim()).filter((x) => x.length > 0 && x.length <= 20))]
    .sort((a, b) => b.length - a.length);
  const allowedLower = new Set(allowed.map((x) => x.toLowerCase()));
  const allowedAlt = allowed.length ? `(?<![\\w])(?:${allowed.map(escapeRe).join('|')})(?![\\w])` : '';

  // 1) numbers carrying money / magnitude / percent context  2) allowed identifiers  3) plain numbers
  const money =
    `(?:[$\\u20ac\\u00a3\\u00a5\\u20b9]\\s*\\d[\\d,._']*(?:\\s*(?:${MAGNITUDE})\\b)?` +
    `|(?:${CURRENCY_CODES})\\.?\\s*\\d[\\d,._']*(?:\\s*(?:${MAGNITUDE})\\b)?` +
    `|\\d[\\d,._']*\\s*(?:%|(?:${MAGNITUDE})\\b|(?:${CURRENCY_CODES})\\b))`;
  const plain = `\\d[\\d,._']*`;
  const re = new RegExp([money, allowedAlt, plain].filter(Boolean).join('|'), 'gi');

  s = s.replace(re, (m: string) => {
    if (allowedLower.has(m.toLowerCase())) return m;
    const isPlain = /^\d[\d,._']*$/.test(m);
    if (!isPlain) return ' ';
    const core = m.replace(/[.,_']+$/, ''); // sentence punctuation after a number is not part of it
    const tail = m.slice(core.length);
    if (allowedLower.has(core.toLowerCase())) return m;
    if (isYear(core)) return m;
    if (/^\d{1,2}$/.test(core)) return m; // tiny counts such as "step 2" carry no financial figure
    return ' ' + tail;
  });

  s = s.replace(MARKUP_CHARS, ' ');
  s = s.replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/^[\s,.;:!?-]+/, '').trim();

  const chars = Array.from(s);
  if (chars.length > RATIONALE_MAX_LENGTH) s = chars.slice(0, RATIONALE_MAX_LENGTH).join('').trimEnd();
  return s;
}
