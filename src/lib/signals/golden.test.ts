import { describe, expect, it } from 'vitest';
import type { SignalKind } from '@/lib/database.types';
import { extractSignal, stripPublisherSuffix } from './extract';

/**
 * Extraction golden set: realistic headlines across countries and industries (tech and non-tech),
 * hand-labelled with the one operating company they are about (null = not a hiring company:
 * investment funds, roundups, public bodies, opinion, market news, hobby projects).
 *
 * Gates (proposal §3.9.2), rules only — the LLM fallback is not involved:
 *  - company precision ≥ 0.95: of the company-labelled headlines the rules answer, the name is exactly right;
 *  - non-company rejection ≥ 0.90: of the null-labelled headlines, the rules return nothing or flag
 *    the result for review (confidence < REVIEW_BELOW, which the ingest pipeline sends to the LLM).
 */

const REVIEW_BELOW = 0.7;

type Golden = [title: string, company: string | null, kind: SignalKind | null];

const GOLDEN: Golden[] = [
  // ---- Funding: US & tech ----------------------------------------------------------------------
  ['Ramp raises $500 million at $22.5 billion valuation', 'Ramp', 'funding'],
  ['Harvey raises $300M Series E led by Kleiner Perkins', 'Harvey', 'funding'],
  ['Anysphere, maker of Cursor, raises $900 million', 'Anysphere', 'funding'],
  ['Rival Security Raises $10M', 'Rival Security', 'funding'],
  ['Physical AI Underwriting Platform Cenotian Raises $12M Seed', 'Cenotian', 'funding'],
  ['Agentic Web Lab Ora Raises 1 Point 2 Billion Dollar Seed Round', 'Ora', 'funding'],
  ['Hailey Bieber-Backed Cymbiotika Raises $50M', 'Cymbiotika', 'funding'],
  ['Exclusive: Tessl raises $125M to build AI-native software development', 'Tessl', 'funding'],
  ["Modal's $87M Series B", 'Modal', 'funding'],
  ['$20M Series A for Lumos', 'Lumos', 'funding'],
  ["Elon Musk's xAI raises $6 billion", 'xAI', 'funding'],
  ['Jeff Bezos-backed Physical Intelligence raises $400M', 'Physical Intelligence', 'funding'],
  ['OpenAI rival Mistral raises $1B', 'Mistral', 'funding'],
  ['Robotics firm Figure AI raises $1.5 billion Series C', 'Figure AI', 'funding'],
  ['Logistics company Flexport raises $260 million', 'Flexport', 'funding'],
  ['Construction tech startup Buildots raises $45M', 'Buildots', 'funding'],
  ['Medical device maker Neuralink raises $650 million Series E', 'Neuralink', 'funding'],
  ['Pharma startup Juvena Therapeutics raises $41M Series A', 'Juvena Therapeutics', 'funding'],
  ['Novo Nordisk-backed biotech Ochre Bio raises $25M', 'Ochre Bio', 'funding'],
  ['Legion Health Raises $17M in Series A Funding - FinSMEs', 'Legion Health', 'funding'],
  ['Abridge secures $250 million to expand AI medical scribe', 'Abridge', 'funding'],
  ['Chime closes $200M funding round', 'Chime', 'funding'],
  ['Sierra lands $350M at a $10B valuation', 'Sierra', 'funding'],
  ['Hospital-at-home provider DispatchHealth raises $100M', 'DispatchHealth', 'funding'],
  ['Restaurant software maker Toast raises $115 million', 'Toast', 'funding'],
  ['Grocery delivery startup Getir raises $768 million', 'Getir', 'funding'],
  ['Defense tech company Anduril raises $2.5 billion', 'Anduril', 'funding'],
  ['Insurtech Lemonade secures $100M credit facility', 'Lemonade', 'funding'],
  ['Freight startup Loadsmart raises $40M Series D', 'Loadsmart', 'funding'],
  ['Edtech company Handshake raises $80 million', 'Handshake', 'funding'],
  // ---- Funding: Europe & UK --------------------------------------------------------------------
  ['Revolut secures $1bn in new funding round', 'Revolut', 'funding'],
  ['Monzo raises £340m in latest funding round', 'Monzo', 'funding'],
  ['Paris-based Mistral AI raises €600 million', 'Mistral AI', 'funding'],
  ['Berlin startup Enpal raises €215M to expand solar installations', 'Enpal', 'funding'],
  ['Swedish battery maker Northvolt raises $1.1 billion', 'Northvolt', 'funding'],
  ['Dutch medtech firm Lightpoint Medical raises €20M', 'Lightpoint Medical', 'funding'],
  ['Irish medtech firm Neuromod raises €45 million', 'Neuromod', 'funding'],
  ['Spanish travel startup TravelPerk raises $104 million', 'TravelPerk', 'funding'],
  ["Italy's Satispay raises €320 million Series D", 'Satispay', 'funding'],
  ['Polish startup Booksy raises $70 million', 'Booksy', 'funding'],
  ['Portuguese unicorn Sword Health raises $130 million', 'Sword Health', 'funding'],
  ['UK challenger bank Starling raises £130m', 'Starling', 'funding'],
  ['Danish Legora raises $80M Series B', 'Legora', 'funding'],
  ['Cybersecurity unicorn Aikido Security raises €342 million', 'Aikido Security', 'funding'],
  ['London-based Cleo raises $80M to build AI financial assistant', 'Cleo', 'funding'],
  ['Munich-based Helsing raises €600M', 'Helsing', 'funding'],
  ['Finnish healthtech Oura raises $200 million', 'Oura', 'funding'],
  ['Swiss robotics startup ANYbotics raises $60M', 'ANYbotics', 'funding'],
  ['Estonian Bolt raises €220 million', 'Bolt', 'funding'],
  ['Belgian biotech Agomab raises €89M Series D', 'Agomab', 'funding'],
  // ---- Funding: Asia, Middle East, Africa, LatAm, Oceania ----------------------------------------
  ['Singapore-based Aspire raises $100M Series C led by Lightspeed', 'Aspire', 'funding'],
  ['Zepto raises $450 million in fresh funding at $7 billion valuation', 'Zepto', 'funding'],
  ['Bengaluru-based healthtech startup Pristyn Care raises $30M', 'Pristyn Care', 'funding'],
  ['Hospital chain Manipal Health Enterprises raises Rs 3,000 crore', 'Manipal Health Enterprises', 'funding'],
  ['Indian edtech Physics Wallah raises $210 million Series B', 'Physics Wallah', 'funding'],
  ['Agritech DeHaat raises $60M led by Temasek', 'DeHaat', 'funding'],
  ['Indonesian logistics startup Waresix raises $25M Series B', 'Waresix', 'funding'],
  ['Vietnamese e-commerce enabler Boxme raises $3M', 'Boxme', 'funding'],
  ['Malaysian e-commerce firm Carsome raises $290 million', 'Carsome', 'funding'],
  ['Thai fintech Opn raises $120M Series C', 'Opn', 'funding'],
  ['Philippine e-wallet GCash raises $393M', 'GCash', 'funding'],
  ['Japanese AI startup Sakana AI raises $214 million', 'Sakana AI', 'funding'],
  ['Seoul-based Upstage raises $72M Series B', 'Upstage', 'funding'],
  ["Hong Kong's Animoca Brands raises $110 million", 'Animoca Brands', 'funding'],
  ['Taiwan chip designer Kneron raises $49M', 'Kneron', 'funding'],
  ['Singapore clinic operator Raffles Medical secures S$50 million loan', 'Raffles Medical', 'funding'],
  ['Dubai-based Tabby raises $160 million Series E', 'Tabby', 'funding'],
  ['Saudi fintech Tamara secures $340 million', 'Tamara', 'funding'],
  ["Egypt's MNT-Halan raises $157.5 million", 'MNT-Halan', 'funding'],
  ['Israeli cybersecurity startup Cato Networks raises $238 million', 'Cato Networks', 'funding'],
  ['Nigerian fintech Moniepoint raises $110 million Series C', 'Moniepoint', 'funding'],
  ["Kenya's M-Kopa secures $250 million in debt and equity", 'M-Kopa', 'funding'],
  ['Lagos-based Moove raises $110M', 'Moove', 'funding'],
  ['Cape Town-based Aerobotics raises $17M', 'Aerobotics', 'funding'],
  ['Brazilian neobank Nubank raises $750 million', 'Nubank', 'funding'],
  ["Mexico's Clara raises $90 million to expand corporate cards", 'Clara', 'funding'],
  ['Colombian proptech Habi raises $100 million', 'Habi', 'funding'],
  ['Buenos Aires-based Ualá raises $350 million', 'Ualá', 'funding'],
  ['Chilean foodtech NotCo raises $70 million', 'NotCo', 'funding'],
  ["Canada's Cohere raises $500 million", 'Cohere', 'funding'],
  ['Australian software company Canva raises $200 million', 'Canva', 'funding'],
  ["New Zealand's Rocket Lab raises $355 million", 'Rocket Lab', 'funding'],
  ['Sydney-based Airwallex raises $300M Series F', 'Airwallex', 'funding'],
  // ---- Leadership ------------------------------------------------------------------------------
  ['Lattice names Jane Smith as CTO', 'Lattice', 'leadership'],
  ['HSBC appoints new chief technology officer', 'HSBC', 'leadership'],
  ['DBS names Tan Su Shan as CEO', 'DBS', 'leadership'],
  ['Unilever appoints Fernando Fernandez as CEO', 'Unilever', 'leadership'],
  ['Kaiser Permanente names new chief information officer', 'Kaiser Permanente', 'leadership'],
  ['FedEx names new chief operating officer', 'FedEx', 'leadership'],
  ['CVS Health appoints new chief financial officer', 'CVS Health', 'leadership'],
  ['Dentsu names new CEO for Asia Pacific', 'Dentsu', 'leadership'],
  ['Wise hires former Google executive as chief product officer', 'Wise', 'leadership'],
  ['Mount Sinai taps Sarah Lee as chief nursing officer', 'Mount Sinai', 'leadership'],
  // ---- Expansion -------------------------------------------------------------------------------
  ['Stripe opens new office in Singapore', 'Stripe', 'expansion'],
  ['Mayo Clinic opens new hospital in Abu Dhabi', 'Mayo Clinic', 'expansion'],
  ['Apollo Hospitals to open 2,000-bed hospital in Chennai', 'Apollo Hospitals', 'expansion'],
  ['Walmart to open 150 new stores in the US', 'Walmart', 'expansion'],
  ['IKEA opens first store in India', 'IKEA', 'expansion'],
  ['Pfizer to build $1 billion manufacturing plant in North Carolina', 'Pfizer', 'expansion'],
  ['Maersk opens new logistics hub in Singapore', 'Maersk', 'expansion'],
  ['Barclays to open technology hub in Glasgow', 'Barclays', 'expansion'],
  ['Shein opens warehouse in Poland', 'Shein', 'expansion'],
  ['Kaplan opens new campus in Singapore', 'Kaplan', 'expansion'],
  ['Zara owner Inditex to open 30 stores in India', 'Inditex', 'expansion'],
  ['Lidl to open 50 new stores in Britain', 'Lidl', 'expansion'],
  ['Mitsubishi Heavy Industries opens new plant in Texas', 'Mitsubishi Heavy Industries', 'expansion'],
  ['Foxconn to build $1 billion factory in India', 'Foxconn', 'expansion'],
  ['Revolut expands to Mexico', 'Revolut', 'expansion'],
  ['Acme opens R&D centre in Bengaluru to hire 300 engineers', 'Acme', 'expansion'],
  // ---- Hiring ----------------------------------------------------------------------------------
  ['Standard Chartered to hire 1,000 engineers in Bengaluru', 'Standard Chartered', 'hiring'],
  ['Infosys to hire 20,000 freshers this year', 'Infosys', 'hiring'],
  ['Tesco to create 3,000 jobs as it expands', 'Tesco', 'hiring'],
  ['Amazon to create 1,500 jobs in Ireland', 'Amazon', 'hiring'],
  ['DHL Supply Chain to hire 2,000 workers for peak season', 'DHL Supply Chain', 'hiring'],
  ['NHS Lothian to recruit 200 nurses from overseas', 'NHS Lothian', 'hiring'],
  ['Stripe (YC S09) is hiring', 'Stripe', 'hiring'],
  ['Kombai (YC W25) is hiring founding engineers', 'Kombai', 'hiring'],
  // ---- Growth (acquisitions) -------------------------------------------------------------------
  ['Siemens acquires Altair for $10 billion', 'Siemens', 'growth'],
  ['Novartis to acquire Avidity Biosciences for $12 billion', 'Novartis', 'growth'],
  ['Coursera acquires Udemy', 'Coursera', 'growth'],
  ['upGrad acquires Harappa Education', 'upGrad', 'growth'],
  ['Sun Pharma acquires Checkpoint Therapeutics', 'Sun Pharma', 'growth'],
  ['Datadog acquires Metaplane', 'Datadog', 'growth'],
  // ---- Launches --------------------------------------------------------------------------------
  ['Launch HN: Versine (YC F26) – MCP to send and receive money', 'Versine', 'launch'],
  ['Launch HN: Onyx (YC W24) – Open-source enterprise search', 'Onyx', 'launch'],

  // ---- Harder cases (possessives, banks, rupees, deals) ----------------------------------------
  ["Klarna's US IPO raises $1.37 billion", 'Klarna', 'funding'],
  ['Exclusive: Glean is raising $150M at a $7B valuation', 'Glean', 'funding'],
  ['Healthcare AI company Hippocratic AI raises $141M Series B', 'Hippocratic AI', 'funding'],
  ['Bank Muscat raises $500 million via bond sale', 'Bank Muscat', 'funding'],
  ['Tata Consumer Products raises Rs 3,000 crore via QIP', 'Tata Consumer Products', 'funding'],
  ['Tencent-backed Ninja Van raises $578 million', 'Ninja Van', 'funding'],
  ['Paytm parent One97 Communications raises Rs 2,000 crore', 'One97 Communications', 'funding'],
  ['Healthcare giant HCA Healthcare to hire 10,000 nurses', 'HCA Healthcare', 'hiring'],
  ['Wells Fargo names new head of technology', 'Wells Fargo', 'leadership'],
  ["Sweden's Klarna names new CFO", 'Klarna', 'leadership'],
  ['Coinbase hires former Amazon exec as CFO', 'Coinbase', 'leadership'],
  ['Grab acquires Indonesian taxi operator', 'Grab', 'growth'],
  ['Salesforce to buy Informatica for $8 billion', 'Salesforce', 'growth'],
  ['Gujarat-based Zydus Lifesciences opens new plant in Ahmedabad', 'Zydus Lifesciences', 'expansion'],
  ["Vietnam's VNG opens AI data center in Bangkok", 'VNG', 'expansion'],
  ['Sanofi to invest €1 billion in new vaccine plant in France', 'Sanofi', 'expansion'],
  ['Lovable becomes Europe’s fastest-growing startup after $200M raise', 'Lovable', 'funding'],
  ['Meet the startup that raised $10M to fix healthcare billing', null, null],
  ['Sources: Databricks in talks to raise at $100B valuation', null, null],
  ["Former Uber CTO's new startup raises $20M", null, null],
  ['Fintech Plaid valued at $6.1 billion in employee share sale', null, null],
  ['Mubadala invests $1B in Brazilian infrastructure', null, null],

  // ---- Live sample, 4 Dec 2026 (rules output before the fixes: Kepler/Psilocybin/L3Harris were wrong) --------
  ['Kepler Series D raises $615 million, may be Canada’s first space unicorn', 'Kepler', 'funding'],
  ['Nigerian on-demand delivery startup Chowdeck raises $21m Series B round', 'Chowdeck', 'funding'],
  ['Lightpoint Medical raises 2 mln pounds Series A funding', 'Lightpoint Medical', 'funding'],
  ['Fly Media raises $10 million seed round to expand AI animation business into the U.S.', 'Fly Media', 'funding'],
  ['Refeyn raises $32M Series C to push mass photometry into biomanufacturing', 'Refeyn', 'funding'],
  ['Ixana raises $16 million; to take Bengaluru-designed AI chips into mass production', 'Ixana', 'funding'],
  ['Indian firm Ripik.ai raises $14 million in Series B round', 'Ripik.ai', 'funding'],
  ['Mayfair Gold raises $42.6 million to advance Fenn-Gib', 'Mayfair Gold', 'funding'],
  ['Bird.com Secures $450M to Expand Agentic AI Infrastructure', 'Bird.com', 'funding'],
  ['“We want to plant roots here”: Anduril officially opens office in Israel', 'Anduril', 'expansion'],
  ['NVIDIA-backed Riverlane raises €128.43 million Series D', 'Riverlane', 'funding'],
  ['VedaNova raises $200K in pre-seed round at $3 Mn valuation', 'VedaNova', 'funding'],
  ['TerraFirma Raises $290M Series B to Expand Robotic Construction Operations', 'TerraFirma', 'funding'],
  ['Vantis Vascular raises $20M Series C for coronary catheter push', 'Vantis Vascular', 'funding'],
  ['AI data startup Eon raises $250M at $7B valuation', 'Eon', 'funding'],
  ['Padel Haus raises $5M Series C to fund club acquisitions', 'Padel Haus', 'funding'],
  ['L3Harris secures up to $462M order tied to Rochester operations - RBJ', 'L3Harris', 'growth'],
  ['Psyence BioMed Advances Texas Ibogaine Program as Australian Psilocybin Trial Expands to Five Sites', null, null],
  ['Backbone expands into PC gaming', null, null],

  // ---- Not a hiring company --------------------------------------------------------------------
  ['LoftyInc Capital raises $60M to help African startups', null, null],
  ['Performance marketing people: Dentsu names Jane Doe as CTO, Publicis hires a new CMO', null, null],
  ['Acme Ventures closes $200M Fund III', null, null],
  ['Sequoia Capital raises $950 million for new early-stage fund', null, null],
  ['Tiger Global raises $2.2 billion for new fund', null, null],
  ['Y Combinator raises $2B for new fund', null, null],
  ['African VC firm Partech raises €280M for Africa fund', null, null],
  ['Peak XV Partners raises $2.85 billion across new funds', null, null],
  ['EQT closes €22 billion infrastructure fund', null, null],
  ['Antler launches $300M fund for Southeast Asian startups', null, null],
  ['Why Southeast Asian startups are struggling to raise money', null, null],
  ['How to raise a Series A in 2026', null, null],
  ['Startups raised $25B in November, Crunchbase data shows', null, null],
  ['Funding roundup: Acme raises $5M and Beta lands $10M', null, null],
  ['This week in fintech: Ramp raises $500M', null, null],
  ['The 10 biggest funding rounds of the week', null, null],
  ['Government announces $2 billion fund for AI research', null, null],
  ['Singapore government raises GST to 9%', null, null],
  ['Federal Reserve raises interest rates by 25 basis points', null, null],
  ['Reserve Bank of India raises repo rate to 6.5%', null, null],
  ['Stocks rise as Nvidia earnings beat expectations', null, null],
  ['Ask HN: How do you find companies that are hiring?', null, null],
  ['Tell HN: I got laid off today', null, null],
  ['Indian startups raised $1.2 billion this week', null, null],
  ['Investors pour $4B into AI startups in Q3', null, null],
  ['Show HN: I built a tiny Lisp in a weekend', null, null],
  ['Show HN: My weekend project – a habit tracker for cats', null, null],
  ['Show HN: Hobbyist Lisp – a toy interpreter', null, null],
  ['Opinion: The Series A crunch is real', null, null],
  ['Layoffs at Meta raise questions about AI spending', null, null],
  ['Nvidia board approves $50 billion buyback', null, null],
  ['Ministry of Health opens new hospital in Kigali', null, null],
  ['Top 10 startups to watch in Singapore', null, null],
  ['Tech layoffs: Intel to cut 15,000 jobs', null, null],
  ['Former Google engineers raise $10M for AI startup', null, null],
  ['AI startups raised more than $100 billion in 2026', null, null],
  ['SoftBank Vision Fund invests $500M in Indian startups', null, null],
  ['UK pension funds commit £25bn to British startups', null, null],
  ['City of London opens new office in Singapore', null, null],
  ['Weekly deals: 12 startups raised $300M', null, null],
];

