import { describe, expect, it } from 'vitest';
import {
  cleanCompanyName,
  companyDomainFromUrl,
  domainMatchesCompany,
  extractSignal,
  formatUsd,
  headlineIndustry,
  headlineLocation,
  isPersonName,
  isPlausibleCompanyName,
  mightBeSignal,
  parseAmount,
  signalStrength,
  slugify,
  stripPublisherSuffix,
} from './extract';

describe('extractSignal: funding', () => {
  const cases: Array<[string, string, number | null, string | undefined]> = [
    ['LanceDB Raises $57.5M as AI Research Outgrows the Modern Data Stack', 'LanceDB', 57_500_000, undefined],
    ['Acme raises $57.5M Series B', 'Acme', 57_500_000, 'Series B'],
    ['Basis Raises $1B Series A led by Benchmark', 'Basis', 1_000_000_000, 'Series A'],
    ["Canada's Kepler raises $430M for the only commercial space relay besides SpaceX", 'Kepler', 430_000_000, undefined],
    ["Jeff Dean's Discovery Loop raises a $1.2B seed to automate research", 'Discovery Loop', 1_200_000_000, 'Seed'],
    ['Embo raises $110M seed to build general robotics with world models', 'Embo', 110_000_000, 'Seed'],
    ['Coprod raises $6M from Founderful and PROTOTYPE in Switzerland', 'Coprod', 6_000_000, undefined],
    ['Pangram Raises $50 Million Series A at $250 Million Valuation', 'Pangram', 50_000_000, 'Series A'],
    ['Sodium battery maker Yin Gong raises $30M Series A led by IDG', 'Yin Gong', 30_000_000, 'Series A'],
    ['Isomorphic Labs $5B Series C', 'Isomorphic Labs', 5_000_000_000, 'Series C'],
    ['Anthropic raises record $81B in IPO at $1.5T valuation', 'Anthropic', 81_000_000_000, 'IPO'],
    ['Ora Raises $75M to Build Agent-Ready Web Infrastructure / X', 'Ora', 75_000_000, undefined],
    ['AI Chipmaker Axelera Secures $400M Series C', 'Axelera', 400_000_000, 'Series C'],
    ['AI-native CRM Dreamteam raises $53M to challenge Salesforce and HubSpot', 'Dreamteam', 53_000_000, undefined],
    ['Kilo Code, fastest growing open source coding agent, raised $8M seed', 'Kilo Code', 8_000_000, 'Seed'],
    ['Blacksmith has raised Series C funding at $1B to build a CI cloud', 'Blacksmith', 1_000_000_000, 'Series C'],
    ["Modal's Series C: Raising $355M at a $4.65B valuation", 'Modal', 355_000_000, 'Series C'],
    ['$475M seed round for Unconventional AI', 'Unconventional AI', 475_000_000, 'Seed'],
    ['8090 Raises $135M Series A', '8090', 135_000_000, 'Series A'],
    ['Verda (Finland) raises $189M in Series B', 'Verda', 189_000_000, 'Series B'],
  ];
  it.each(cases)('%s', (title, name, amount, round) => {
    const r = extractSignal(title);
    expect(r).not.toBeNull();
    expect(r?.kind).toBe('funding');
    expect(r?.companyName).toBe(name);
    expect(r?.amountUsd).toBe(amount);
    expect(r?.roundLabel).toBe(round);
  });

  it('converts euros roughly and records the currency', () => {
    const r = extractSignal('Cybersecurity unicorn Aikido Security raises €342 million at a €3.6 billion valuation');
    expect(r?.companyName).toBe('Aikido Security');
    expect(r?.currency).toBe('EUR');
    expect(r?.amountUsd).toBeGreaterThan(342_000_000);
    expect(r?.amountUsd).toBeLessThan(400_000_000);
  });

  it('handles publisher suffixes and digests', () => {
    expect(extractSignal(stripPublisherSuffix('Legion Health Raises $17M in Series A Funding - FinSMEs'))?.companyName).toBe(
      'Legion Health',
    );
    const digest = extractSignal('General Medicine Raises $120 Million | Sirona Medical Raises $40M Series D');
    expect(digest?.companyName).toBe('General Medicine');
    expect(digest?.amountUsd).toBe(120_000_000);
  });
});

