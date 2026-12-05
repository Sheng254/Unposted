'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { Input, Select } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { KIND_FILTERS } from '@/lib/labels';
import { COUNTRY_OPTIONS } from '@/lib/preferences';
import { INDUSTRIES } from '@/lib/taxonomy';

export { KIND_FILTERS };


function withParam(params: URLSearchParams, key: string, value: string | null) {
  const next = new URLSearchParams(params);
  if (value) next.set(key, value);
  else next.delete(key);
  const qs = next.toString();
  return qs ? `?${qs}` : '';
}

const INDUSTRY_OPTIONS = INDUSTRIES.filter((i) => i !== 'Other');

/** URL-driven filters: debounced search, country and industry, plus signal-kind segments. */
export function CompanyFilters() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const currentQ = params.get('q') ?? '';
  const kind = params.get('kind');
  const country = params.get('country') ?? '';
  const industry = params.get('industry') ?? '';
  const setParam = (key: string, value: string) =>
    router.replace(`${pathname}${withParam(params, key, value || null)}`, { scroll: false });
  const [q, setQ] = React.useState(currentQ);
  const [lastUrlQ, setLastUrlQ] = React.useState(currentQ);

  // Keep the input in sync when the URL changes elsewhere (Clear filters, back button).
  if (currentQ !== lastUrlQ) {
    setLastUrlQ(currentQ);
    setQ(currentQ);
  }

  React.useEffect(() => {
    if (q.trim() === currentQ) return;
    const timer = setTimeout(() => {
      router.replace(`${pathname}${withParam(params, 'q', q.trim() || null)}`, { scroll: false });
    }, 250);
    return () => clearTimeout(timer);
  }, [q, currentQ, params, pathname, router]);

  return (
    <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative w-full sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && q) {
                e.preventDefault();
                setQ('');
              }
            }}
            placeholder="Search companies"
            aria-label="Search companies"
            className="pl-8 pr-8"
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-sm p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg"
              aria-label="Clear search"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <Select
          value={country}
          onChange={(e) => setParam('country', e.target.value)}
          aria-label="Filter by country"
          className="sm:w-40"
        >
          <option value="">All countries</option>
          {COUNTRY_OPTIONS.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select
          value={industry}
          onChange={(e) => setParam('industry', e.target.value)}
          aria-label="Filter by industry"
          className="sm:w-44"
        >
          <option value="">All industries</option>
          {INDUSTRY_OPTIONS.map((i) => (
            <option key={i} value={i}>
              {i}
            </option>
          ))}
        </Select>
      </div>
      <nav aria-label="Filter by signal" className="flex flex-wrap gap-0.5 rounded-md border border-border bg-surface-2 p-0.5">
        {KIND_FILTERS.map((f) => {
          const active = (kind ?? null) === f.value;
          return (
            <Link
              key={f.label}
              href={`${pathname}${withParam(params, 'kind', f.value)}`}
              scroll={false}
              replace
              aria-current={active ? 'true' : undefined}
              className={cn(
                'flex h-7 items-center rounded-sm px-2.5 text-sm transition-colors',
                active ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-muted hover:text-fg',
              )}
            >
              {f.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
