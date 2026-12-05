/**
 * Phrases and formatting that push a cold email toward the spam folder.
 * Monetary amounts are deliberately not flagged: citing a company's raise ("$12M Series A") is normal here.
 */

const SPAM_PHRASES: string[] = [
  'buy now', 'click here', 'order now', 'limited time', 'act now', 'urgent',
  'congratulations', 'you have been selected', 'free offer',
  'no cost', 'no obligation', 'satisfaction guaranteed', 'risk free', 'risk-free',
  'money back', 'earn extra', 'make money', 'cash bonus',
  'dear sir', 'dear madam', 'to whom it may concern',
  '100% free', '100% guaranteed', 'as seen on', 'call now', 'claim your',
  'lowest price', 'best price', 'save big', 'special promotion', 'incredible deal', 'amazing offer',
];

/** Common acronyms that are fine in upper case. */
const ALLOWED_CAPS = new Set([
  'HTML', 'JSON', 'HTTP', 'HTTPS', 'REST', 'GRPC', 'CI', 'CD', 'AWS', 'GCP', 'SAAS', 'B2B', 'B2C', 'CEO', 'CTO',
  'CFO', 'COO', 'CPO', 'VPE', 'MLOPS', 'LLM', 'LLMS', 'NLP', 'SDK', 'SDKS', 'APIS', 'YAML', 'GDPR', 'SOC2', 'HIPAA',
  'KPI', 'KPIS', 'OKR', 'OKRS', 'IPO', 'NASA', 'NYSE', 'UTC', 'ASAP', 'FAANG', 'IEEE', 'SQL', 'NOSQL', 'CRUD',
  'IOS', 'MVP', 'PCI', 'SRE', 'DEVOPS', 'GPU', 'GPUS', 'CUDA', 'ETL', 'ELT', 'OLAP', 'OLTP', 'WASM', 'UIKIT',
]);

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PHRASE_REGEXES = SPAM_PHRASES.map((phrase) => ({
  phrase,
  regex: new RegExp(`(?<![\\w-])${escapeRegex(phrase)}(?![\\w-])`, 'i'),
}));

/** Returns human-readable spam issues found in the subject and body. */
export function findSpamTriggers(subject: string, body: string): string[] {
  const text = `${subject}\n${body}`;
  const issues: string[] = [];

  for (const { phrase, regex } of PHRASE_REGEXES) {
    if (regex.test(text)) issues.push(`"${phrase}"`);
  }

  const shouting = (text.match(/\b[A-Z]{4,}\b/g) ?? []).filter((w) => !ALLOWED_CAPS.has(w));
  if (shouting.length > 0) issues.push(`all-caps words (${[...new Set(shouting)].slice(0, 3).join(', ')})`);

  if (/[!?]{2,}/.test(text)) issues.push('repeated "!" or "?"');
  if ((text.match(/!/g) ?? []).length > 2) issues.push('more than two exclamation marks');
  if (/\b(?:click|tap) (?:here|below)\b/i.test(text) && !issues.includes('"click here"')) issues.push('"click here"-style links');

  return issues;
}
