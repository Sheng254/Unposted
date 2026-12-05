/**
 * Shared vocabularies: industries, role families and countries.
 * Pure and isomorphic. Used by extraction, enrichment, matching and the UI.
 */

// ---------------------------------------------------------------------------
// Industries
// ---------------------------------------------------------------------------

export const INDUSTRIES = [
  'AI / Machine Learning',
  'Developer tools',
  'Infrastructure',
  'Data & Analytics',
  'Security',
  'Fintech',
  'Financial services',
  'Insurance',
  'Healthcare',
  'Healthcare providers',
  'Biotech',
  'Pharma',
  'Medical devices',
  'Climate & Energy',
  'Robotics',
  'Hardware & Semiconductors',
  'Space & Aerospace',
  'Defense',
  'Mobility & Automotive',
  'Manufacturing',
  'Construction & Real estate',
  'Retail & E-commerce',
  'Consumer',
  'Food & Beverage',
  'Hospitality & Travel',
  'Logistics & Supply chain',
  'Education',
  'Media & Entertainment',
  'Gaming',
  'Crypto',
  'HR & Recruiting',
  'Marketing & Advertising',
  'Legal',
  'Government & Public sector',
  'Nonprofit',
  'Agriculture',
  'Telecom',
  'Enterprise software',
  'Other',
] as const;

export type Industry = (typeof INDUSTRIES)[number];

/** Industries counted as "tech" for coverage metrics (everything else is non-tech). */
export const TECH_INDUSTRIES: readonly Industry[] = [
  'AI / Machine Learning', 'Developer tools', 'Infrastructure', 'Data & Analytics', 'Security', 'Fintech',
  'Robotics', 'Hardware & Semiconductors', 'Crypto', 'Enterprise software', 'Gaming',
];

/**
 * Lower-case terms (including older labels) that map to a canonical industry.
 * Each canonical label also maps to itself (case-insensitively) via `normalizeIndustry`.
 */
