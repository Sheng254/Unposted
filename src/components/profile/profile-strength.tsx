import { Check, Circle } from 'lucide-react';
import { Card } from '@/components/ui/card';
import type { ProfileRow } from '@/lib/database.types';
import { cn } from '@/lib/cn';

interface Item {
  label: string;
  done: boolean;
}

export function profileChecklist(p: ProfileRow): Item[] {
  const hasLink = Object.values(p.links ?? {}).some((v) => !!v?.trim());
  return [
    { label: 'Add your name and a headline', done: !!p.full_name.trim() && !!p.headline.trim() },
    { label: 'Add at least 5 skills', done: p.skills.length >= 5 },
    { label: 'Add your work history from your resume', done: p.experience.length > 0 },
    { label: 'Add a role you want', done: p.target_roles.length > 0 },
    { label: 'Add a target industry', done: p.target_industries.length > 0 },
    { label: 'Add where you can work', done: !!p.home_country && (p.target_locations.length > 0 || p.remote_ok || p.willing_to_relocate) },
    { label: 'Pick the kinds of work you do', done: p.role_families.length > 0 },
    { label: 'Add a link to your work', done: hasLink },
  ];
}

/** Concrete list of what's missing from the profile. Hidden once everything is done. */
export function ProfileStrength({ profile }: { profile: ProfileRow }) {
  const items = profileChecklist(profile);
  const missing = items.filter((i) => !i.done);
  if (missing.length === 0) return null;
  const done = items.length - missing.length;

  return (
    <Card className="mb-6 px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-fg">Improve your matches</h2>
        <p className="tabular text-sm text-fg-subtle">
          {done} of {items.length} done
        </p>
      </div>
      <p className="mt-0.5 text-sm text-fg-muted">The more we know, the better we can explain why a company fits you.</p>
      <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.label} className={cn('flex items-center gap-2 text-sm', item.done ? 'text-fg-subtle line-through' : 'text-fg')}>
            {item.done ? (
              <Check className="size-3.5 shrink-0 text-success" aria-hidden="true" />
            ) : (
              <Circle className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
            )}
            <span>
              {item.label}
              <span className="sr-only">{item.done ? ' (done)' : ' (to do)'}</span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
