import 'server-only';
import { z, ZodError } from 'zod';
import { generateJson } from '../llm/client';
import type { ExperienceItem } from '@/lib/database.types';

export const MAX_RESUME_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_CHARS = 30_000;
const MIN_TEXT_CHARS = 120;

export interface ParsedResume {
  full_name: string;
  headline: string;
  location: string;
  years_experience: number;
  summary: string;
  skills: string[];
  experience: ExperienceItem[];
  links: { github?: string; linkedin?: string; website?: string };
  suggested_roles: string[];
  suggested_industries: string[];
}

function userError(message: string): ZodError {
  return new ZodError([{ code: 'custom', path: [], message }]);
}

type Kind = 'pdf' | 'docx' | 'text';

function detectKind(file: File): Kind | null {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  if (name.endsWith('.pdf') || type === 'application/pdf') return 'pdf';
  if (name.endsWith('.docx') || type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  if (/\.(txt|md|markdown)$/.test(name) || type === 'text/plain' || type === 'text/markdown') return 'text';
  return null;
}

async function pdfText(buffer: Buffer): Promise<string> {
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

async function docxText(buffer: Buffer): Promise<string> {
  const mammoth = await import('mammoth');
  const extract = mammoth.extractRawText ?? (mammoth as unknown as { default: typeof mammoth }).default.extractRawText;
  return (await extract({ buffer })).value;
}

export function normaliseResumeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

/** PDF (text layer), DOCX, TXT or Markdown up to 5 MB. Throws user-readable validation errors. */
export async function extractResumeText(file: File): Promise<string> {
  if (file.size === 0) throw userError('That file is empty. Choose your resume file again.');
  if (file.size > MAX_RESUME_BYTES) throw userError('That file is over 5 MB. Upload a smaller PDF or DOCX, or paste the text.');
  const kind = detectKind(file);
  if (!kind) throw userError('Upload a PDF, DOCX, TXT or Markdown file, or paste your resume text.');

  const buffer = Buffer.from(await file.arrayBuffer());
  let raw: string;
  try {
    raw = kind === 'pdf' ? await pdfText(buffer) : kind === 'docx' ? await docxText(buffer) : buffer.toString('utf8');
  } catch (err) {
    console.error('[resume] extraction failed', kind, err instanceof Error ? err.message : err);
    throw userError(`We couldn't read that ${kind === 'text' ? 'file' : kind.toUpperCase()}. Try another format or paste your resume text.`);
  }

  const text = normaliseResumeText(raw);
  if (text.length < MIN_TEXT_CHARS) {
    throw userError(
      kind === 'pdf'
        ? "We couldn't find text in that PDF (it may be a scanned image). Paste your resume text instead."
        : 'That file has very little text. Paste your full resume text instead.',
    );
  }
  return text;
}

// ---------------------------------------------------------------------------
// Structured parsing
// ---------------------------------------------------------------------------

const str = (max: number) => z.string().catch('').transform((s) => s.trim().slice(0, max));
const strList = (maxItems: number, maxLen: number) =>
  z
    .array(z.string())
    .catch([])
    .transform((xs) => xs.map((x) => x.trim().slice(0, maxLen)).filter(Boolean).slice(0, maxItems));

const resumeSchema = z.object({
  full_name: str(120),
  headline: str(160),
  location: str(120),
  years_experience: z.coerce.number().catch(0).transform((n) => Math.max(0, Math.min(60, Math.round(n)))),
  summary: str(1200),
  skills: strList(60, 60),
  experience: z
    .array(
      z.object({
        title: str(120),
        company: str(120),
        start: str(40),
        end: str(40),
        highlights: strList(4, 400),
      }),
    )
    .catch([])
    .transform((xs) => xs.slice(0, 8)),
  links: z
    .object({ github: str(300).optional(), linkedin: str(300).optional(), website: str(300).optional() })
    .catch({}),
  suggested_roles: strList(5, 80),
  suggested_industries: strList(5, 80),
});

const RESUME_SYSTEM = `You extract structured data from a resume. Copy facts; never invent or embellish.
Rules:
- Use only information present in the resume text. Unknown fields: "" for strings, [] for lists, 0 for years_experience.
- full_name: the candidate's name exactly as written.
- headline: their current or most recent title and focus in under 12 words, using words from the resume.
- years_experience: total professional years implied by the dates; 0 if unclear.
- summary: 2-3 sentences in third person built only from resume facts.
- skills: up to 30 concrete skills, tools and languages that appear in the text, most important first, with standard casing (e.g. "TypeScript", "PostgreSQL", "Kubernetes", "Product strategy").
- experience: up to 8 roles, newest first. start/end as written (e.g. "Jan 2021", "2021", "Present"). highlights: up to 4 per role, the most impressive achievements, keeping every number, %, $ and unit verbatim.
- links: only URLs present in the text (github, linkedin, personal website).
- suggested_roles: 3-5 job titles this person is qualified for next, based on their experience.
- suggested_industries: 2-5 industries that fit their background (e.g. "Fintech", "Developer tools", "Healthcare").
Respond with one JSON object with keys: full_name, headline, location, years_experience, summary, skills, experience, links, suggested_roles, suggested_industries.`;

const CANONICAL_SKILLS: Record<string, string> = {
  javascript: 'JavaScript', typescript: 'TypeScript', nodejs: 'Node.js', 'node.js': 'Node.js', node: 'Node.js',
  postgresql: 'PostgreSQL', postgres: 'PostgreSQL', mysql: 'MySQL', mongodb: 'MongoDB', graphql: 'GraphQL',
  aws: 'AWS', gcp: 'GCP', azure: 'Azure', sql: 'SQL', css: 'CSS', html: 'HTML', 'next.js': 'Next.js', nextjs: 'Next.js',
  react: 'React', 'react native': 'React Native', vue: 'Vue', kubernetes: 'Kubernetes', k8s: 'Kubernetes', docker: 'Docker',
  python: 'Python', golang: 'Go', go: 'Go', rust: 'Rust', java: 'Java', kotlin: 'Kotlin', swift: 'Swift', 'c++': 'C++', 'c#': 'C#',
  terraform: 'Terraform', redis: 'Redis', kafka: 'Kafka', 'machine learning': 'Machine learning', ml: 'Machine learning',
  pytorch: 'PyTorch', tensorflow: 'TensorFlow', figma: 'Figma', 'ci/cd': 'CI/CD', ios: 'iOS', android: 'Android',
};

export function normaliseSkills(skills: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of skills) {
    const s = raw.replace(/\s+/g, ' ').trim();
    if (!s) continue;
    const lower = s.toLowerCase();
    const canonical = CANONICAL_SKILLS[lower] ?? (s === lower ? s.charAt(0).toUpperCase() + s.slice(1) : s);
    const key = canonical.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(canonical);
    if (out.length === 30) break;
  }
  return out;
}

function appears(needle: string, haystack: string): boolean {
  const n = needle.toLowerCase().replace(/\s+/g, ' ').trim();
  return !n || haystack.includes(n);
}

/** Drops anything that cannot be traced back to the resume text. */
function ground(parsed: z.infer<typeof resumeSchema>, text: string): ParsedResume {
  const hay = text.toLowerCase().replace(/\s+/g, ' ');
  const numbersIn = (s: string) => s.match(/\d+(?:[.,]\d+)*/g) ?? [];
  const linkOk = (url?: string) => (url && hay.includes(url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '')) ? url : undefined);

  const experience = parsed.experience
    .filter((e) => (e.title || e.company) && appears(e.company, hay))
    .map((e) => ({
      ...e,
      // A highlight whose numbers are not in the resume was embellished; drop it.
      highlights: e.highlights.filter((h) => numbersIn(h).every((n) => hay.includes(n))),
    }));

  const links: ParsedResume['links'] = {};
  for (const k of ['github', 'linkedin', 'website'] as const) {
    const v = linkOk(parsed.links[k]);
    if (v) links[k] = v.startsWith('http') ? v : `https://${v}`;
  }

  return {
    full_name: appears(parsed.full_name, hay) ? parsed.full_name : '',
    headline: parsed.headline,
    location: appears(parsed.location, hay) ? parsed.location : '',
    years_experience: parsed.years_experience,
    summary: parsed.summary,
    skills: normaliseSkills(parsed.skills),
    experience,
    links,
    suggested_roles: parsed.suggested_roles,
    suggested_industries: parsed.suggested_industries,
  };
}

export async function parseResume(userId: string, text: string): Promise<ParsedResume> {
  const clean = normaliseResumeText(text);
  if (clean.length < MIN_TEXT_CHARS) throw userError('Paste your full resume text (at least a few lines).');
  const parsed = await generateJson({
    purpose: 'resume-parse',
    userId,
    tier: 'fast',
    system: RESUME_SYSTEM,
    prompt: `RESUME TEXT\n"""\n${clean}\n"""`,
    temperature: 0.1,
    maxTokens: 3000,
    schema: resumeSchema,
  });
  return ground(parsed, clean);
}
