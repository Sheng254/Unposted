import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceError } from '../types';
import { countryCodeFor, displayCase, headlinePlace, resolvePlace } from './places';
import {
  buildNewsFeeds,
  extractExpansion,
  fetchNewsSignals,
  MAX_FEEDS_PER_RUN,
  selectFeedsForRun,
  targetsFromProfiles,
  toRawSignal as newsToRaw,
} from './news';
import { fetchSignals as fetchRss } from './rss';
import { fetchSignals as fetchHnHiring, parseHiringHeader } from './hn-hiring';
import { fetchSignals as fetchSec, parseFormD, secIndustry } from './sec';
import { toRawSignal as hnToRaw, type Hit } from './hackernews';

/** Payloads below are written for these tests in the shape each provider returns; nothing is fetched. */

const NOW = Date.now();
const rfc822 = (hoursAgo: number) => new Date(NOW - hoursAgo * 3600_000).toUTCString();
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * 3600_000).toISOString();

function rssItem(title: string, link: string, hoursAgo: number, extra = ''): string {
  return `<item><title><![CDATA[${title}]]></title><link>${link}</link><pubDate>${rfc822(hoursAgo)}</pubDate>${extra}</item>`;
}
function rss(items: string[]): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items.join('')}</channel></rss>`;
}

type Handler = (url: string) => { status?: number; body: string } | undefined;
function stubFetch(handler: Handler) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const r = handler(url);
    if (!r) return new Response('not found', { status: 404 });
    return new Response(r.body, { status: r.status ?? 200 });
  });
}

const opts = (sinceHours: number) => ({ signal: new AbortController().signal, sinceHours });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('places (taxonomy-backed)', () => {
  it('restores display case for taxonomy terms', () => {
    expect(displayCase('são paulo')).toBe('São Paulo');
    expect(displayCase('uk')).toBe('UK');
    expect(displayCase('u.s.')).toBe('U.S.');
    expect(displayCase('washington, d.c.')).toBe('Washington, D.C.');
    expect(displayCase('rio de janeiro')).toBe('Rio de Janeiro');
  });

  it('resolves cities, states and countries', () => {
    expect(resolvePlace('Austin, TX')).toEqual({ country: 'US', city: 'Austin' });
    expect(resolvePlace('Berlin')).toEqual({ country: 'DE', city: 'Berlin' });
    expect(resolvePlace('Seattle, San Francisco, New York City')).toEqual({ country: 'US' });
    expect(resolvePlace('London or Berlin')).toBeNull();
    expect(resolvePlace('Join us today')).toBeNull();
    expect(countryCodeFor('Remote (UK)')).toBe('GB');
    expect(countryCodeFor('sg')).toBe('SG');
    expect(headlinePlace('Singaporean fintech Nium raises $50M', 'Nium')?.country).toBe('SG');
    expect(headlinePlace('Berlin-based Acme raises €5M', 'Acme')).toEqual({ country: 'DE', city: 'Berlin' });
  });

  it('ignores ambiguous terms in headlines', () => {
    expect(resolvePlace('Latin America')).toBeNull();
    expect(resolvePlace('Georgia')).toBeNull();
  });
});

describe('news feeds', () => {
  const targets = targetsFromProfiles([
    { target_locations: ['Singapore', 'Remote'], home_country: 'SG', target_industries: ['Financial services', 'Healthcare'] },
    { target_locations: ['London'], home_country: 'sg', target_industries: ['Financial services'] },
  ]);

  it('derives countries and industry terms from profiles, most targeted first', () => {
    expect(targets.countries).toEqual(['SG', 'GB']);
    expect(targets.industries).toEqual(['bank', 'healthcare']);
  });

  it('builds base, targeted country × industry and non-tech feeds', () => {
    const feeds = buildNewsFeeds(targets);
    expect(feeds.slice(0, 8).every((f) => f.key.startsWith('base:'))).toBe(true);
    expect(feeds.some((f) => f.key === 'country:SG:expansion' && f.locale.gl === 'SG')).toBe(true);
    expect(feeds.some((f) => f.key === 'country-industry:SG:bank')).toBe(true);
    expect(feeds.some((f) => f.key === 'industry:manufacturing:funding')).toBe(true);
    expect(new Set(feeds.map((f) => f.key)).size).toBe(feeds.length);
  });

  it('caps feeds per run and rotates deterministically', () => {
    const feeds = buildNewsFeeds(targets);
    const a = selectFeedsForRun(feeds, 100);
    const b = selectFeedsForRun(feeds, 100);
    const c = selectFeedsForRun(feeds, 101);
    expect(a).toHaveLength(MAX_FEEDS_PER_RUN);
    expect(a.map((f) => f.key)).toEqual(b.map((f) => f.key));
    expect(a.slice(0, 16).map((f) => f.key)).toEqual(c.slice(0, 16).map((f) => f.key));
    expect(a.slice(16).map((f) => f.key)).not.toEqual(c.slice(16).map((f) => f.key));
  });

  it('parses expansion headlines with a city', () => {
    expect(extractExpansion('Stripe opens new office in Singapore')).toMatchObject({ companyName: 'Stripe', kind: 'expansion', place: 'Singapore' });
    expect(extractExpansion('Acme Health to hire 300 nurses in Manchester')).toMatchObject({ kind: 'hiring', jobs: 300, place: 'Manchester' });
    const raw = newsToRaw(
      { title: 'Wise opens new engineering hub in Austin, Texas - Reuters', link: 'https://n.example/1', pubDate: rfc822(2), source: 'Reuters' },
      NOW - 48 * 3600_000,
    );
    expect(raw).toMatchObject({ kind: 'expansion', companyName: 'Wise', companyCountry: 'US', locationSource: 'article', outlet: 'Reuters' });
    expect(raw?.companyCity).toBe('Austin');
  });

  it('passes headlines the rules cannot read to the AI model, without a company, and drops noise', () => {
    const since = NOW - 48 * 3600_000;
    const unread = newsToRaw({ title: 'Cognition AI valued at $48bn after $2bn Series E financing - FT', link: 'https://n.example/3', pubDate: rfc822(2), source: 'FT' }, since);
    expect(unread).toMatchObject({ companyName: '', extractionConfidence: 0, title: 'Cognition AI valued at $48bn after $2bn Series E financing' });
    expect(newsToRaw({ title: 'Wisconsin Point Dune Restoration - WPR', link: 'https://n.example/4', pubDate: rfc822(2), source: 'WPR' }, since)).toBeNull();
  });

  it('does not assert the feed country as HQ when the headline names no place', () => {
    const raw = newsToRaw(
      { title: 'Nimbus raises $12 million Series A', link: 'https://n.example/2', pubDate: rfc822(3), source: 'The Straits Times' },
      NOW - 48 * 3600_000,
      { country: 'SG' },
    );
    expect(raw).toMatchObject({ kind: 'funding', amountUsd: 12_000_000, metadata: { feed_country: 'SG' } });
    expect(raw?.companyCountry).toBeUndefined();
  });

  it('fetches feeds and keeps the good ones when some are blocked', async () => {
    let calls = 0;
    stubFetch((url) => {
      if (!url.startsWith('https://news.google.com/rss/search')) return undefined;
      calls++;
      if (calls === 2) return { body: '<html><title>Sorry...</title></html>' };
      return {
        body: rss([
          rssItem('Nimbus raises $12 million Series A - TechCrunch', `https://n.example/nimbus-${calls}`, 3, '<source url="https://techcrunch.com">TechCrunch</source>'),
          rssItem('Old news raises $1 million', 'https://n.example/old', 24 * 30),
        ]),
      };
    });
    const err = await fetchNewsSignals(opts(24 * 5), targets, NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceError);
    const partial = (err as SourceError).partial;
    expect(partial).toHaveLength(1); // syndicated copies collapse to one per company + kind + amount
    expect(partial[0]).toMatchObject({ source: 'news', companyName: 'Nimbus', outlet: 'TechCrunch' });
    expect(calls).toBe(MAX_FEEDS_PER_RUN);
  });
});