export const industrySynonyms: Readonly<Record<string, Industry>> = {
  ai: 'AI / Machine Learning', 'artificial intelligence': 'AI / Machine Learning', 'machine learning': 'AI / Machine Learning',
  ml: 'AI / Machine Learning', llm: 'AI / Machine Learning', llms: 'AI / Machine Learning', genai: 'AI / Machine Learning',
  'generative ai': 'AI / Machine Learning', 'computer vision': 'AI / Machine Learning', 'ai agents': 'AI / Machine Learning',
  devtools: 'Developer tools', 'dev tools': 'Developer tools', 'developer productivity': 'Developer tools', 'open source': 'Developer tools',
  infra: 'Infrastructure', cloud: 'Infrastructure', devops: 'Infrastructure', database: 'Infrastructure', databases: 'Infrastructure',
  compute: 'Infrastructure', 'data center': 'Infrastructure', 'data centers': 'Infrastructure',
  data: 'Data & Analytics', analytics: 'Data & Analytics', 'business intelligence': 'Data & Analytics',
  cybersecurity: 'Security', infosec: 'Security', 'cyber security': 'Security', identity: 'Security', privacy: 'Security',
  payments: 'Fintech', neobank: 'Fintech', 'digital banking': 'Fintech', lending: 'Fintech', insurtech: 'Insurance',
  banking: 'Financial services', bank: 'Financial services', finance: 'Financial services', 'asset management': 'Financial services',
  'wealth management': 'Financial services', 'investment banking': 'Financial services', accounting: 'Financial services',
  insurer: 'Insurance', reinsurance: 'Insurance',
  health: 'Healthcare', healthtech: 'Healthcare', 'digital health': 'Healthcare', 'health tech': 'Healthcare', medtech: 'Medical devices',
  hospital: 'Healthcare providers', hospitals: 'Healthcare providers', clinic: 'Healthcare providers', clinics: 'Healthcare providers',
  'health system': 'Healthcare providers', 'care provider': 'Healthcare providers', dental: 'Healthcare providers',
  'life sciences': 'Biotech', 'drug discovery': 'Biotech', genomics: 'Biotech', therapeutics: 'Biotech', biotechnology: 'Biotech',
  pharmaceutical: 'Pharma', pharmaceuticals: 'Pharma', 'medical device': 'Medical devices', diagnostics: 'Medical devices',
  climate: 'Climate & Energy', 'climate tech': 'Climate & Energy', climatetech: 'Climate & Energy', energy: 'Climate & Energy',
  cleantech: 'Climate & Energy', solar: 'Climate & Energy', battery: 'Climate & Energy', batteries: 'Climate & Energy',
  nuclear: 'Climate & Energy', fusion: 'Climate & Energy', utilities: 'Climate & Energy', 'oil and gas': 'Climate & Energy',
  robots: 'Robotics', automation: 'Robotics', drones: 'Robotics', humanoid: 'Robotics',
  hardware: 'Hardware & Semiconductors', semiconductors: 'Hardware & Semiconductors', semiconductor: 'Hardware & Semiconductors',
  chips: 'Hardware & Semiconductors', electronics: 'Hardware & Semiconductors',
  space: 'Space & Aerospace', aerospace: 'Space & Aerospace', satellites: 'Space & Aerospace', aviation: 'Space & Aerospace',
  defence: 'Defense', 'national security': 'Defense',
  mobility: 'Mobility & Automotive', automotive: 'Mobility & Automotive', ev: 'Mobility & Automotive',
  'electric vehicles': 'Mobility & Automotive', transportation: 'Mobility & Automotive',
  industrial: 'Manufacturing', factory: 'Manufacturing', 'advanced manufacturing': 'Manufacturing',
  'real estate': 'Construction & Real estate', proptech: 'Construction & Real estate', construction: 'Construction & Real estate',
  retail: 'Retail & E-commerce', 'e-commerce': 'Retail & E-commerce', ecommerce: 'Retail & E-commerce', commerce: 'Retail & E-commerce',
  marketplace: 'Retail & E-commerce', 'consumer apps': 'Consumer', social: 'Consumer', b2c: 'Consumer', beauty: 'Consumer',
  wellness: 'Consumer', fashion: 'Consumer',
  food: 'Food & Beverage', beverage: 'Food & Beverage', restaurants: 'Food & Beverage', foodtech: 'Food & Beverage',
  hospitality: 'Hospitality & Travel', travel: 'Hospitality & Travel', hotels: 'Hospitality & Travel', tourism: 'Hospitality & Travel',
  logistics: 'Logistics & Supply chain', 'supply chain': 'Logistics & Supply chain', shipping: 'Logistics & Supply chain',
  freight: 'Logistics & Supply chain',
  edtech: 'Education', learning: 'Education', university: 'Education', schools: 'Education',
  media: 'Media & Entertainment', entertainment: 'Media & Entertainment', publishing: 'Media & Entertainment',
  music: 'Media & Entertainment', 'creator economy': 'Media & Entertainment', video: 'Media & Entertainment',
  games: 'Gaming', 'game development': 'Gaming', esports: 'Gaming',
  web3: 'Crypto', blockchain: 'Crypto', defi: 'Crypto', cryptocurrency: 'Crypto',
  hr: 'HR & Recruiting', 'hr tech': 'HR & Recruiting', recruiting: 'HR & Recruiting', staffing: 'HR & Recruiting',
  marketing: 'Marketing & Advertising', advertising: 'Marketing & Advertising', adtech: 'Marketing & Advertising',
  martech: 'Marketing & Advertising',
  legaltech: 'Legal', 'legal tech': 'Legal', 'law firm': 'Legal', compliance: 'Legal', regtech: 'Legal',
  government: 'Government & Public sector', 'public sector': 'Government & Public sector', govtech: 'Government & Public sector',
  'non-profit': 'Nonprofit', charity: 'Nonprofit', ngo: 'Nonprofit', foundation: 'Nonprofit',
  agtech: 'Agriculture', farming: 'Agriculture', agritech: 'Agriculture',
  telecommunications: 'Telecom', telco: 'Telecom', '5g': 'Telecom',
  enterprise: 'Enterprise software', saas: 'Enterprise software', 'b2b saas': 'Enterprise software', crm: 'Enterprise software',
  productivity: 'Enterprise software', erp: 'Enterprise software',
  // Older labels used before the taxonomy was broadened.
  'hardware & semiconductors': 'Hardware & Semiconductors', 'space & aerospace': 'Space & Aerospace',
  'mobility & automotive': 'Mobility & Automotive', 'construction & real estate': 'Construction & Real estate',
  'retail & e-commerce': 'Retail & E-commerce', 'media & entertainment': 'Media & Entertainment',
  'marketing & advertising': 'Marketing & Advertising', 'logistics & supply chain': 'Logistics & Supply chain',
};

