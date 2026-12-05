/**
 * Phrases that make outreach read as generic or machine-written.
 * Matching is case-insensitive and on word boundaries, so "dynamic" does not flag "aerodynamics".
 */

interface ClichePattern {
  /** Human-readable phrase, shown to the user and fed to the writing prompt. */
  phrase: string;
  /** Optional regex source when the phrase needs variants (inflections, spelling). */
  pattern?: string;
}

const CLICHES: ClichePattern[] = [
  { phrase: 'delve', pattern: 'delv(?:e|es|ed|ing)' },
  { phrase: 'testament' },
  { phrase: 'tapestry' },
  { phrase: 'synergy', pattern: 'synerg(?:y|ies|istic)' },
  { phrase: 'leverage', pattern: 'leverag(?:e|es|ed|ing)' },
  { phrase: 'passionate about' },
  { phrase: 'thrilled to' },
  { phrase: 'excited to' },
  { phrase: 'dynamic' },
  { phrase: 'fast-paced', pattern: 'fast[- ]paced' },
  { phrase: "in today's", pattern: "in today[’']s" },
  { phrase: 'I hope this email finds you well', pattern: 'i hope (?:this|my) (?:email|message|note) finds you(?: well)?' },
  { phrase: 'I am writing to', pattern: "i(?: am|[’']m) writing to" },
  { phrase: 'I am reaching out', pattern: "i(?: am|[’']m) reaching out" },
  { phrase: 'please consider me' },
  { phrase: 'attached my resume', pattern: '(?:attach(?:ed)? my (?:resume|cv)|please find attached)' },
  { phrase: 'touch base' },
  { phrase: 'circle back' },
  { phrase: 'move the needle' },
  { phrase: 'low-hanging fruit', pattern: 'low[- ]hanging fruit' },
  { phrase: 'bandwidth' },
  { phrase: 'paradigm shift' },
  { phrase: 'thought leader', pattern: 'thought leader(?:ship)?' },
  { phrase: 'game-changer', pattern: 'game[- ]chang(?:er|ing)' },
  { phrase: 'cutting-edge', pattern: 'cutting[- ]edge' },
  { phrase: 'best-in-class', pattern: 'best[- ]in[- ]class' },
  { phrase: 'world-class', pattern: 'world[- ]class' },
  { phrase: 'rockstar', pattern: 'rock ?stars?' },
  { phrase: 'ninja' },
  { phrase: 'perfect fit' },
  { phrase: 'aligns perfectly', pattern: 'aligns? perfectly' },
  { phrase: 'aligns with', pattern: 'aligns? (?:well |closely )?with' },
  { phrase: 'resonates with me', pattern: 'resonated? (?:deeply )?with me' },
  { phrase: 'unique opportunity' },
  { phrase: 'embark' },
  { phrase: 'esteemed' },
  { phrase: 'look no further' },
  { phrase: 'navigate the complexities' },
  { phrase: 'hit the ground running', pattern: 'hit the ground(?: running)?' },
  { phrase: 'proven track record', pattern: 'proven (?:track )?record' },
  { phrase: 'demonstrated my ability', pattern: 'demonstrat(?:ed|es|ing) (?:my|your) ability' },
  { phrase: 'results-driven', pattern: 'results[- ]driven' },
  { phrase: 'value-add', pattern: 'value[- ]add' },
  { phrase: 'deep dive' },
  { phrase: 'how I can contribute', pattern: "how i(?: can|[’']d| could| might| would) (?:best )?(?:contribute|add value)" },
  { phrase: 'I would love to', pattern: "i(?: would|[’']d) love to" },
  { phrase: 'I would welcome the chance', pattern: "i(?: would|[’']d) welcome the (?:chance|opportunity)" },
];

const COMPILED = CLICHES.map((c) => ({
  phrase: c.phrase,
  regex: new RegExp(`(?<![\\w-])(?:${c.pattern ?? escapeRegex(c.phrase)})(?![\\w-])`, 'i'),
}));

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Phrases to avoid, for prompts. */
export const CLICHE_PHRASES: readonly string[] = CLICHES.map((c) => c.phrase);

/** Returns the cliché phrases present in the text, in list order, without duplicates. */
export function findCliches(text: string): string[] {
  if (!text) return [];
  return COMPILED.filter((c) => c.regex.test(text)).map((c) => c.phrase);
}
