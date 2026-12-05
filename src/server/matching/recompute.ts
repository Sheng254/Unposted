import 'server-only';
import type { PGlite } from '@electric-sql/pglite';
import type { CompanyRow, EventRow, Json, MatchReason, ProfileRow, SignalRow } from '@/lib/database.types';
import { scoreCompany, type JobsSummary } from '@/lib/matching/score';
import { parseEventPriors, type EventPriors } from '@/lib/matching/priors';
import { withAdmin, type Sql } from '@/server/db/client';
import { generateText } from '@/server/llm/client';
import { plainDashes } from '@/lib/text';
import { findCliches, inventedAffiliation, withoutSentences } from '@/lib/checks';
import { UpstreamError } from '@/server/action-result';

const CANDIDATE_WINDOW_DAYS = 45;
const MAX_MATCHES_PER_USER = 200;
const MAX_USERS = 200;
const MAX_EXISTING = 1000;
const MAX_COMPANIES = 5000;
const MAX_SIGNALS = 10_000;
const MAX_EVENTS = 10_000;
const MAX_ROLES_PER_COMPANY = 60;
const MAX_JOB_LOCATIONS = 30;
const NEW_ROLE_DAYS = 14;
const SUMMARY_RESET_DELTA = 10;
const SUMMARY_TTL_MS = 7 * 86_400_000;
const CHUNK = 100;

interface Candidate {
  company: CompanyRow;
  signals: SignalRow[];
  events: EventRow[];
  jobs: JobsSummary | null;
}

interface Candidates {
  list: Candidate[];
  priors: EventPriors;
}