const INDUSTRY_BY_LOWER = new Map<string, Industry>(INDUSTRIES.map((i) => [i.toLowerCase(), i]));

/** Canonical industry for a label or synonym ("cybersecurity" → "Security"), or null. */
export function normalizeIndustry(text: string | null | undefined): Industry | null {
  const t = (text ?? '').trim().toLowerCase();
  if (!t) return null;
  return INDUSTRY_BY_LOWER.get(t) ?? industrySynonyms[t] ?? null;
}

export function isTechIndustry(industry: string | null | undefined): boolean {
  const canonical = normalizeIndustry(industry);
  return canonical !== null && TECH_INDUSTRIES.includes(canonical);
}

// ---------------------------------------------------------------------------
// Role families
// ---------------------------------------------------------------------------

export const ROLE_FAMILY_IDS = [
  'engineering', 'data', 'product', 'design', 'sales', 'marketing', 'customer_success', 'operations', 'finance',
  'people', 'legal', 'healthcare', 'education', 'research', 'manufacturing',
] as const;

export type RoleFamilyId = (typeof ROLE_FAMILY_IDS)[number];

export interface RoleFamily {
  id: RoleFamilyId;
  label: string;
  /** Matches job titles and free text that belong to this family. */
  pattern: RegExp;
}

export const ROLE_FAMILIES: readonly RoleFamily[] = [
  { id: 'engineering', label: 'Engineering', pattern: /\bengineer|\bdeveloper\b|\bswe\b|\bsde\b|programmer|devops|\bsre\b|software architect|\bcto\b|tech lead|full[- ]?stack|back[- ]?end|front[- ]?end|\bmobile\b|\bios\b|android|firmware|embedded|infrastructure|platform team|security engineer/i },
  { id: 'data', label: 'Data', pattern: /\bdata (?:scien|engineer|analy)|\bml\b|machine learning|\bai engineer|analytics|\bbi\b|business intelligence|statistic|quantitative|data platform/i },
  { id: 'product', label: 'Product', pattern: /product manag|product owner|\bpm\b|head of product|product lead|\bcpo\b|chief product/i },
  { id: 'design', label: 'Design', pattern: /design|\bux\b|\bui\b|user research|creative director|illustrat/i },
  { id: 'sales', label: 'Sales', pattern: /\bsales\b|account exec|\bae\b|business development|\bbdr\b|\bsdr\b|partnership|channel manager|\bcro\b|revenue|key account/i },
  { id: 'marketing', label: 'Marketing', pattern: /marketing|\bgrowth\b|brand|content (?:writer|strateg|market)|\bseo\b|communications|\bpr\b|social media|developer relations|devrel|\bcmo\b/i },
  { id: 'customer_success', label: 'Customer success', pattern: /customer (?:success|support|service|experience)|support (?:engineer|specialist|agent)|account manag|client (?:services|relations)|implementation|onboarding specialist/i },
  { id: 'operations', label: 'Operations', pattern: /operations|\bops\b|\bcoo\b|chief of staff|program manag|project manag|business analyst|strategy|procurement|office manag|administrat/i },
  { id: 'finance', label: 'Finance & accounting', pattern: /financ|accountant|accounting|\bcfo\b|controller|\bfp&a\b|treasury|audit|\btax\b|bookkeep|payroll|investment analyst|credit analyst|risk analyst|actuar/i },
  { id: 'people', label: 'People & HR', pattern: /\bhr\b|human resources|people (?:ops|operations|partner|team)|recruit|talent|\bchro\b|learning and development|compensation/i },
  { id: 'legal', label: 'Legal', pattern: /legal|counsel|lawyer|attorney|paralegal|compliance|solicitor|\bclo\b|privacy officer|contracts manag/i },
  { id: 'healthcare', label: 'Healthcare & clinical', pattern: /nurse|nursing|physician|doctor|clinic|clinical|pharmacist|therapist|medical|surgeon|dentist|caregiver|radiolog|patient|\brn\b|\bmd\b|healthcare/i },
  { id: 'education', label: 'Education & training', pattern: /teacher|teaching|tutor|lecturer|professor|instructor|educat|curriculum|trainer|training|school/i },
  { id: 'research', label: 'Research & science', pattern: /research|scientist|\blab\b|laboratory|chemist|biolog|physicist|\bphd\b|postdoc|r&d/i },
  { id: 'manufacturing', label: 'Manufacturing & supply chain', pattern: /manufactur|production|supply chain|logistics|warehouse|plant manag|quality (?:engineer|assurance|control)|technician|machinist|operator|assembly|procurement|inventory|fleet/i },
];