interface Outcome {
  title: string;
  expected: string | null;
  got: string | null;
  confidence: number;
  kindOk: boolean;
}

function evaluate(): Outcome[] {
  return GOLDEN.map(([title, company, kind]) => {
    const r = extractSignal(stripPublisherSuffix(title));
    return {
      title,
      expected: company,
      got: r?.companyName ?? null,
      confidence: r?.confidence ?? 0,
      kindOk: company === null || r === null || r.kind === kind,
    };
  });
}

describe('extraction golden set (rules only)', () => {
  const outcomes = evaluate();
  const positives = outcomes.filter((o) => o.expected !== null);
  const negatives = outcomes.filter((o) => o.expected === null);
  const answered = positives.filter((o) => o.got !== null);
  const correct = answered.filter((o) => o.got === o.expected);
  const rejected = negatives.filter((o) => o.got === null || o.confidence < REVIEW_BELOW);
  const hardRejected = negatives.filter((o) => o.got === null);
  const kindCorrect = correct.filter((o) => o.kindOk);
  const metrics = {
    headlines: outcomes.length,
    companyLabelled: positives.length,
    nonCompanyLabelled: negatives.length,
    precision: correct.length / Math.max(1, answered.length),
    recall: correct.length / Math.max(1, positives.length),
    kindAccuracy: kindCorrect.length / Math.max(1, correct.length),
    nonCompanyRejection: rejected.length / Math.max(1, negatives.length),
    nonCompanyRejectionStrict: hardRejected.length / Math.max(1, negatives.length),
  };

  it('has enough labelled headlines across kinds and regions', () => {
    expect(GOLDEN.length).toBeGreaterThanOrEqual(120);
    expect(negatives.length).toBeGreaterThanOrEqual(30);
  });

  it('meets the precision and rejection gates', () => {
    const wrong = answered.filter((o) => o.got !== o.expected).map((o) => `${o.title} → ${o.got} (want ${o.expected})`);
    const missed = positives.filter((o) => o.got === null).map((o) => o.title);
    const leaked = negatives.filter((o) => !rejected.includes(o)).map((o) => `${o.title} → ${o.got} (${o.confidence})`);
    const badKind = correct.filter((o) => !o.kindOk).map((o) => o.title);
    console.log(
      '[golden]',
      JSON.stringify(Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, Number.isInteger(v) ? v : Math.round(v * 1000) / 1000]))),
    );
    if (wrong.length) console.log('[golden] wrong names:\n  ' + wrong.join('\n  '));
    if (leaked.length) console.log('[golden] non-companies accepted:\n  ' + leaked.join('\n  '));
    if (badKind.length) console.log('[golden] wrong kind:\n  ' + badKind.join('\n  '));
    if (missed.length) console.log(`[golden] not answered by rules (left to the LLM): ${missed.length}\n  ` + missed.join('\n  '));

    expect(metrics.precision).toBeGreaterThanOrEqual(0.95);
    expect(metrics.nonCompanyRejection).toBeGreaterThanOrEqual(0.9);
    expect(metrics.kindAccuracy).toBeGreaterThanOrEqual(0.95);
  });
});