describe('extractSignal: launches, hiring, growth, leadership', () => {
  it('parses Launch HN with YC batch', () => {
    const r = extractSignal('Launch HN: Versine (YC F26) – MCP to send and receive money');
    expect(r).toMatchObject({ companyName: 'Versine', kind: 'launch', batch: 'YC F26' });
  });
  it('parses Launch HN with a hyphen separator', () => {
    expect(extractSignal('Launch HN: Onlook (YC W25) - An open-source developer tool for designers')?.companyName).toBe('Onlook');
  });
  it('parses Show HN product names', () => {
    expect(extractSignal('Show HN: Mason – A lightweight Postgres read-replica')).toMatchObject({ companyName: 'Mason', kind: 'launch' });
    expect(extractSignal('Show HN: Strata, a Proved Language for Agents')?.companyName).toBe('Strata');
  });
  it('takes the name before the YC batch when there is no dash', () => {
    expect(extractSignal('Launch HN: ProvenMetal (YC S26) delivers circuit boards in days')).toMatchObject({
      companyName: 'ProvenMetal', batch: 'YC S26',
    });
    expect(extractSignal('Launch HN: machine0 (YC S26) – Persistent CPU and GPU VMs from the CLI')?.companyName).toBe('machine0');
  });
  it('records a YC batch on funding headlines', () => {
    expect(extractSignal('Metriport (S22) raises $26M to give clinicians insight')).toMatchObject({
      companyName: 'Metriport', batch: 'YC S22', kind: 'funding',
    });
  });
  it('parses hiring posts', () => {
    expect(extractSignal('Ramp (YC W19) Is Hiring Senior Backend Engineers')).toMatchObject({
      companyName: 'Ramp', kind: 'hiring', batch: 'YC W19',
    });
    expect(extractSignal('Modal is hiring')).toMatchObject({ companyName: 'Modal', kind: 'hiring' });
  });
  it('parses acquisitions as growth', () => {
    expect(extractSignal('Datadog acquires Metaplane to expand data observability')).toMatchObject({
      companyName: 'Datadog', kind: 'growth', target: 'Metaplane',
    });
  });
  it('credits the buyer, not the bought company, in passive headlines', () => {
    expect(extractSignal('Mixhalo acquired by DeepL')).toMatchObject({ companyName: 'DeepL', kind: 'growth', target: 'Mixhalo' });
    expect(extractSignal('Metaplane is acquired by Datadog for $100M')).toMatchObject({ companyName: 'Datadog', target: 'Metaplane' });
  });
  it('parses engineering leadership appointments', () => {
    expect(extractSignal('Lattice names Jane Smith as CTO')).toMatchObject({ companyName: 'Lattice', kind: 'leadership', role: 'CTO' });
    expect(extractSignal('Clio appoints former Shopify exec as VP of Engineering')?.kind).toBe('leadership');
  });
});

describe('extractSignal: negatives', () => {
  const negatives = [
    'JetBrains raises IDE prices starting February 2027',
    'Nvidia Beats Estimates, Raises Guidance After Huang\'s Ouster',
    'Valve says it might have to raise the price of supply-limited Steam Machines',
    "Jeff Dean's startup raises $1.2B",
    'Ask HN: Who is hiring? (December 2026)',
    'Ask HN: How are companies hiring developers nowadays?',
    "Show HN: I've made a CVE auto pentest app",
    'Show HN: Map showing if GTA 6 is out in your country',
    'Why YC Series A rounds fell off a cliff',
    'Battle to control GPS and radio signals raises civilian safety concerns',
    'BioNTech founders to raise $1B for cancer startup',
    'Companies raise cybersecurity spending as AI-driven attacks grow',
    'A Primer on Fourier Series (2025)',
    'Series A To Pre-IPO: Glade Brook’s SG V Fund Raises $1.1B, Beating $750M Goal',
    'AI startup raises $20M to fix spreadsheets',
    'Investing $475M seed round in Unconventional',
    'Trump Appointees Asked a Federal Agency to Acquire a Voting Machine and Hack It',
    'Volantis – Our $88M Series A',
    'Ex-DeepMind\'s David Silver Eyes $1B Fundraise for Ineffable Intelligence',
    '',
  ];
  it.each(negatives)('rejects %j', (title) => {
    expect(extractSignal(title)).toBeNull();
  });
});

