/**
 * Catches AI text that credits the candidate with past work at the target company when their résumé never
 * names it ("you already set up Wise's Singapore headquarters", "I grew the team at Wise").
 * Forward-looking lines ("you could do the same for Wise") are fine and are not flagged.
 */

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const norm = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** True when one of the candidate's employers is this company (so a claim about working there may be real). */
export function workedAt(companyName: string, employers: Array<string | null | undefined>): boolean {
  const target = norm(companyName);
  if (!target) return false;
  return employers.some((e) => {
    const n = norm(e ?? '');
    return n !== '' && (n === target || ` ${n} `.includes(` ${target} `));
  });
}

const SUBJECT = String.raw`(?:you|i)(?:[’']ve)?(?:\s+(?:have|had|already|previously|once|personally|actually))*`;
const DID =
  String.raw`(?:set\s+up|built|led|ran|grew|scaled|launched|opened|managed|delivered|founded|co-?founded|worked|helped|created|established|oversaw|headed|started|shipped|hired|cut|redesigned|rolled\s+out|stood\s+up)`;

export function inventedAffiliation(text: string, companyName: string, employers: Array<string | null | undefined>): string[] {
  const name = companyName.trim();
  if (name.length < 2 || workedAt(name, employers)) return [];
  const company = escape(name);
  const owned = String.raw`${company}(?:[’']s)?\b`;
  const claim = new RegExp(
    [
      // "you already set up Wise's Singapore HQ", "I grew the team at Wise", "you've worked with Wise"
      String.raw`\b${SUBJECT}\s+${DID}\b[^.;!?]{0,80}?(?:\b${company}[’']s\b|\b(?:at|for|with|inside|within)\s+${owned})`,
      // "your time at Wise", "your work for Wise", "during your years with Wise"
      String.raw`\b(?:your|my)\s+(?:time|work|role|years|tenure|stint|experience|days)\s+(?:at|with|for|inside)\s+${owned}`,
      // "as Wise's head of ops, you…", "as a former Wise employee"
      String.raw`\bas\s+(?:a\s+)?(?:former\s+|ex-)?${company}(?:[’']s)?\s+(?:employee|alum|alumna|alumnus|head|lead|manager|director|engineer|staff)`,
    ].join('|'),
    'iu',
  );
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  return sentences.filter((s) => claim.test(s));
}

/** Text with every flagged sentence removed (used only when a rewrite still makes the claim). */
export function withoutSentences(text: string, sentences: string[]): string {
  let out = text;
  for (const s of sentences) out = out.replace(s, '');
  return out.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,])/g, '$1').trim();
}
