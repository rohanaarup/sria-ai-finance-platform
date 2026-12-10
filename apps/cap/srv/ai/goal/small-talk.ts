/**
 * Small-talk router (G2-16b): the deterministic "fast path" in front of the model.
 *
 * A greeting such as "hello" or "hii bro" does not need a language model. Sending it to one costs seconds and tokens, and the
 * answer varies. So code recognises a SHORT, plainly social message and returns a fixed, friendly reply. No model call, no
 * tools, no SAP data, no numbers.
 *
 * Deliberately narrow: a message is small talk only when it is a greeting / thanks / goodbye / "what can you do" and carries
 * no request words. "hello, show revenue for 1000 in 2026" is NOT small talk and goes to the normal flow. Anything unusual
 * (for example "how do I cook rice?") is left to the model's general-conversation path (see GoalService), not to this list.
 */

export type SmallTalkKind = 'greeting' | 'thanks' | 'farewell' | 'help';
export interface SmallTalkMatch { kind: SmallTalkKind; text: string }

const CAPABILITIES = 'I can show revenue, expenses, net profit and profit margin for a company code and fiscal year, compare companies or periods, and explain how a metric is calculated.';
const EXAMPLE = 'Try: "expenses for company 1000 in 2026".';

const REPLIES: Record<SmallTalkKind, string> = {
  greeting: `Hi! I'm SRIA, your finance assistant. ${CAPABILITIES} ${EXAMPLE}`,
  help: `I'm SRIA, a finance assistant built on your SAP data. ${CAPABILITIES} Every figure I show is calculated from your SAP data, not guessed. ${EXAMPLE}`,
  thanks: `You're welcome! Ask me anything else about your finance figures. ${EXAMPLE}`,
  farewell: 'Goodbye! Come back any time you need your finance figures.'
};

/** Words that make a message a real request, so a leading "hi" must not swallow it. */
const REQUEST_WORDS = new Set([
  'show', 'give', 'tell', 'what', 'whats', 'how', 'why', 'when', 'where', 'who', 'which', 'can', 'could', 'would', 'will', 'please', 'plz',
  'create', 'build', 'make', 'compare', 'explain', 'list', 'get', 'open', 'change', 'add', 'remove', 'switch', 'filter', 'need', 'want', 'help',
  'revenue', 'sales', 'profit', 'margin', 'expense', 'expenses', 'expenditure', 'cost', 'costs', 'spend', 'spending', 'income', 'earnings',
  'dashboard', 'report', 'kpi', 'metric', 'metrics', 'company', 'entity', 'year', 'quarter', 'month', 'week', 'period', 'fiscal', 'data',
  'ledger', 'account', 'accounts', 'figures', 'numbers', 'cook', 'joke', 'code', 'write', 'translate', 'recipe'
]);

const GREETING_WORD = /^(hi|hello|hey|hola|yo|sup|howdy|namaste|hallo|heya|greetings|morning|afternoon|evening)$/;
const THANKS_WORD = /^(thanks|thank|thx|ty|tysm|cheers|thankyou)$/;
const FAREWELL_WORD = /^(bye|goodbye|cya|goodnight)$/;

/** lowercase, drop punctuation and emoji, collapse repeated letters ("hiii" -> "hi", "heyyy" -> "hey") */
function normalise(text: string): string[] {
  const t = text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s']/g, ' ').replace(/'/g, '').replace(/(.)\1{2,}/g, '$1$1').replace(/\s+/g, ' ').trim();
  return t ? t.split(' ') : [];
}

/** "hii"/"heey" style stretching leaves doubled letters; undouble a doubled final vowel/letter once so "hii" -> "hi", "heyy" -> "hey" */
const undouble = (w: string) => w.replace(/(.)\1+$/, '$1');

/** At most two harmless trailing words ("bro", "there", "my friend"): short, letters only, never a request word. */
function harmlessTail(tokens: string[]): boolean {
  if (tokens.length > 3) return false;
  return tokens.every((w) => /^[a-z]{1,10}$/.test(w) && !REQUEST_WORDS.has(w));
}

export function matchSmallTalk(text: string): SmallTalkMatch | null {
  const raw = (text ?? '').trim();
  if (!raw || raw.length > 60) return null;
  const tokens = normalise(raw);
  if (!tokens.length || tokens.length > 7) return null;
  const joined = tokens.join(' ');

  // identity / capability questions
  if (/^(what|how) (can|could|do|does|would) (you|u|sria|this bot|this tool|this) (really )?(do|help|offer|assist)( me| for me| with| me with| us| here| today| please){0,2}$/.test(joined)) {
    return { kind: 'help', text: REPLIES.help };
  }
  if (/^(who are you|what are you|who r u|what do you do|what can you do|what can you help with|what can you help me with|how can you help|how can you help me|what is sria|what is this|help|help me|menu|options)$/.test(joined)) {
    return { kind: 'help', text: REPLIES.help };
  }
  if (/^(how are you|how r u|how are you doing|hows it going|whats up|how do you do)$/.test(joined)) {
    return { kind: 'greeting', text: `I'm doing well, thank you! ${CAPABILITIES} ${EXAMPLE}` };
  }
  if (/^(good morning|good afternoon|good evening|good day|good night)( .*)?$/.test(joined) && harmlessTail(tokens.slice(2))) {
    return { kind: joined.startsWith('good night') ? 'farewell' : 'greeting', text: joined.startsWith('good night') ? REPLIES.farewell : REPLIES.greeting };
  }

  const first = undouble(tokens[0]!);
  const rest = tokens.slice(1);
  if (GREETING_WORD.test(first) && harmlessTail(rest)) return { kind: 'greeting', text: REPLIES.greeting };
  if (THANKS_WORD.test(first) && (rest.length === 0 || (rest[0] === 'you' && harmlessTail(rest.slice(1))) || harmlessTail(rest))) return { kind: 'thanks', text: REPLIES.thanks };
  if (FAREWELL_WORD.test(first) && harmlessTail(rest)) return { kind: 'farewell', text: REPLIES.farewell };
  if (tokens[0] === 'see' && rest[0] === 'you' && harmlessTail(rest.slice(1))) return { kind: 'farewell', text: REPLIES.farewell };
  return null;
}
