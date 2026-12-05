import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '@/server/db/client';
import { computeCoverageReport } from '@/server/quality/coverage';
import { runIngest } from './ingest';
import { enrichCompanies } from './enrich';
import { enabledSources, type SourceDefinition } from './registry';
import { SourceError, type RawSignal } from './types';

/**
 * Real end-to-end pipeline on live sources into in-memory databases. Run with LIVE=1.
 * The same fetched headlines go through (A) the full pipeline (rules + LLM + enrichment) and
 * (B) rules only, so the two coverage reports compare like with like. Prints 40 random signals
 * from (A) for hand labelling. ENRICH_PASSES=n runs n extra enrichment passes, a minute apart (= n later cron runs).
 */

function loadEnvFile(file: string): void {
  let text = '';
  try {
    text = readFileSync(path.join(process.cwd(), file), 'utf8');
  } catch {
    return;
  }
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function cached(sources: SourceDefinition[]): { sources: SourceDefinition[]; store: Map<string, RawSignal[]> } {
  const store = new Map<string, RawSignal[]>();
  return {
    store,
    sources: sources.map((s) => ({
      ...s,
      fetch: async (opts) => {
        try {
          const raws = await s.fetch(opts);
          store.set(s.id, raws);
          return raws;
        } catch (err) {
          if (err instanceof SourceError) store.set(s.id, err.partial);
          throw err;
        }
      },
    })),
  };
}

function replay(sources: SourceDefinition[], store: Map<string, RawSignal[]>): SourceDefinition[] {
  return sources.map((s) => ({ ...s, fetch: async () => store.get(s.id) ?? [] }));
}

async function sample(db: PGlite, n: number) {
  const { rows } = await db.query<{
    company: string; kind: string; country: string; hq: string; industry: string; extraction: string; confidence: number;
    sources: number | null; title: string;
  }>(
    `select c.name as company, s.kind, s.country, c.hq_country as hq, c.industry, s.extraction, s.confidence,
            e.sources_count as sources, s.title
       from signals s join companies c on c.id = s.company_id left join events e on e.id = s.event_id
      order by random() limit $1`,
    [n],
  );
  return rows;
}

describe.skipIf(process.env.LIVE !== '1')('live signals pipeline', () => {
  it('runs the full pipeline and reports coverage against a rules-only run on the same data', async () => {
    loadEnvFile('.env.local');
    const full = await openDatabase();
    const rulesOnly = await openDatabase();
    try {
      const { sources, store } = cached(enabledSources());
      const t0 = Date.now();
      const a = await runIngest({ triggeredBy: null }, full, { sources, timeBudgetMs: 240_000 });
      console.log(`[live] full pipeline in ${Math.round((Date.now() - t0) / 1000)}s`, JSON.stringify({ runs: a.runs, llm: a.llm, events: a.events, enriched: a.enriched }));

      const passes = Number(process.env.ENRICH_PASSES || 0);
      for (let i = 0; i < passes; i++) {
        // The free Groq tier allows ~8k tokens a minute: wait as a later cron run would.
        await new Promise((resolve) => setTimeout(resolve, 65_000));
        const r = await enrichCompanies([], full);
        console.log(`[live] extra enrichment pass ${i + 1}: ${r.enriched} companies changed`);
      }

      const b = await runIngest({ triggeredBy: null }, rulesOnly, { sources: replay(enabledSources(), store), extract: null, enrich: null });
      console.log('[live] coverage FULL', JSON.stringify(await computeCoverageReport(full), null, 1));
      console.log('[live] coverage RULES-ONLY', JSON.stringify(b.coverage, null, 1));

      const rows = await sample(full, 40);
      console.log(
        '[live] 40 random signals (company | kind | signal country | hq | industry | extraction | conf | sources | title)\n' +
          rows
            .map((r, i) => `${String(i + 1).padStart(2)}. ${r.company} | ${r.kind} | ${r.country || '-'} | ${r.hq || '-'} | ${r.industry || '-'} | ${r.extraction} | ${Number(r.confidence).toFixed(2)} | ${r.sources ?? '-'} | ${r.title}`)
            .join('\n'),
      );
      const { rows: people } = await full.query<{ company: string; name: string; title: string }>(
        `select c.name as company, p.name, p.title from company_people p join companies c on c.id = p.company_id limit 15`,
      );
      console.log('[live] people', JSON.stringify(people));
      expect(a.runs.length).toBeGreaterThan(0);
      expect(a.coverage?.signals ?? 0).toBeGreaterThan(0);
    } finally {
      await full.close();
      await rulesOnly.close();
    }
  }, 600_000);
});