describe('parseAmount', () => {
  it('parses common forms', () => {
    expect(parseAmount('$57.5M')?.amountUsd).toBe(57_500_000);
    expect(parseAmount('$1B')?.amountUsd).toBe(1_000_000_000);
    expect(parseAmount('$430 million')?.amountUsd).toBe(430_000_000);
    expect(parseAmount('€20M')).toEqual({ amountUsd: 21_600_000, currency: 'EUR' });
    expect(parseAmount('2 mln pounds')?.currency).toBe('GBP');
    expect(parseAmount('$5')).toBeNull();
    expect(parseAmount('no money here')).toBeNull();
  });
});

describe('helpers', () => {
  it('slugifies stably', () => {
    expect(slugify('LanceDB')).toBe('lancedb');
    expect(slugify('Hudl Communications, Inc.')).toBe('hudlcommunications');
    expect(slugify('Aikido Security')).toBe('aikidosecurity');
    expect(slugify('Discovery Loop')).toBe(slugify('DiscoveryLoop'));
    expect(slugify('Convex.dev')).toBe(slugify('Convex'));
    expect(slugify('Crème Brûlée Labs')).toBe('cremebruleelabs');
  });
  it('derives company domains, skipping hosting/news sites', () => {
    expect(companyDomainFromUrl('https://www.lancedb.com/blog/series-b')).toBe('lancedb.com');
    expect(companyDomainFromUrl('https://techcrunch.com/2026/12/01/x')).toBeNull();
    expect(companyDomainFromUrl('https://github.com/acme/repo')).toBeNull();
    expect(companyDomainFromUrl('not a url')).toBeNull();
  });
  it('scores strength with size and decay', () => {
    const fresh = signalStrength({ kind: 'funding', amountUsd: 57_500_000, ageHours: 2 });
    const old = signalStrength({ kind: 'funding', amountUsd: 57_500_000, ageHours: 24 * 30 });
    const small = signalStrength({ kind: 'funding', amountUsd: 2_000_000, ageHours: 2 });
    expect(fresh).toBeGreaterThan(old);
    expect(fresh).toBeGreaterThan(small);
    expect(fresh).toBeLessThanOrEqual(100);
    expect(signalStrength({ kind: 'engineering', amountUsd: null, ageHours: 10_000 })).toBeGreaterThanOrEqual(0);
    expect(signalStrength({ kind: 'funding', amountUsd: 1e12, ageHours: 0, sourceScore: 1 })).toBe(100);
  });
  it('formats USD', () => {
    expect(formatUsd(57_500_000)).toBe('$57.5M');
    expect(formatUsd(1_200_000_000)).toBe('$1.2B');
    expect(formatUsd(430_000_000)).toBe('$430M');
  });
});

describe('domainMatchesCompany', () => {
  it.each([
    ['pumpup.com', 'Pump Up', true],
    ['getconvex.dev', 'Convex', true],
    ['acme.co.uk', 'Acme', true],
    ['app.lancedb.com', 'LanceDB', true],
    ['jobs.dover.com', 'Autostep', false],
    ['praveenperera.com', 'Warpspec', false],
    ['ycombinator.com', 'Nixorium', false],
  ])('%s belongs to %s: %s', (domain, name, expected) => {
    expect(domainMatchesCompany(domain, name)).toBe(expected);
  });
});