/** Role families mentioned in a title or free text, in taxonomy order. */
export function roleFamiliesIn(text: string): RoleFamilyId[] {
  return ROLE_FAMILIES.filter((f) => f.pattern.test(text)).map((f) => f.id);
}

// ---------------------------------------------------------------------------
// Countries
// ---------------------------------------------------------------------------

export interface CountryInfo {
  code: string;
  name: string;
  /** Other names and demonyms (lower-case) that refer to the country. */
  aliases: readonly string[];
  /** Major cities and business hubs (lower-case). For the US, also states and their abbreviations. */
  cities: readonly string[];
}

const US_STATES: Array<[string, string]> = [
  ['alabama', 'al'], ['alaska', 'ak'], ['arizona', 'az'], ['arkansas', 'ar'], ['california', 'ca'], ['colorado', 'co'],
  ['connecticut', 'ct'], ['delaware', 'de'], ['florida', 'fl'], ['georgia', 'ga'], ['hawaii', 'hi'], ['idaho', 'id'],
  ['illinois', 'il'], ['indiana', 'in'], ['iowa', 'ia'], ['kansas', 'ks'], ['kentucky', 'ky'], ['louisiana', 'la'],
  ['maine', 'me'], ['maryland', 'md'], ['massachusetts', 'ma'], ['michigan', 'mi'], ['minnesota', 'mn'],
  ['mississippi', 'ms'], ['missouri', 'mo'], ['montana', 'mt'], ['nebraska', 'ne'], ['nevada', 'nv'],
  ['new hampshire', 'nh'], ['new jersey', 'nj'], ['new mexico', 'nm'], ['new york', 'ny'], ['north carolina', 'nc'],
  ['north dakota', 'nd'], ['ohio', 'oh'], ['oklahoma', 'ok'], ['oregon', 'or'], ['pennsylvania', 'pa'],
  ['rhode island', 'ri'], ['south carolina', 'sc'], ['south dakota', 'sd'], ['tennessee', 'tn'], ['texas', 'tx'],
  ['utah', 'ut'], ['vermont', 'vt'], ['virginia', 'va'], ['washington', 'wa'], ['west virginia', 'wv'],
  ['wisconsin', 'wi'], ['wyoming', 'wy'], ['district of columbia', 'dc'],
];

/** Full US state names (lower-case). Two-letter abbreviations are matched only in "City, ST" form. */
const US_STATE_NAMES = US_STATES.map(([name]) => name);
const US_STATE_CODES = new Set(US_STATES.map(([, code]) => code));