interface MatchUpsert {
  company_id: string;
  score: number;
  reasons: MatchReason[];
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

type JobAggregate = { company_id: string; open: number; new14d: number; departments: string[]; locations: string[]; remote: boolean };
type RoleSample = { company_id: string; title: string; department: string; is_new: boolean };

/** Open-role summaries (counts, departments, locations and a sample of titles) for many companies in two queries. */
export async function loadJobSummaries(sql: Sql, companyIds: string[], now: Date): Promise<Map<string, JobsSummary>> {
  if (companyIds.length === 0) return new Map();
  const newSince = new Date(now.getTime() - NEW_ROLE_DAYS * 86_400_000).toISOString();
  const [aggregates, samples] = await Promise.all([
    sql.many<JobAggregate>(
      `select company_id, count(*)::int as open,
              count(*) filter (where first_seen_at >= $2)::int as new14d,
              coalesce(array_agg(distinct department) filter (where department <> ''), '{}') as departments,
              coalesce(array_agg(distinct location) filter (where location <> ''), '{}') as locations,
              bool_or(remote) as remote
       from jobs where closed_at is null and company_id = any($1::uuid[])
       group by company_id`,
      [companyIds, newSince],
    ),
    sql.many<RoleSample>(
      `select company_id, title, department, is_new from (
         select company_id, title, department, first_seen_at >= $2 as is_new,
                row_number() over (partition by company_id order by first_seen_at desc) as rn
         from jobs where closed_at is null and company_id = any($1::uuid[])
       ) x where rn <= $3`,
      [companyIds, newSince, MAX_ROLES_PER_COMPANY],
    ),
  ]);
  const roles = groupBy(samples, (r) => r.company_id);
  return new Map(
    aggregates.map((a) => [
      a.company_id,
      {
        open: a.open,
        new14d: a.new14d,
        departments: a.departments,
        locations: a.locations.slice(0, MAX_JOB_LOCATIONS),
        remote: a.remote,
        roles: (roles.get(a.company_id) ?? []).map((r) => ({ title: r.title, department: r.department, isNew: r.is_new })),
      },
    ]),
  );
}

/** Event priors learned by the latest outcome backtest ({} until one has run with enough data). */
export async function loadEventPriors(sql: Sql): Promise<EventPriors> {
  const row = await sql.one<{ report: Json }>(`select report from quality_reports where kind = 'backtest' order by created_at desc limit 1`);
  return parseEventPriors(row?.report);
}

/** Companies with a signal in the last 45 days, with those signals, events and open roles. */
async function loadCandidates(sql: Sql, now: Date): Promise<Candidates> {
  const cutoff = new Date(now.getTime() - CANDIDATE_WINDOW_DAYS * 86_400_000).toISOString();
  const companies = await sql.many<CompanyRow>(
    'select * from companies where last_signal_at >= $1 order by last_signal_at desc limit $2',
    [cutoff, MAX_COMPANIES],
  );
  const ids = companies.map((c) => c.id);
  const [signals, events, jobs, priors] = await Promise.all([
    sql.many<SignalRow>('select * from signals where published_at >= $1 order by published_at desc limit $2', [cutoff, MAX_SIGNALS]),
    sql.many<EventRow>('select * from events where first_seen_at >= $1 order by first_seen_at desc limit $2', [cutoff, MAX_EVENTS]),
    loadJobSummaries(sql, ids, now),
    loadEventPriors(sql),
  ]);

  const signalsBy = groupBy(signals, (s) => s.company_id);
  const eventsBy = groupBy(events, (e) => e.company_id);
  return {
    priors,
    list: companies.map((company) => ({
      company,
      signals: signalsBy.get(company.id) ?? [],
      events: eventsBy.get(company.id) ?? [],
      jobs: jobs.get(company.id) ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Scoring + persistence
// ---------------------------------------------------------------------------

function rank(profile: ProfileRow, candidates: Candidates, now: Date) {
  return candidates.list
    .map(({ company, signals, events, jobs }) => {
      const result = scoreCompany({ profile, company, signals, events, jobs, priors: candidates.priors, now });
      return result ? { companyId: company.id, ...result } : null;
    })
    .filter((r): r is NonNullable<typeof r> => r !== null && r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MATCHES_PER_USER);
}

/**
 * Upserts score/reasons/computed_at. `dismissed` is never touched, so a user's dismissal survives re-scoring.
 * With `resetSummary`, the cached fit summary is cleared because the score moved enough to make it stale.
 */
async function upsertMatches(sql: Sql, userId: string, rows: MatchUpsert[], computedAt: string, resetSummary: boolean): Promise<void> {
  const reset = resetSummary ? ', fit_summary = null, fit_summary_at = null' : '';
  for (let i = 0; i < rows.length; i += CHUNK) {
    await sql.run(
      `insert into matches (user_id, company_id, score, reasons, computed_at)
       select $1, x.company_id, x.score, x.reasons, $2
       from jsonb_to_recordset($3::jsonb) as x(company_id uuid, score smallint, reasons jsonb)
       on conflict (user_id, company_id) do update set
         score = excluded.score, reasons = excluded.reasons, computed_at = excluded.computed_at${reset}`,
      [userId, computedAt, JSON.stringify(rows.slice(i, i + CHUNK))],
    );
  }
}

async function recomputeForProfile(sql: Sql, profile: ProfileRow, candidates: Candidates, now: Date): Promise<number> {
  const ranked = rank(profile, candidates, now);
  const computedAt = now.toISOString();

  const existing = await sql.many<{ company_id: string; score: number; fit_summary: string | null }>(
    'select company_id, score, fit_summary from matches where user_id = $1 limit $2',
    [profile.id, MAX_EXISTING],
  );
  const previous = new Map(existing.map((m) => [m.company_id, m]));

  const keep: MatchUpsert[] = [];
  const reset: MatchUpsert[] = [];
  for (const r of ranked) {
    const row: MatchUpsert = { company_id: r.companyId, score: r.score, reasons: r.reasons };
    const prev = previous.get(r.companyId);
    if (prev?.fit_summary && Math.abs(prev.score - r.score) > SUMMARY_RESET_DELTA) reset.push(row);
    else keep.push(row);
  }
  await upsertMatches(sql, profile.id, keep, computedAt, false);
  await upsertMatches(sql, profile.id, reset, computedAt, true);

  await deleteStale(sql, profile.id, [...previous.keys()], new Set(ranked.map((r) => r.companyId)));
  return ranked.length;
}

/** Remove matches that fell out of the set, unless the user already has outreach for that company. */
async function deleteStale(sql: Sql, userId: string, previousIds: string[], current: Set<string>): Promise<void> {
  const stale = previousIds.filter((id) => !current.has(id));
  for (let i = 0; i < stale.length; i += CHUNK) {
    await sql.run(
      `delete from matches m
       where m.user_id = $1 and m.company_id = any($2::uuid[])
         and not exists (select 1 from outreach o where o.user_id = m.user_id and o.company_id = m.company_id)`,
      [userId, stale.slice(i, i + CHUNK)],
    );
  }
}

/** Re-score every recent company for one user. Caller must have authorised the request. */
export async function recomputeMatchesForUser(userId: string, db?: PGlite): Promise<{ count: number }> {
  const now = new Date();
  return withAdmin(async (sql) => {
    const profile = await sql.one<ProfileRow>('select * from profiles where id = $1', [userId]);
    if (!profile) throw new Error(`profile ${userId} not found`);
    const candidates = await loadCandidates(sql, now);
    return { count: await recomputeForProfile(sql, profile, candidates, now) };
  }, db);
}

/** Re-score for every onboarded user (cron). Loads candidates once; one user's failure does not stop the rest. */
export async function recomputeMatchesForAllUsers(db?: PGlite): Promise<{ users: number; matches: number; failed: number }> {
  const now = new Date();
  const { profiles, candidates } = await withAdmin(
    async (sql) => ({
      profiles: await sql.many<ProfileRow>(
        'select * from profiles where onboarded_at is not null order by updated_at desc limit $1',
        [MAX_USERS],
      ),
      candidates: await loadCandidates(sql, now),
    }),
    db,
  );

  let matches = 0;
  let failed = 0;
  for (const profile of profiles) {
    try {
      // One transaction per user, so a failure rolls back only that user's changes.
      matches += await withAdmin((sql) => recomputeForProfile(sql, profile, candidates, now), db);
    } catch (err) {
      failed++;
      console.error(`[matching] recompute failed for ${profile.id}:`, err instanceof Error ? err.message : err);
    }
  }
  return { users: profiles.length, matches, failed };
}

// ---------------------------------------------------------------------------
// Fit summary (LLM, cached on the match row)
// ---------------------------------------------------------------------------

const FIT_SYSTEM = [
  'You help a job seeker understand why a specific company might need someone like them right now.',
  'Write 2 or 3 plain sentences in the second person ("you"). Sentence one: why this company may need someone like them now, tied to a specific signal.',
  'Then: the single most credible angle to lead with in a short note, tied to a specific item from their background.',
  'Use only facts given below. Never invent numbers, customers, products, people, team plans or job openings. If the evidence is thin, say so plainly.',
  'Read each signal for what it actually says. A post for one specific job is about that team only: never stretch a security, engineering or sales opening into a need for the candidate\'s kind of work. Pick the signal closest to the candidate\'s field; if none is close, say the link is indirect.',
  'Say what a signal usually means ("a jump in open roles usually means..."), never what the company needs, plans or wants.',
  'The candidate has never worked at the company unless it appears in their Experience list. Their achievements happened at their own past employers: say "you set up a regional HQ before", never "you set up <Company>\'s HQ" or "your time at <Company>".',
  'No greetings, lists, headings, markdown or quotes. No em dashes. Write like a thoughtful person, not a press release. Under 90 words.',
  'Avoid clichés and filler: passionate, synergy, rockstar, ninja, leverage, cutting-edge, game-changer, perfect fit, dream, excited, thrilled, unique opportunity, fast-paced, hit the ground running, proven track record, demonstrate your ability. Sound like a friend who knows the industry, not a recruiter.',
].join(' ');

function candidateBlock(p: ProfileRow): string {
  const roles = (p.experience ?? []).slice(0, 3).map((e) => {
    const highlights = (e.highlights ?? []).slice(0, 2).map((h) => `    - ${h}`).join('\n');
    return `  - ${e.title} at ${e.company} (${e.start}–${e.end || 'present'})${highlights ? `\n${highlights}` : ''}`;
  });
  return [
    `Headline: ${p.headline || 'n/a'}`,
    `Years of experience: ${p.years_experience}`,
    `Summary: ${p.summary.slice(0, 600) || 'n/a'}`,
    `Skills: ${p.skills.slice(0, 20).join(', ') || 'n/a'}`,
    `Target roles: ${p.target_roles.join(', ') || 'n/a'}`,
    `Experience:\n${roles.join('\n') || '  n/a'}`,
  ].join('\n');
}

function companyBlock(c: CompanyRow, signals: SignalRow[]): string {
  const lines = signals.map((s) => `  - [${s.published_at.slice(0, 10)}] (${s.kind}, via ${s.source}) ${s.title}${s.summary ? ` — ${s.summary.slice(0, 200)}` : ''}`);
  return [
    `Name: ${c.name}`,
    `Industry: ${c.industry || 'unknown'}`,
    `Description: ${c.description || 'unknown'}`,
    `Location: ${[c.hq_city, c.hq_country].filter(Boolean).join(', ') || c.location || 'unknown'}`,
    `Tags: ${c.tags.slice(0, 12).join(', ') || 'none'}`,
    `Recent public signals:\n${lines.join('\n') || '  none'}`,
  ].join('\n');
}

function cleanSummary(text: string): string {
  return plainDashes(text).replace(/^["'\s]+|["'\s]+$/g, '').replace(/\*\*|__|^#+\s*/gm, '').replace(/\s+/g, ' ').trim().slice(0, 700);
}

/** Cached for 7 days on the match row; otherwise generated from the profile, company and its real signals. */
export async function getOrCreateFitSummary(userId: string, companyId: string, db?: PGlite): Promise<string> {
  const { match, profile, company, signals } = await withAdmin(
    async (sql) => ({
      match: await sql.one<{ fit_summary: string | null; fit_summary_at: string | null }>(
        'select fit_summary, fit_summary_at from matches where user_id = $1 and company_id = $2',
        [userId, companyId],
      ),
      profile: await sql.one<ProfileRow>('select * from profiles where id = $1', [userId]),
      company: await sql.one<CompanyRow>('select * from companies where id = $1', [companyId]),
      signals: await sql.many<SignalRow>(
        'select * from signals where company_id = $1 order by published_at desc limit 8',
        [companyId],
      ),
    }),
    db,
  );
  if (match?.fit_summary && match.fit_summary_at && Date.now() - new Date(match.fit_summary_at).getTime() < SUMMARY_TTL_MS) {
    return match.fit_summary;
  }
  if (!profile) throw new UpstreamError('Your profile could not be loaded. Refresh the page and try again.');
  if (!company) throw new UpstreamError('That company is no longer available.');

  const prompt = `CANDIDATE\n${candidateBlock(profile)}\n\nCOMPANY\n${companyBlock(company, signals)}\n\nWrite the 2–3 sentences now.`;
  let summary = cleanSummary(
    await generateText({ purpose: 'fit-summary', userId, tier: 'smart', temperature: 0.4, maxTokens: 400, system: FIT_SYSTEM, prompt }),
  );
  // One rewrite pass when the model slips into stock phrases or credits the candidate with work at this company.
  const employers = (profile.experience ?? []).map((e) => e.company);
  const problemsIn = (text: string) => {
    const out: string[] = [];
    const stock = findCliches(text);
    if (stock.length) out.push(`It uses these stock phrases: ${stock.map((p) => `"${p}"`).join(', ')}. Say the same thing in plain words.`);
    const claims = inventedAffiliation(text, company.name, employers);
    if (claims.length) {
      out.push(
        `The candidate never worked at ${company.name}; their experience was at other employers. Rewrite this so it does not say or imply they did: ${claims.map((c) => `"${c}"`).join(' ')}`,
      );
    }
    return out;
  };
  const problems = problemsIn(summary);
  if (problems.length > 0) {
    try {
      const rewritten = cleanSummary(
        await generateText({
          purpose: 'fit-summary',
          userId,
          tier: 'smart',
          temperature: 0.3,
          maxTokens: 400,
          system: FIT_SYSTEM,
          prompt: `${prompt}\n\nFix your last version:\n${problems.map((p) => `- ${p}`).join('\n')}\n\nLast version:\n${summary}`,
        }),
      );
      if (problemsIn(rewritten).length <= problems.length) summary = rewritten;
    } catch (err) {
      console.error('[matching] fit summary rewrite failed', err instanceof Error ? err.message : err);
    }
  }
  // Never show a made-up link between the candidate and this company, even if the rewrite kept it.
  const stillClaimed = inventedAffiliation(summary, company.name, employers);
  if (stillClaimed.length) summary = withoutSentences(summary, stillClaimed);

  if (match) {
    try {
      await withAdmin(
        (sql) =>
          sql.run('update matches set fit_summary = $3, fit_summary_at = now() where user_id = $1 and company_id = $2', [
            userId,
            companyId,
            summary,
          ]),
        db,
      );
    } catch (err) {
      console.error('[matching] could not cache fit summary', err instanceof Error ? err.message : err);
    }
  }
  return summary;
}