describe('extractSignal: adjectives between verb and amount', () => {
  it.each([
    ['Jeff Dean’s Startup Discovery Loop Raises Massive $1.2 Billion Seed Round', 'Discovery Loop', 1_200_000_000],
    ['Corma raises whopping $125M at $1B valuation', 'Corma', 125_000_000],
    ['Askel Lands Hefty €10M Series A', 'Askel', null],
  ])('%s', (title, company, amount) => {
    const s = extractSignal(title);
    expect(s?.companyName).toBe(company);
    if (amount !== null) expect(s?.amountUsd).toBe(amount);
  });
});

describe('extractSignal: measured name errors (live sample, Dec 2026)', () => {
  it.each([
    ['Rival Security Raises $10M', 'Rival Security'],
    ['Physical AI Underwriting Platform Cenotian Raises $12M Seed', 'Cenotian'],
    ['Agentic Web Lab Ora Raises $75M', 'Ora'],
    ['Hailey Bieber-Backed Cymbiotika Raises $50M', 'Cymbiotika'],
    ['Irish co-founded AI start-up Fenergo raises $20M Series B', 'Fenergo'],
    ['Danish Legora raises $80M Series B', 'Legora'],
    ['AI data startup Tessl raises $125M', 'Tessl'],
    ['Singapore-based Aspire raises $100M Series C', 'Aspire'],
  ])('%s → %s', (title, name) => {
    expect(extractSignal(title)?.companyName).toBe(name);
  });

  it('never returns a single generic word as a company', () => {
    for (const title of ['Security Raises $10M', 'Labs raises $5M seed', 'AI Health raises $3M']) {
      const r = extractSignal(title);
      expect(['Security', 'Labs', 'Health']).not.toContain(r?.companyName);
    }
  });

  it('parses spelled-out decimals', () => {
    const r = extractSignal('Agentic Web Lab Ora Raises 1 Point 2 Billion Dollar Seed Round');
    expect(r?.companyName).toBe('Ora');
    expect(r?.amountUsd).toBe(1_200_000_000);
    expect(r?.roundLabel).toBe('Seed');
  });

  it.each([
    'Performance marketing people: Dentsu names Jane Doe as CTO, Publicis hires a new CMO',
    'Funding roundup: Acme raises $5M and Beta lands $10M',
    'LoftyInc Capital raises $60M to help African startups',
    'Acme Ventures closes $200M Fund III',
    'Northzone Ventures raises $1B',
    'Acme raises $5M, Beta names new CTO',
    'This week in fintech: Ramp raises $500M',
  ])('rejects roundups and funds: %j', (title) => {
    expect(extractSignal(title)).toBeNull();
  });
});

describe('extractSignal: expansion and confidence', () => {
  it('parses office openings with the place', () => {
    expect(extractSignal('Stripe opens new office in Singapore')).toMatchObject({
      companyName: 'Stripe', kind: 'expansion', location: 'Singapore',
    });
    expect(extractSignal('Revolut expands to Mexico')).toMatchObject({ companyName: 'Revolut', kind: 'expansion', location: 'Mexico' });
    expect(extractSignal('Acme opens R&D centre in Bengaluru to hire 300 engineers')?.location).toBe('Bengaluru');
    expect(extractSignal('Acme expands into new markets')).toBeNull();
  });

  it('scores confidence: clear funding high, Show HN and capital-named firms low', () => {
    expect(extractSignal('Acme raises $57.5M Series B')!.confidence).toBeGreaterThanOrEqual(0.9);
    expect(extractSignal('Launch HN: Versine (YC F26) – MCP to send and receive money')!.confidence).toBeGreaterThanOrEqual(0.9);
    expect(extractSignal('Show HN: Mason – A lightweight Postgres read-replica')!.confidence).toBeLessThan(0.7);
    expect(extractSignal('Rho Capital raises $20M Series A')!.confidence).toBeLessThan(0.7);
    expect(extractSignal('Exclusive: Acme raises $5M')!.confidence).toBeLessThan(0.9);
    for (const t of ['Datadog acquires Metaplane', 'Modal is hiring', 'Lattice names Jane Smith as CTO']) {
      const c = extractSignal(t)!.confidence;
      expect(c).toBeGreaterThan(0);
      expect(c).toBeLessThanOrEqual(1);
    }
  });
});

