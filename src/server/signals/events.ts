import 'server-only';
import type { SignalKind } from '@/lib/database.types';
import { planEvents, reporterKey, type ClusterEvent, type ClusterSignal } from '@/lib/signals/cluster';
import { corroborationBonus, eventConfidence } from '@/lib/signals/confidence';
import type { Sql } from '@/server/db/client';

/**
 * Events: one real-world event (a funding round, an office opening) reported by one or more signals.
 * Signals of the same company and kind within 7 days (funding: amount ±15%, same round) share an event.
 * Each event keeps sources_count (distinct outlets/sources) and a confidence boosted by corroboration;
 * member signals get the same corroboration bonus on their own confidence.
 */

const WINDOW = `interval '7 days'`;

interface PendingSignal {
  id: string;
  company_id: string;
  kind: SignalKind;
  title: string;
  published_at: string;
  amount_usd: number | null;
  round: string | null;
  location: string;
}

interface EventCandidate {
  id: string;
  company_id: string;
  kind: SignalKind;
  first_seen_at: string;
  last_seen_at: string;
  amount_usd: number | null;
  round: string;
}

const toCluster = (s: PendingSignal): ClusterSignal => ({
  companyId: s.company_id,
  kind: s.kind,
  publishedAt: s.published_at,
  amountUsd: s.amount_usd === null ? null : Number(s.amount_usd),
  round: s.round,
});

/**
 * Attach signals that have no event yet (restricted to `signalIds` when given) to an existing or new event,
 * then refresh every touched event. Returns how many events were created and how many signals attached.
 */
export async function attachEvents(sql: Sql, signalIds?: string[]): Promise<{ created: number; attached: number }> {
  const pending = await sql.many<PendingSignal>(
    `select id, company_id, kind, title, published_at, amount_usd,
            nullif(metadata->>'round', '') as round,
            coalesce(nullif(metadata->>'place', ''), case when kind = 'expansion' then country else '' end, '') as location
       from signals
      where event_id is null and ($1::uuid[] is null or id = any($1::uuid[]))
      order by published_at`,
    [signalIds ?? null],
  );
  if (pending.length === 0) return { created: 0, attached: 0 };

  const companyIds = [...new Set(pending.map((s) => s.company_id))];
  const times = pending.map((s) => new Date(s.published_at).getTime());
  const existing = await sql.many<EventCandidate>(
    `select id, company_id, kind, first_seen_at, last_seen_at, amount_usd, round
       from events
      where company_id = any($1::uuid[])
        and last_seen_at >= $2::timestamptz - ${WINDOW}
        and first_seen_at <= $3::timestamptz + ${WINDOW}`,
    [companyIds, new Date(Math.min(...times)).toISOString(), new Date(Math.max(...times)).toISOString()],
  );
  const plan = planEvents(
    pending.map(toCluster),
    existing.map(
      (e): ClusterEvent => ({
        id: e.id,
        companyId: e.company_id,
        kind: e.kind,
        firstSeenAt: e.first_seen_at,
        lastSeenAt: e.last_seen_at,
        amountUsd: e.amount_usd === null ? null : Number(e.amount_usd),
        round: e.round || null,
      }),
    ),
  );

  // Create the new events, seeded from their earliest member (refreshEvents fixes the aggregates).
  const newIds: string[] = [];
  for (const group of plan.created) {
    const members = group.members.map((i) => pending[i]);
    const first = members[0];
    const row = await sql.one<{ id: string }>(
      `insert into events (company_id, kind, title, amount_usd, round, location, sources_count, confidence, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, $6, 1, 0.5, $7, $7) returning id`,
      [
        group.companyId,
        group.kind,
        first.title.slice(0, 500),
        members.find((m) => m.amount_usd !== null)?.amount_usd ?? null,
        members.find((m) => m.round)?.round ?? '',
        members.find((m) => m.location)?.location.slice(0, 120) ?? '',
        first.published_at,
      ],
    );
    if (!row) throw new Error('events: insert returned no row');
    newIds.push(row.id);
  }

  const links = plan.assignments.map((a, i) => ({ id: pending[i].id, event_id: a.event === 'existing' ? a.id : newIds[a.index] }));
  await sql.run(
    `update signals s set event_id = x.event_id
       from jsonb_to_recordset($1::jsonb) as x(id uuid, event_id uuid)
      where s.id = x.id`,
    [JSON.stringify(links)],
  );
  await refreshEvents(sql, [...new Set(links.map((l) => l.event_id))]);
  return { created: newIds.length, attached: links.length };
}

