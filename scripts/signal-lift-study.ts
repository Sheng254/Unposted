/**
 * Signal lift study runner. Protocol: research/signal-lift-protocol.md.
 *
 *   npm run study:lift
 *
 * Collects (or reads from .data/research) the company list, job boards and news, then writes
 * research/signal-lift-results.json and research/signal-lift-results.md.
 * Optional: STUDY_DB=<path to a copy of .data/postgres> adds the boards already in our database.
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { companyKey } from '@/lib/signals/dedupe';
import { toDay, type StudyCompany, type StudyOccurrence } from '@/lib/research/lift';
import { runStudy, type KindResult, type StudyReport } from '@/lib/research/report';
import type { AtsProvider } from '@/lib/database.types';
import { labelHeadline } from '@/server/research/classify';
import { boardsInThread, Cache, fetchNews, fetchStudyBoard, hiringThreads, type BoardRef, type StudyBoard } from '@/server/research/collect';

const ROOT = process.cwd();
const cache = new Cache(path.join(ROOT, '.data/research'));
const UNIVERSE_FROM = '2024-01-01';
const UNIVERSE_TO = '2026-01-01';
const NEWS_AFTER = '2026-02-01';
const NEWS_BEFORE = '2026-11-01';
const STUDY_START = '2026-03-01';
const AMBIGUOUS_HEADLINES = 90;

const log = (...a: unknown[]) => console.log(`[study ${new Date().toISOString().slice(11, 19)}]`, ...a);

async function dbBoards(): Promise<BoardRef[]> {
  const dir = process.env.STUDY_DB;
  if (!dir) return [];
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(dir);
  const res = await db.query<{ provider: AtsProvider; token: string; name: string }>(
    `select ats_provider as provider, ats_token as token, name from companies where ats_provider in ('greenhouse','lever','ashby') and ats_token <> ''`,
  );
  await db.close();
  return res.rows.map((r) => ({ provider: r.provider, token: r.token.toLowerCase(), hnName: r.name }));
}

async function pool<T, R>(items: T[], size: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

async function main() {
  // 1. Companies
  const threads = await hiringThreads(UNIVERSE_FROM, UNIVERSE_TO);
  log(`${threads.length} "Who is hiring?" threads`);
  const refs = new Map<string, BoardRef>();
  for (const t of threads) for (const r of await boardsInThread(t.objectID, cache)) if (!refs.has(`${r.provider}:${r.token}`)) refs.set(`${r.provider}:${r.token}`, r);
  for (const r of await dbBoards()) if (!refs.has(`${r.provider}:${r.token}`)) refs.set(`${r.provider}:${r.token}`, r);
  log(`${refs.size} board links`);

  // 2. Boards
  let done = 0;
  const boards = await pool([...refs.values()], 6, async (r) => {
    const b = await fetchStudyBoard(r, cache);
    if (++done % 100 === 0) log(`boards ${done}/${refs.size}`);
    return b;
  });
  const ok = boards.filter((b) => b.status === 'ok');
  const errors = boards.filter((b) => b.status === 'error').length;
  log(`boards: ${ok.length} live, ${boards.filter((b) => b.status === 'missing').length} gone, ${errors} errors`);
  if (errors > boards.length * 0.05) throw new Error(`${errors} board fetches failed; rerun to retry them before analysing.`);

  // One board per company: the one with the most dated postings.
  const byCompany = new Map<string, StudyBoard>();
  for (const b of ok) {
    const key = companyKey(b.name);
    if (!key) continue;
    const prev = byCompany.get(key);
    if (!prev || b.postings.length > prev.postings.length) byCompany.set(key, b);
  }
  const chosen = [...byCompany.entries()].sort(([a], [b]) => a.localeCompare(b));
  log(`${chosen.length} companies after merging duplicate boards`);

  // 3. News
  const occurrences: StudyOccurrence[] = [];
  const ambiguous: string[] = [];
  const afterDay = toDay(`${NEWS_AFTER}T00:00:00Z`);
  const beforeDay = toDay(`${NEWS_BEFORE}T00:00:00Z`);
  let headlines = 0;
  for (const [i, [key, b]] of chosen.entries()) {
    const items = await fetchNews(b.name, NEWS_AFTER, NEWS_BEFORE, cache);
    if ((i + 1) % 50 === 0) log(`news ${i + 1}/${chosen.length}`);
    if (items.length >= AMBIGUOUS_HEADLINES) ambiguous.push(key);
    for (const item of items) {
      const t = Date.parse(item.pubDate);
      if (Number.isNaN(t)) continue;
      const d = Math.floor(t / 86_400_000);
      if (d < afterDay || d >= beforeDay) continue;
      const label = labelHeadline(item.title, b.name);
      if (!label) continue;
      headlines++;
      occurrences.push({ companyId: key, kind: label.kind, day: d, ...(label.country ? { country: label.country } : {}) });
    }
  }
  log(`${headlines} headlines naming a study company`);

  // 4. Analysis. Outcomes can only be counted up to the earliest board fetch.
  const fetchedDay = Math.min(...chosen.map(([, b]) => toDay(b.fetchedAt)));
  const companies: StudyCompany[] = chosen.map(([key, b]) => ({
    id: key,
    postings: b.postings.map(([d, country]) => ({ day: toDay(`${d}T00:00:00Z`), ...(country ? { country } : {}) })),
  }));
  const report = runStudy({ companies, occurrences, fetchedDay, startDay: toDay(`${STUDY_START}T00:00:00Z`), ambiguous });

  const extra = {
    universe: { threads: threads.length, board_links: refs.size, live_boards: ok.length, companies: chosen.length, ambiguous_names: ambiguous.length },
    providers: Object.fromEntries(['greenhouse', 'lever', 'ashby'].map((p) => [p, chosen.filter(([, b]) => b.provider === p).length])),
    undated_postings: chosen.reduce((s, [, b]) => s + b.undated, 0),
    headlines_naming_company: headlines,
  };
  await writeFile(path.join(ROOT, 'research/signal-lift-results.json'), JSON.stringify({ ...extra, ...report }, null, 2) + '\n');
  await writeFile(path.join(ROOT, 'research/signal-lift-results.md'), markdown(report, extra));
  log('wrote research/signal-lift-results.{json,md}');
}

// ---------------------------------------------------------------------------
// Write-up
// ---------------------------------------------------------------------------

const f = (x: number | null | undefined, digits = 2) => (x === null || x === undefined ? 'n/a' : x.toFixed(digits));
const ci = (i: { estimate: number | null; low: number | null; high: number | null }) =>
  i.estimate === null ? 'n/a' : `${f(i.estimate)} (${f(i.low)} to ${f(i.high)})`;

const LABEL: Record<string, string> = {
  all_signals: 'All hiring signals together',
  funding: 'Funding',
  expansion: 'Expansion',
  leadership: 'Leadership hire',
  growth: 'Acquisition',
  launch: 'Launch',
  hiring: 'Hiring plan',
  engineering: 'Engineering',
  layoff: 'Layoffs (should be at or below 1)',
  mention: 'Any news mention',
};

const VERDICT: Record<KindResult['verdict'], string> = {
  supported: 'Supported',
  not_supported: 'Not supported',
  unclear: 'Unclear',
  not_enough_data: 'Not enough data',
};

function markdown(r: StudyReport, extra: { universe: Record<string, number>; providers: Record<string, number>; undated_postings: number; headlines_naming_company: number }): string {
  const rows = r.kinds
    .map(
      (k) =>
        `| ${LABEL[k.kind] ?? k.kind} | ${k.treated_anchors} (${k.treated_companies}) | ${ci(k.rate_60)} | ${ci(k.placebo_rate_60)} | ${f(k.incremental_lift)} | ${ci(k.rate_90)} | ${ci(k.any_60)} | ${ci(k.same_companies_rate_60)} | ${ci(k.clear_names_rate_60)} | ${VERDICT[k.verdict]} |`,
    )
    .join('\n');
  const c = r.expansion_country;
  return `# Signal lift study: results

Generated by \`npm run study:lift\` on ${r.fetched_on}. Protocol: [signal-lift-protocol.md](signal-lift-protocol.md).
Raw numbers: [signal-lift-results.json](signal-lift-results.json).

## Data

- ${extra.universe.threads} "Who is hiring?" threads, ${extra.universe.board_links} board links, ${extra.universe.live_boards} boards still live.
- ${r.companies} companies after merging duplicate boards (Greenhouse ${extra.providers.greenhouse}, Lever ${extra.providers.lever}, Ashby ${extra.providers.ashby}). ${r.companies_with_postings} have at least one dated open posting.
- ${r.postings_with_dates} open postings with a publish date; ${extra.undated_postings} without one were dropped.
- ${extra.headlines_naming_company} headlines from ${NEWS_AFTER} to ${NEWS_BEFORE} name a study company. ${extra.universe.ambiguous_names} names returned ${AMBIGUOUS_HEADLINES}+ headlines and count as ambiguous.
- Occurrences after merging repeats within 14 days: ${Object.entries(r.occurrences)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${LABEL[k] ?? k} ${n}`)
    .join(', ')}.

## Results

Each cell is a Mantel-Haenszel ratio with its 95% cluster-bootstrap interval. 1.00 means no difference from
comparable companies in the same half-month with the same recent posting activity. Anchors are signal dates
whose 60-day window has fully passed (companies in brackets).

| Signal | Anchors | New roles, 60 days | Placebo (90 days earlier) | Incremental | New roles, 90 days | Any new role, 60 days | Same companies only | Clear names only | Verdict |
|---|---|---|---|---|---|---|---|---|---|
${rows}

Expansion into a named country (${c.treated_anchors} anchors, ${c.treated_companies} companies; ${c.countries.join(', ') || 'none'}):
new roles in that country, 60 days: ${ci(c.rate_60)}; placebo: ${ci(c.placebo_rate_60)}.

## Validity checks

- Layoffs at or below 1: ${r.validity.layoff_ok === null ? 'not enough data to check' : r.validity.layoff_ok ? 'passed' : 'FAILED'}.
- Placebo shows no lift for all signals together: ${r.validity.placebo_ok === null ? 'not enough data to check' : r.validity.placebo_ok ? 'passed' : 'FAILED'}.
- Method ${r.validity.reliable ? 'not flagged' : 'FLAGGED as unreliable: no weights change'}.
`;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});

