/**
 * Headline check: how many real hiring signals does the news pipeline catch, and how many does it invent?
 *
 * Input: research/headline-eval/labels.json (400 headlines, used while changing the rules and prompt) and
 * holdout.json (200 more, labelled before any change and only used to score). All are Google News headlines
 * drawn at random, with a fixed seed, from the signal study's cache. Each is labelled by hand with the signal it
 * reports for the company it names, or none.
 *
 * Compares two pipelines:
 * - before: rules only. Until December 2026 a news headline the rules couldn't read was dropped.
 * - after: rules first; headlines they can't read but that might be a signal go to the AI model.
 *
 * Run: npm run eval:headlines   (needs GROQ_API_KEY; answers are cached in .data/research)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { companyKey } from '@/lib/signals/dedupe';
import { mightBeSignal } from '@/lib/signals/extract';
import { labelHeadline } from '@/server/research/classify';
import { extractWithLlm, LLM_EXTRACT_VERSION, supportedKind, type LlmExtraction } from '@/server/signals/llm-extract';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');

const DIR = 'research/headline-eval';
const CACHE = '.data/research/headline-eval-llm.json';
const KINDS = ['funding', 'expansion', 'leadership', 'hiring', 'growth'] as const;
type Kind = (typeof KINDS)[number] | 'none';

interface Row {
  company: string;
  title: string;
  label: Kind | 'layoff';
  alsoOk?: string[];
}

const load = (f: string): Row[] => JSON.parse(readFileSync(path.join(DIR, f), 'utf8'));
const sets = { tuning: load('labels.json'), holdout: load('holdout.json') };

const asKind = (k: string | null | undefined): Kind => ((KINDS as readonly string[]).includes(k ?? '') ? (k as Kind) : 'none');
// The app has no layoff signal, so a layoff headline should produce nothing.
const truth = (r: Row): Kind => (r.label === 'layoff' ? 'none' : r.label);
const rules = (r: Row): Kind => asKind(labelHeadline(r.title, r.company)?.kind);
const needsAi = (r: Row) => rules(r) === 'none' && mightBeSignal(r.title);
const cacheKey = (r: Row) => `${LLM_EXTRACT_VERSION}|${r.title}`;

async function readWithAi(rows: Row[]): Promise<Map<string, LlmExtraction>> {
  const cached: Record<string, LlmExtraction> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
  const todo = [...new Map(rows.filter((r) => needsAi(r) && !cached[cacheKey(r)]).map((r) => [cacheKey(r), r])).values()];
  if (todo.length > 0 && !process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY is needed for the AI half');
  mkdirSync(path.dirname(CACHE), { recursive: true });
  // One batch at a time with a pause: Groq's free tier allows about 8,000 tokens a minute.
  for (let b = 0; b < todo.length; b += 20) {
    const batch = todo.slice(b, b + 20);
    const out = await extractWithLlm(
      batch.map((r, i) => ({ id: String(i), title: r.title, source: 'news' })),
      { maxCalls: 1, deadlineMs: 120_000 },
    );
    for (const x of out) cached[cacheKey(batch[Number(x.id)])] = x;
    writeFileSync(CACHE, JSON.stringify(cached));
    console.error(`AI batch ${b / 20 + 1} of ${Math.ceil(todo.length / 20)}: ${out.length}/${batch.length} answered`);
    if (b + 20 < todo.length) await new Promise((res) => setTimeout(res, 30_000));
  }
  return new Map(Object.entries(cached));
}

interface Score {
  right: number;
  falseAlarms: number;
  missed: number;
  precision: number;
  recall: number;
  wrong: string[];
  misses: string[];
}

function score(rows: Row[], pred: (r: Row) => Kind): Score {
  let right = 0, falseAlarms = 0, missed = 0;
  const wrong: string[] = [], misses: string[] = [];
  for (const r of rows) {
    const t = truth(r), p = pred(r);
    if (t === 'none' && p === 'none') continue;
    if (p === t || (p !== 'none' && r.alsoOk?.includes(p))) right++;
    else if (p === 'none') { missed++; misses.push(`${r.title} (${t})`); }
    else {
      falseAlarms++;
      wrong.push(`${r.title} (read as ${p}${t === 'none' ? '' : `, is ${t}`})`);
      if (t !== 'none') missed++;
    }
  }
  const pct = (x: number) => Math.round(x * 1000) / 10;
  return { right, falseAlarms, missed, precision: pct(right / (right + falseAlarms || 1)), recall: pct(right / (right + missed || 1)), wrong, misses };
}

const ai = await readWithAi([...sets.tuning, ...sets.holdout]);
const aiKind = (r: Row, checked: boolean): Kind => {
  const x = ai.get(cacheKey(r));
  if (!x || !x.isOperatingCompany || companyKey(x.company) !== companyKey(r.company)) return 'none';
  // Cached answers may predate the checks in supportedKind, so apply them here too.
  return asKind(checked ? supportedKind(x.kind, r.title) : x.kind);
};
const before = (r: Row) => rules(r);
const promptOnly = (r: Row) => (needsAi(r) ? aiKind(r, false) : rules(r));
const after = (r: Row) => (needsAi(r) ? aiKind(r, true) : rules(r));

const results = Object.fromEntries(
  Object.entries(sets).map(([name, rows]) => [
    name,
    { headlines: rows.length, signals: rows.filter((r) => truth(r) !== 'none').length, sentToAi: rows.filter(needsAi).length, before: score(rows, before), promptOnly: score(rows, promptOnly), after: score(rows, after) },
  ]),
);

const row = (label: string, s: Score) => `| ${label} | ${s.right} | ${s.missed} | ${s.falseAlarms} | ${s.precision}% | ${s.recall}% |`;
const table = (name: keyof typeof sets) => {
  const r = results[name];
  return `${r.headlines} headlines, ${r.signals} of them real hiring signals. ${r.sentToAi} went to the AI model.

| How headlines are read | Caught | Missed | False alarms | Precision | Recall |
|---|---|---|---|---|---|
${row('Rules only (the old way)', r.before)}
${row('Rules, then AI', r.promptOnly)}
${row('Rules, then AI, then code checks (today)', r.after)}`;
};
const list = (items: string[]) => items.map((m) => `- ${m.replace(/\s*—\s*/g, ', ')}`).join('\n') || '- none';

const md = `# Headline check: results

This file is written by \`npm run eval:headlines\`. It counts a headline as caught only when the app finds
the right company and the right kind of news. Layoffs count as no signal. Reading real news as the wrong kind
counts twice: as a miss and as a false alarm. For what these numbers mean, see
[docs/accuracy.md](../../docs/accuracy.md).

## Test set

These 200 headlines were labelled before any change to the app, and kept aside for scoring.

${table('holdout')}

### Missed

${list(results.holdout.after.misses)}

### False alarms

${list(results.holdout.after.wrong)}

## Practice set

These 400 headlines were used while improving the app, so it does a little better on them than it would on
new headlines.

${table('tuning')}

### Missed

${list(results.tuning.after.misses)}

### False alarms

${list(results.tuning.after.wrong)}
`;

writeFileSync(path.join(DIR, 'results.md'), md);
writeFileSync(path.join(DIR, 'results.json'), JSON.stringify(results, null, 2));
console.log(md.split('### Missed')[0]);