describe('publisher RSS', () => {
  it('parses publisher items with country from the headline or categories', async () => {
    stubFetch((url) => {
      if (url === 'https://techcrunch.com/feed/') {
        return {
          body: rss([
            rssItem('Ledgerly raises $30M Series B to automate bookkeeping', 'https://techcrunch.com/ledgerly', 5),
            rssItem('The week in AI: what we learned', 'https://techcrunch.com/editorial', 5),
          ]),
        };
      }
      if (url === 'https://tech.eu/feed/') {
        return {
          body: rss([
            rssItem('Polarbit secures €4 million seed round', 'https://tech.eu/polarbit', 10, '<category><![CDATA[Finland-Startups]]></category>'),
          ]),
        };
      }
      return undefined;
    });
    // The other publishers are not stubbed (404): reported as failed, the two good feeds still count.
    const err = await fetchRss(opts(48)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceError);
    const out = (err as SourceError).partial;
    expect(out.map((s) => s.companyName).sort()).toEqual(['Ledgerly', 'Polarbit']);
    const polarbit = out.find((s) => s.companyName === 'Polarbit');
    expect(polarbit).toMatchObject({ source: 'rss', kind: 'funding', outlet: 'Tech.eu', companyCountry: 'FI', extraction: 'rules' });
  });

  it('reports a failed feed but keeps the others, using a single-country outlet as a fallback', async () => {
    stubFetch((url) => {
      if (url === 'https://techcrunch.com/feed/') {
        return {
          body: rss([
            rssItem('Backbone expands into PC gaming', 'https://tc/b', 5),
            rssItem('T. Rowe Price raises $880M for late-stage startups', 'https://tc/t', 5),
          ]),
        };
      }
      if (url === 'https://inc42.com/feed/') return { body: rss([rssItem('<a href="/x">Magic Raises $11 Mn In Seed Round</a>', 'https://inc42.com/m', 5)]) };
      return { status: 503, body: '' };
    });
    const err = await fetchRss(opts(48)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect((err as SourceError).message).toContain('Sifted');
    const partial = (err as SourceError).partial;
    // "expands into PC gaming" is a market, not a place: the rules can't read it, so it goes to the AI model
    // without a company. The fund raise is dropped.
    expect(partial.map((s) => s.companyName)).toEqual(['', 'Magic']);
    expect(partial[0]).toMatchObject({ title: 'Backbone expands into PC gaming', extractionConfidence: 0 });
    expect(partial[1]).toMatchObject({ title: 'Magic Raises $11 Mn In Seed Round', companyCountry: 'IN', outlet: 'Inc42' });
  });
});

describe('HN Who is hiring', () => {
  it('parses the pipe-separated header', () => {
    const h = parseHiringHeader(
      'Acme Robotics (<a href="https://acmerobotics.com">https://acmerobotics.com</a>) | Senior Backend Engineer, Product Designer | Berlin, Germany | Full-time | Visa sponsorship<p>We build warehouse robots.',
    );
    expect(h).toMatchObject({
      companyName: 'Acme Robotics',
      website: 'acmerobotics.com',
      country: 'DE',
      city: 'Berlin',
      visa: true,
      remote: false,
    });
    expect(h?.roles).toEqual(['Senior Backend Engineer', 'Product Designer']);
    expect(parseHiringHeader('Great thread, thanks!')).toBeNull();
  });

  it('reads top-level comments of the latest thread only', async () => {
    stubFetch((url) => {
      if (url.includes('author_whoishiring')) {
        return {
          body: JSON.stringify({
            hits: [
              { objectID: '900', title: 'Ask HN: Who wants to be hired? (December 2026)', created_at_i: NOW / 1000 - 3600 },
              { objectID: '901', title: 'Ask HN: Who is hiring? (December 2026)', created_at_i: NOW / 1000 - 3600 },
            ],
          }),
        };
      }
      if (url.includes('story_901')) {
        const t = Math.floor(NOW / 1000) - 1800;
        return {
          body: JSON.stringify({
            hits: [
              { objectID: '1', comment_text: 'Nimbus | Data Engineer | Singapore | Onsite<p>Join us.', parent_id: 901, story_id: 901, created_at_i: t, author: 'a' },
              { objectID: '2', comment_text: 'Nimbus | Data Engineer | Singapore<p>dup', parent_id: 901, story_id: 901, created_at_i: t, author: 'b' },
              { objectID: '3', comment_text: 'Ledgerly | Engineer | Remote (US)', parent_id: 1, story_id: 901, created_at_i: t, author: 'c' },
            ],
          }),
        };
      }
      return undefined;
    });
    const out = await fetchHnHiring(opts(24 * 35));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ source: 'hn_hiring', kind: 'hiring', companyName: 'Nimbus', companyCountry: 'SG', url: 'https://news.ycombinator.com/item?id=1' });
  });
});