describe('headlineLocation', () => {
  it.each([
    ['Danish Legora raises $80M Series B', 'Legora', 'DK', ''],
    ['Bengaluru-based Zepto raises $450M', 'Zepto', 'IN', 'Bengaluru'],
    ["Canada's Kepler raises $430M", 'Kepler', 'CA', ''],
    ['Singapore-based Aspire raises $100M Series C', 'Aspire', 'SG', 'Singapore'],
    ['Irish co-founded AI start-up Fenergo raises $20M', 'Fenergo', 'IE', ''],
  ])('%s', (title, name, country, city) => {
    expect(headlineLocation(title, name)).toEqual({ country, city });
  });
  it('returns null when no place is named before the company', () => {
    expect(headlineLocation('OpenAI rival Mistral raises $1B', 'Mistral')).toBeNull();
    expect(headlineLocation('Stripe opens new office in Singapore', 'Stripe')).toBeNull();
    expect(headlineLocation('Acme raises $5M', 'Missing')).toBeNull();
  });
});

describe('extractSignal: hiring plans, people, currencies, funds', () => {
  it('reads hiring plans with the number of roles and the place', () => {
    expect(extractSignal('Standard Chartered to hire 1,000 engineers in Bengaluru')).toMatchObject({
      companyName: 'Standard Chartered', kind: 'hiring', jobs: 1000, location: 'Bengaluru',
    });
    expect(extractSignal('Amazon to create 1,500 jobs in Ireland')).toMatchObject({ companyName: 'Amazon', kind: 'hiring', jobs: 1500, location: 'Ireland' });
    expect(extractSignal('Infosys to hire 20,000 freshers this year')?.location).toBeUndefined();
    expect(extractSignal('Acme opens R&D centre in Bengaluru to hire 300 engineers')).toMatchObject({ kind: 'expansion', jobs: 300 });
  });

  it('names the person in a leadership headline, never a role phrase', () => {
    expect(extractSignal('DBS names Tan Su Shan as CEO')).toMatchObject({ companyName: 'DBS', role: 'CEO', person: 'Tan Su Shan' });
    expect(extractSignal('FedEx names new chief operating officer')?.person).toBeUndefined();
    expect(extractSignal('Coinbase hires former Amazon exec as CFO')?.person).toBeUndefined();
  });

  it('converts rupees and dollar variants', () => {
    expect(parseAmount('Rs 3,000 crore')).toEqual({ amountUsd: 360_000_000, currency: 'INR' });
    expect(parseAmount('₹500 crore')?.currency).toBe('INR');
    expect(parseAmount('S$50 million')).toEqual({ amountUsd: 37_000_000, currency: 'SGD' });
    expect(parseAmount('$1,500 million')?.amountUsd).toBe(1_500_000_000);
    expect(parseAmount('€1,5 million')?.amountUsd).toBe(1_620_000);
    expect(parseAmount('Customers 5 million')).toBeNull();
  });

  it('rejects a fund being raised whatever the raiser is called', () => {
    for (const t of ['Tiger Global raises $2.2 billion for new fund', 'EQT closes €22 billion infrastructure fund', 'Y Combinator raises $2B for new fund']) {
      expect(extractSignal(t)).toBeNull();
    }
    expect(extractSignal('Acme raises $30M led by Founders Fund')?.companyName).toBe('Acme');
  });

  it('keeps the company before a deal possessive and banks named "Bank …"', () => {
    expect(extractSignal("Klarna's US IPO raises $1.37 billion")?.companyName).toBe('Klarna');
    expect(extractSignal('Bank Muscat raises $500 million via bond sale')?.companyName).toBe('Bank Muscat');
    expect(extractSignal('UK challenger bank Starling raises £130m')?.companyName).toBe('Starling');
  });
});