export const COUNTRIES: readonly CountryInfo[] = [
  { code: 'US', name: 'United States', aliases: ['usa', 'u.s.', 'u.s.a.', 'us', 'united states of america', 'america', 'american'],
    cities: ['san francisco', 'new york', 'new york city', 'nyc', 'brooklyn', 'manhattan', 'los angeles', 'seattle', 'boston', 'austin',
      'chicago', 'palo alto', 'mountain view', 'menlo park', 'sunnyvale', 'san jose', 'san mateo', 'redwood city', 'oakland', 'berkeley',
      'san diego', 'denver', 'boulder', 'miami', 'atlanta', 'dallas', 'houston', 'philadelphia', 'pittsburgh', 'washington, d.c.',
      'washington dc', 'raleigh', 'durham', 'salt lake city', 'phoenix', 'minneapolis', 'detroit', 'nashville', 'portland',
      'cambridge, ma', 'bay area', 'silicon valley', 'santa monica', 'irvine', 'columbus', 'baltimore', 'st. louis', 'kansas city',
      'cincinnati', 'charlotte', 'tampa', 'orlando', 'las vegas', 'sacramento', 'santa clara', 'cupertino', 'jersey city',
      'stamford', 'new haven', 'providence', 'madison', 'ann arbor', 'indianapolis', 'cleveland', 'milwaukee', 'honolulu',
      ...US_STATE_NAMES] },
  { code: 'CA', name: 'Canada', aliases: ['canadian'], cities: ['toronto', 'vancouver', 'montreal', 'montréal', 'ottawa', 'calgary', 'edmonton', 'waterloo', 'kitchener', 'quebec city', 'halifax', 'winnipeg', 'ontario', 'british columbia', 'quebec', 'alberta'] },
  { code: 'MX', name: 'Mexico', aliases: ['mexican', 'méxico'], cities: ['mexico city', 'ciudad de méxico', 'cdmx', 'guadalajara', 'monterrey', 'puebla', 'tijuana', 'querétaro'] },
  { code: 'BR', name: 'Brazil', aliases: ['brazilian', 'brasil'], cities: ['são paulo', 'sao paulo', 'rio de janeiro', 'belo horizonte', 'brasília', 'brasilia', 'curitiba', 'porto alegre', 'florianópolis', 'florianopolis', 'recife'] },
  { code: 'AR', name: 'Argentina', aliases: ['argentine', 'argentinian'], cities: ['buenos aires', 'córdoba', 'cordoba', 'rosario', 'mendoza'] },
  { code: 'CO', name: 'Colombia', aliases: ['colombian'], cities: ['bogotá', 'bogota', 'medellín', 'medellin', 'cali', 'barranquilla'] },
  { code: 'GB', name: 'United Kingdom', aliases: ['uk', 'u.k.', 'britain', 'great britain', 'british', 'england', 'english', 'scotland', 'scottish', 'wales', 'welsh', 'northern ireland'],
    cities: ['london', 'manchester', 'edinburgh', 'glasgow', 'birmingham', 'bristol', 'leeds', 'cambridge', 'oxford', 'liverpool', 'belfast', 'cardiff', 'newcastle', 'sheffield', 'nottingham', 'brighton'] },
  { code: 'IE', name: 'Ireland', aliases: ['irish', 'republic of ireland'], cities: ['dublin', 'cork', 'galway', 'limerick'] },
  { code: 'DE', name: 'Germany', aliases: ['german', 'deutschland'], cities: ['berlin', 'munich', 'münchen', 'hamburg', 'frankfurt', 'cologne', 'köln', 'stuttgart', 'düsseldorf', 'dusseldorf', 'leipzig', 'dresden', 'heidelberg', 'karlsruhe', 'hannover', 'nuremberg'] },
  { code: 'FR', name: 'France', aliases: ['french'], cities: ['paris', 'lyon', 'marseille', 'toulouse', 'bordeaux', 'lille', 'nantes', 'grenoble', 'montpellier', 'strasbourg', 'sophia antipolis'] },
  { code: 'NL', name: 'Netherlands', aliases: ['dutch', 'holland', 'the netherlands'], cities: ['amsterdam', 'rotterdam', 'the hague', 'utrecht', 'eindhoven', 'delft', 'groningen', 'leiden'] },
  { code: 'BE', name: 'Belgium', aliases: ['belgian'], cities: ['brussels', 'antwerp', 'ghent', 'leuven', 'liège'] },
  { code: 'CH', name: 'Switzerland', aliases: ['swiss'], cities: ['zurich', 'zürich', 'geneva', 'basel', 'lausanne', 'bern', 'zug', 'lugano'] },
  { code: 'AT', name: 'Austria', aliases: ['austrian'], cities: ['vienna', 'wien', 'graz', 'linz', 'salzburg', 'innsbruck'] },
  { code: 'ES', name: 'Spain', aliases: ['spanish', 'españa'], cities: ['madrid', 'barcelona', 'valencia', 'seville', 'sevilla', 'málaga', 'malaga', 'bilbao', 'zaragoza'] },
  { code: 'PT', name: 'Portugal', aliases: ['portuguese'], cities: ['lisbon', 'lisboa', 'porto', 'braga', 'coimbra'] },
  { code: 'IT', name: 'Italy', aliases: ['italian', 'italia'], cities: ['milan', 'milano', 'rome', 'roma', 'turin', 'torino', 'florence', 'bologna', 'naples', 'genoa'] },
  { code: 'SE', name: 'Sweden', aliases: ['swedish'], cities: ['stockholm', 'gothenburg', 'göteborg', 'malmö', 'malmo', 'uppsala', 'lund'] },
  { code: 'NO', name: 'Norway', aliases: ['norwegian'], cities: ['oslo', 'bergen', 'trondheim', 'stavanger'] },
  { code: 'DK', name: 'Denmark', aliases: ['danish'], cities: ['copenhagen', 'aarhus', 'odense', 'aalborg'] },
  { code: 'FI', name: 'Finland', aliases: ['finnish'], cities: ['helsinki', 'espoo', 'tampere', 'oulu', 'turku'] },
  { code: 'EE', name: 'Estonia', aliases: ['estonian'], cities: ['tallinn', 'tartu'] },
  { code: 'TR', name: 'Turkey', aliases: ['turkish', 'türkiye', 'turkiye'], cities: ['istanbul', 'ankara', 'izmir', 'bursa', 'antalya'] },
  { code: 'PK', name: 'Pakistan', aliases: ['pakistani'], cities: ['karachi', 'lahore', 'islamabad', 'rawalpindi', 'faisalabad'] },
  { code: 'PL', name: 'Poland', aliases: ['polish'], cities: ['warsaw', 'kraków', 'krakow', 'wrocław', 'wroclaw', 'gdańsk', 'gdansk', 'poznań', 'poznan', 'łódź'] },
  { code: 'IL', name: 'Israel', aliases: ['israeli'], cities: ['tel aviv', 'jerusalem', 'haifa', 'herzliya', 'ramat gan', 'petah tikva', "be'er sheva"] },
  { code: 'AE', name: 'United Arab Emirates', aliases: ['uae', 'u.a.e.', 'emirati', 'emirates'], cities: ['dubai', 'abu dhabi', 'sharjah'] },
  { code: 'SA', name: 'Saudi Arabia', aliases: ['saudi', 'ksa'], cities: ['riyadh', 'jeddah', 'dammam', 'neom'] },
  { code: 'EG', name: 'Egypt', aliases: ['egyptian'], cities: ['cairo', 'alexandria', 'giza'] },
  { code: 'NG', name: 'Nigeria', aliases: ['nigerian'], cities: ['lagos', 'abuja', 'ibadan', 'port harcourt'] },
  { code: 'KE', name: 'Kenya', aliases: ['kenyan'], cities: ['nairobi', 'mombasa', 'kisumu'] },
  { code: 'ZA', name: 'South Africa', aliases: ['south african'], cities: ['johannesburg', 'cape town', 'durban', 'pretoria', 'stellenbosch'] },
  { code: 'IN', name: 'India', aliases: ['indian', 'bharat'], cities: ['bengaluru', 'bangalore', 'mumbai', 'new delhi', 'delhi', 'gurugram', 'gurgaon', 'noida', 'hyderabad', 'chennai', 'pune', 'kolkata', 'ahmedabad', 'jaipur', 'kochi'] },
  { code: 'SG', name: 'Singapore', aliases: ['singaporean'], cities: ['singapore'] },
  { code: 'MY', name: 'Malaysia', aliases: ['malaysian'], cities: ['kuala lumpur', 'penang', 'johor bahru', 'cyberjaya', 'petaling jaya'] },
  { code: 'ID', name: 'Indonesia', aliases: ['indonesian'], cities: ['jakarta', 'surabaya', 'bandung', 'bali', 'yogyakarta'] },
  { code: 'PH', name: 'Philippines', aliases: ['filipino', 'philippine'], cities: ['manila', 'makati', 'cebu', 'taguig', 'quezon city', 'pasig'] },
  { code: 'VN', name: 'Vietnam', aliases: ['vietnamese', 'viet nam'], cities: ['ho chi minh city', 'saigon', 'hanoi', 'da nang'] },
  { code: 'TH', name: 'Thailand', aliases: ['thai'], cities: ['bangkok', 'chiang mai', 'phuket'] },
  { code: 'HK', name: 'Hong Kong', aliases: ['hong kong sar'], cities: ['hong kong', 'kowloon'] },
  { code: 'TW', name: 'Taiwan', aliases: ['taiwanese'], cities: ['taipei', 'hsinchu', 'taichung', 'kaohsiung'] },
  { code: 'CN', name: 'China', aliases: ['chinese', 'prc', "people's republic of china", 'mainland china'], cities: ['beijing', 'shanghai', 'shenzhen', 'hangzhou', 'guangzhou', 'chengdu', 'suzhou', 'nanjing', 'wuhan', 'xiamen', "xi'an"] },
  { code: 'JP', name: 'Japan', aliases: ['japanese'], cities: ['tokyo', 'osaka', 'kyoto', 'yokohama', 'fukuoka', 'nagoya', 'sapporo'] },
  { code: 'KR', name: 'South Korea', aliases: ['korea', 'korean', 'south korean', 'republic of korea'], cities: ['seoul', 'busan', 'incheon', 'pangyo', 'daejeon', 'seongnam'] },
  { code: 'AU', name: 'Australia', aliases: ['australian', 'aussie'], cities: ['sydney', 'melbourne', 'brisbane', 'perth', 'adelaide', 'canberra', 'gold coast', 'new south wales', 'victoria', 'queensland'] },
  { code: 'NZ', name: 'New Zealand', aliases: ['kiwi', 'new zealander', 'aotearoa'], cities: ['auckland', 'wellington', 'christchurch', 'dunedin'] },
];

