import { slugify } from './extract';

/**
 * Company de-duplication.
 *
 * Headlines name the same company in different ways: "Askel" and "Askel Healthcare",
 * "Method" and "Method Security". We merge two names only when one is the other plus
 * trailing generic descriptor words AND the bare name exists on its own. That keeps
 * genuinely different companies apart ("Scale AI" vs "Scale Computing" share a core
 * but neither is the bare "Scale", so they are left alone). Conflicting domains always
 * block a merge.
 */

const DESCRIPTORS = new Set([
  'ai', 'labs', 'lab', 'hq', 'app', 'apps', 'inc', 'co', 'company', 'group', 'global', 'holdings',
  'technologies', 'technology', 'tech', 'systems', 'software', 'solutions', 'platform', 'platforms',
  'networks', 'network', 'cloud', 'data', 'analytics', 'security', 'cyber', 'cybersecurity',
  'computer', 'computing', 'compute', 'robotics', 'robots', 'automation', 'dynamics', 'devices',
  'health', 'healthcare', 'medical', 'bio', 'biosciences', 'bioscience', 'biotech', 'therapeutics', 'pharma',
  'energy', 'power', 'climate', 'space', 'aerospace', 'motors', 'mobility', 'semiconductor', 'semiconductors',
  'finance', 'financial', 'fintech', 'payments', 'pay', 'capital', 'bank', 'insurance',
  'studio', 'studios', 'games', 'media', 'io', 'dev',
]);

const MIN_CORE_LENGTH = 4;

function words(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The company's core identity: its slug with trailing descriptor words removed ("Askel Healthcare" → "askel"). */
export function companyKey(name: string): string {
  const parts = words(name);
  while (parts.length > 1 && DESCRIPTORS.has(parts[parts.length - 1])) parts.pop();
  const core = slugify(parts.join(' '));
  return core.length >= MIN_CORE_LENGTH ? core : slugify(name);
}

export interface CompanyForMerge {
  id: string;
  name: string;
  slug: string;
  domain: string | null;
  signalCount: number;
  createdAt: string;
}

export interface MergePlan {
  keeperId: string;
  mergeIds: string[];
  /** The most specific name in the group ("Askel Healthcare" over "Askel"). */
  name: string;
  slug: string;
}

/** Groups duplicate companies and picks a keeper for each group. Pure; the caller applies it. */
export function planCompanyMerges(companies: CompanyForMerge[]): MergePlan[] {
  const groups = new Map<string, CompanyForMerge[]>();
  for (const c of companies) {
    const key = companyKey(c.name);
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }

  const plans: MergePlan[] = [];
  for (const [key, members] of groups) {
    if (members.length < 2) continue;
    const domains = new Set(members.map((m) => m.domain?.toLowerCase()).filter((d): d is string => !!d));
    if (domains.size > 1) continue;
    const bareExists = members.some((m) => slugify(m.name) === key);
    const sameDomain = domains.size === 1 && members.every((m) => m.domain);
    if (!bareExists && !sameDomain) continue;

    const keeper = [...members].sort(
      (a, b) => b.signalCount - a.signalCount || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    )[0];
    const name = [...members].sort((a, b) => b.name.length - a.name.length || a.name.localeCompare(b.name))[0].name;
    plans.push({ keeperId: keeper.id, mergeIds: members.filter((m) => m.id !== keeper.id).map((m) => m.id), name, slug: key });
  }
  return plans;
}