describe('live sample fixes (Dec 2026)', () => {
  it('requires a recognised place for an expansion', () => {
    expect(extractSignal('Backbone expands into PC gaming')).toBeNull();
    expect(extractSignal('Australian Psilocybin Trial Expands to Five Sites')).toBeNull();
    expect(extractSignal('Factory Expands to Japan, Announces KDDI as Customer')).toMatchObject({ companyName: 'Factory', kind: 'expansion' });
  });
  it('drops a round label glued to the name and reads orders as growth', () => {
    expect(extractSignal('Kepler Series D raises $615 million, may be Canada’s first space unicorn')?.companyName).toBe('Kepler');
    expect(extractSignal('L3Harris secures up to $462M order tied to Rochester operations')).toMatchObject({ companyName: 'L3Harris', kind: 'growth' });
  });
  it('reads the industry from the words that introduce the company', () => {
    expect(headlineIndustry('Cybersecurity unicorn Aikido Security raises €342 million', 'Aikido Security')).toBe('Security');
    expect(headlineIndustry('Hospital chain Manipal Health Enterprises raises Rs 3,000 crore', 'Manipal Health Enterprises')).toBe('Healthcare providers');
    expect(headlineIndustry('Indian firm Ripik.ai raises $14 million', 'Ripik.ai')).toBeNull();
    expect(headlineIndustry('Acme raises $5M', 'Acme')).toBeNull();
  });
  it('accepts only real-looking person names', () => {
    expect(isPersonName('Tan Su Shan')).toBe(true);
    expect(isPersonName("Jean-Luc O'Neil")).toBe(true);
    for (const n of ['Former Charles Schwab Executive', 'chief technology officer', 'Jane', 'HBM3 Pioneer']) expect(isPersonName(n)).toBe(false);
  });
});

describe('extractSignal: names from live samples (Dec 2026)', () => {
  it('strips bare YC batch tags', () => {
    expect(cleanCompanyName("Mastra YC'25")).toBe('Mastra');
    expect(cleanCompanyName('Acme YC W25')).toBe('Acme');
  });
  it('rejects descriptions in place of a name', () => {
    expect(extractSignal('Muscat Trade Finance Startup Raises $3M Seed')).toBeNull();
    expect(isPlausibleCompanyName('Bangalore Fintech Firm')).toBe(false);
    expect(isPlausibleCompanyName('Sagus Legal')).toBe(true);
  });
});

describe('extractSignal: places are not companies', () => {
  it('keeps the bank name when a country follows the head noun', () => {
    expect(extractSignal('KCB Bank Kenya Secures US$100 Million EBRD Trade Finance Facility')?.companyName).toBe('KCB Bank Kenya');
  });
  it('rejects a bare country or city as a company', () => {
    expect(isPlausibleCompanyName('Kenya')).toBe(false);
    expect(isPlausibleCompanyName('Singapore')).toBe(false);
    expect(isPlausibleCompanyName('Kenya Airways')).toBe(true);
  });
});

describe('mightBeSignal: headlines the rules miss but the AI model should read', () => {
  // Taken from the hand-labelled headline check in research/headline-eval.
  it('passes signal-shaped headlines the rules cannot parse', () => {
    for (const t of [
      'Cognition AI valued at $48bn after $2bn Series E financing',
      'Ketan Khatri Joins Baseten as Head of Compute Supply Operations',
      'Grafana Labs in Talk to Raise at $9 Billion Valuation',
      'Cribl Expands Security Portfolio with Radiant AI SOC Acquisition',
      'Anduril Industries Chooses Maryland For $3.7B Shipyard',
    ]) {
      expect(extractSignal(t), t).toBeNull();
      expect(mightBeSignal(t), t).toBe(true);
    }
  });

  it('skips plain noise and discussion threads', () => {
    expect(mightBeSignal("'Dune 3' Popcorn Bucket Has Two Sandworms That 'Make It Easier to Share'")).toBe(false);
    expect(mightBeSignal('Linda Fay Hay McKay Obituary May 22, 2026')).toBe(false);
    expect(mightBeSignal('Ask HN: Who is hiring? (December 2026)')).toBe(false);
  });
});