interface Member {
  id: string;
  event_id: string;
  source: string;
  outlet: string;
  published_at: string;
  amount_usd: number | null;
  base: number;
}

/**
 * Recompute sources_count, confidence, first/last seen and the amount of the given events from their
 * member signals, and give each member signal its corroboration bonus. Events left without signals are deleted.
 */
export async function refreshEvents(sql: Sql, eventIds: string[]): Promise<void> {
  if (eventIds.length === 0) return;
  const members = await sql.many<Member>(
    `select id, event_id, source, outlet, published_at, amount_usd,
            coalesce((metadata->>'base_confidence')::real, confidence) as base
       from signals where event_id = any($1::uuid[])`,
    [eventIds],
  );
  const byEvent = new Map<string, Member[]>();
  for (const m of members) byEvent.set(m.event_id, [...(byEvent.get(m.event_id) ?? []), m]);

  const eventRows: Array<{ id: string; sources: number; confidence: number; first: string; last: string; amount: number | null }> = [];
  const signalRows: Array<{ id: string; confidence: number }> = [];
  for (const [eventId, list] of byEvent) {
    const sources = new Set(list.map((m) => reporterKey(m.source, m.outlet))).size;
    const times = list.map((m) => new Date(m.published_at).getTime());
    eventRows.push({
      id: eventId,
      sources: Math.min(sources, 32_000),
      confidence: eventConfidence(list.map((m) => ({ reliability: 1, extraction: Number(m.base) })), sources),
      first: new Date(Math.min(...times)).toISOString(),
      last: new Date(Math.max(...times)).toISOString(),
      amount: list.find((m) => m.amount_usd !== null)?.amount_usd ?? null,
    });
    const bonus = corroborationBonus(sources);
    for (const m of list) signalRows.push({ id: m.id, confidence: Math.round(Number(m.base) * bonus * 100) / 100 });
  }

  if (eventRows.length > 0) {
    await sql.run(
      `update events e set sources_count = x.sources, confidence = x.confidence,
              first_seen_at = x.first, last_seen_at = x.last, amount_usd = coalesce(e.amount_usd, x.amount)
         from jsonb_to_recordset($1::jsonb) as x(id uuid, sources int, confidence real, first timestamptz, last timestamptz, amount bigint)
        where e.id = x.id`,
      [JSON.stringify(eventRows)],
    );
  }
  if (signalRows.length > 0) {
    await sql.run(
      `update signals s set confidence = x.confidence
         from jsonb_to_recordset($1::jsonb) as x(id uuid, confidence real)
        where s.id = x.id and s.confidence is distinct from x.confidence`,
      [JSON.stringify(signalRows)],
    );
  }
  const empty = eventIds.filter((id) => !byEvent.has(id));
  if (empty.length > 0) await sql.run('delete from events where id = any($1::uuid[])', [empty]);
}

/**
 * After companies were merged, the keeper may hold two events for the same real-world event
 * (one per former duplicate). Fold them: signals move to the earliest event, the others are deleted.
 */
export async function foldCompanyEvents(sql: Sql, companyId: string): Promise<number> {
  const events = await sql.many<EventCandidate>(
    `select id, company_id, kind, first_seen_at, last_seen_at, amount_usd, round
       from events where company_id = $1 order by first_seen_at, created_at`,
    [companyId],
  );
  if (events.length < 2) return 0;
  const plan = planEvents(
    events.map((e) => ({
      companyId: e.company_id,
      kind: e.kind,
      publishedAt: e.first_seen_at,
      amountUsd: e.amount_usd === null ? null : Number(e.amount_usd),
      round: e.round || null,
    })),
    [],
  );
  let folded = 0;
  const touched: string[] = [];
  for (const group of plan.created) {
    if (group.members.length < 2) continue;
    const keeper = events[group.members[0]].id;
    const others = group.members.slice(1).map((i) => events[i].id);
    await sql.run('update signals set event_id = $1 where event_id = any($2::uuid[])', [keeper, others]);
    await sql.run('delete from events where id = any($1::uuid[])', [others]);
    touched.push(keeper);
    folded += others.length;
  }
  await refreshEvents(sql, touched);
  return folded;
}