const COUNTRY_BY_CODE = new Map(COUNTRIES.map((c) => [c.code, c]));

/** Names/aliases → code, longest first so "south korea" wins over "korea". */
const NAME_ENTRIES: Array<[string, string]> = COUNTRIES.flatMap((c) =>
  [c.name.toLowerCase(), ...c.aliases].map((n): [string, string] => [n, c.code]),
).sort((a, b) => b[0].length - a[0].length);

/** Cities → code. A city name that is also a country (Singapore, Hong Kong) maps to that country. */
const CITY_ENTRIES: Array<[string, string]> = COUNTRIES.flatMap((c) => c.cities.map((city): [string, string] => [city, c.code]))
  // Ambiguous: "cambridge" (GB) vs "cambridge, ma" (US) — the longer, more specific form wins below.
  .sort((a, b) => b[0].length - a[0].length);
const CITY_MAP = new Map<string, string>();
for (const [city, code] of CITY_ENTRIES) if (!CITY_MAP.has(city)) CITY_MAP.set(city, code);

function clean(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWord(haystack: string, needle: string): boolean {
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRe(needle)}(?:$|[^\\p{L}\\p{N}])`, 'u').test(haystack);
}

export function countryName(code: string): string | null {
  return COUNTRY_BY_CODE.get(code.toUpperCase())?.name ?? null;
}

/** ISO alpha-2 for a city or region name ("Bengaluru" → "IN", "Texas" → "US", "Austin, TX" → "US"), or null. */
export function cityToCountry(city: string | null | undefined): string | null {
  const t = clean(city ?? '');
  if (!t) return null;
  const direct = CITY_MAP.get(t);
  if (direct) return direct;
  // "Austin, TX" / "Palo Alto, CA" — a trailing US state abbreviation.
  const parts = t.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    if (US_STATE_CODES.has(last.replace(/\./g, '')) && last.length <= 3) return 'US';
    const lastCountry = normalizeCountry(last);
    if (lastCountry) return lastCountry;
    const firstCity = CITY_MAP.get(parts[0]);
    if (firstCity) return firstCity;
  }
  return null;
}

/**
 * ISO alpha-2 for free text that names a country, a demonym or a known city:
 * "SG" → "SG", "Singapore" → "SG", "London, UK" → "GB", "Danish" → "DK", "Bengaluru" → "IN".
 * Returns null when nothing is recognised. Country names win over cities.
 */
export function normalizeCountry(text: string | null | undefined): string | null {
  const raw = (text ?? '').trim();
  if (!raw) return null;
  // Bare ISO code, case-sensitive for two letters to avoid "in"/"de" words.
  if (/^[A-Z]{2}$/.test(raw)) {
    if (raw === 'UK') return 'GB';
    return COUNTRY_BY_CODE.has(raw) ? raw : null;
  }
  const t = clean(raw);
  for (const [name, code] of NAME_ENTRIES) {
    // Very short aliases ("us", "uk") only as the whole text or a trailing ", UK" part.
    if (name.length <= 3 && !/\./.test(name)) {
      if (t === name || new RegExp(`,\\s*${escapeRe(name)}$`).test(t)) return code;
      continue;
    }
    if (containsWord(t, name)) return code;
  }
  const city = cityToCountry(raw);
  if (city) return city;
  for (const [cityName, code] of CITY_ENTRIES) {
    if (cityName.length >= 4 && containsWord(t, cityName)) return code;
  }
  return null;
}

/** Best-effort city from a location string ("Berlin, Germany" → "Berlin"), '' when only a country is given. */
export function cityFromLocation(text: string | null | undefined): string {
  const raw = (text ?? '').trim();
  if (!raw) return '';
  const first = raw.split(/[,/|;]/)[0].trim();
  const t = clean(first);
  if (CITY_MAP.has(t) && !US_STATE_NAMES.includes(t) && !NAME_ENTRIES.some(([n]) => n === t && t !== 'singapore' && t !== 'hong kong')) {
    return first;
  }
  return '';
}

/**
 * True when free text names the country itself, a demonym or one of its known cities (word match):
 * used to refuse a location a model asserts but the text does not state.
 */
export function mentionsCountry(text: string | null | undefined, code: string): boolean {
  const info = COUNTRY_BY_CODE.get(code.toUpperCase());
  if (!info) return false;
  const raw = text ?? '';
  const t = clean(raw);
  if (!t) return false;
  if (new RegExp(`(?:^|[^A-Za-z])${escapeRe(info.code)}(?:$|[^A-Za-z])`).test(raw) && info.code !== 'IN') return true;
  if (info.code === 'GB' && /(?:^|[^A-Za-z])UK(?:$|[^A-Za-z])/.test(raw)) return true;
  const names = [info.name.toLowerCase(), ...info.aliases.filter((a) => a.length > 3 || a.includes('.')), ...info.cities.filter((c) => c.length >= 4)];
  return names.some((n) => containsWord(t, n));
}