const FORM_D = `<?xml version="1.0"?><edgarSubmission><primaryIssuer><cik>0002164732</cik><entityName>LEDGERLY, INC.</entityName>
<issuerAddress><street1>1 Main St</street1><city>AUSTIN</city><stateOrCountry>TX</stateOrCountry><stateOrCountryDescription>TEXAS</stateOrCountryDescription><zipCode>78701</zipCode></issuerAddress>
</primaryIssuer><offeringData><industryGroup><industryGroupType>Other Health Care</industryGroupType></industryGroup>
<offeringSalesAmounts><totalOfferingAmount>5000000</totalOfferingAmount><totalAmountSold>3500000</totalAmountSold></offeringSalesAmounts></offeringData></edgarSubmission>`;

describe('SEC Form D', () => {
  it('parses address, industry and amount', () => {
    expect(parseFormD(FORM_D)).toMatchObject({ city: 'Austin', country: 'US', stateOrCountry: 'TX', industry: 'Healthcare', amountUsd: 3_500_000, nonOperating: false });
    expect(secIndustry('Pooled Investment Fund')).toBeUndefined();
    expect(secIndustry('Biotechnology')).toBe('Biotech');
  });

  it('fetches the feed and primary documents', async () => {
    vi.stubEnv('SEC_USER_AGENT', 'Test agent test@example.com');
    const link = 'https://www.sec.gov/Archives/edgar/data/2164732/000216473226000001/0002164732-26-000001-index.htm';
    stubFetch((url) => {
      if (url.includes('browse-edgar')) {
        return {
          body: `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
            <entry><title>D - LEDGERLY, INC. (0002164732) (Filer)</title><link rel="alternate" href="${link}"/><updated>${iso(2)}</updated><category term="D"/></entry>
            <entry><title>D - Granite Opportunity Fund II, LP (0002164733) (Filer)</title><link rel="alternate" href="${link}x"/><updated>${iso(2)}</updated><category term="D"/></entry>
          </feed>`,
        };
      }
      if (url.endsWith('/primary_doc.xml')) return { body: FORM_D };
      return undefined;
    });
    const out = await fetchSec(opts(72));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      source: 'sec', companyName: 'Ledgerly', amountUsd: 3_500_000, companyCity: 'Austin', companyCountry: 'US',
      locationSource: 'sec', companyIndustry: 'Healthcare', extraction: 'structured',
    });
  });
});

describe('Hacker News', () => {
  const hit = (over: Partial<Hit>): Hit => ({
    objectID: '42', title: null, url: null, points: 20, num_comments: 3, created_at: iso(1), created_at_i: Math.floor(NOW / 1000) - 3600, ...over,
  });

  it('drops a Show HN with no company domain unless it is a big hit', () => {
    expect(hnToRaw(hit({ title: 'Show HN: Gizmo – a tiny tool for logs', url: 'https://github.com/someone/gizmo', points: 40 }))).toBeNull();
    expect(hnToRaw(hit({ title: 'Show HN: Gizmo – a tiny tool for logs', url: 'https://gizmo.dev', points: 40 }))?.companyDomain).toBe('gizmo.dev');
  });
});
