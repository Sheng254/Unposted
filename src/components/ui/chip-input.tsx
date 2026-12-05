'use client';

import * as React from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';

interface ChipInputProps {
  id: string;
  name: string;
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  suggestions?: string[];
  max?: number;
}

/** Tag entry: type and press Enter or comma; Backspace removes the last chip. Submits as a hidden JSON field. */
export function ChipInput({ id, name, value, onChange, placeholder, suggestions = [], max = 30 }: ChipInputProps) {
  const [draft, setDraft] = React.useState('');

  const add = (raw: string) => {
    const v = raw.trim().replace(/,$/, '');
    if (!v || value.some((x) => x.toLowerCase() === v.toLowerCase()) || value.length >= max) return;
    onChange([...value, v]);
  };

  const remaining = suggestions.filter((s) => !value.some((v) => v.toLowerCase() === s.toLowerCase())).slice(0, 8);

  return (
    <div>
      <div className="flex min-h-8 flex-wrap items-center gap-1 rounded-md border border-border-strong bg-surface px-1.5 py-1 shadow-sm focus-within:outline-2 focus-within:outline-accent">
        {value.map((chip) => (
          <span key={chip} className="inline-flex h-6 items-center gap-1 rounded-sm bg-surface-3 pl-2 pr-1 text-sm text-fg">
            {chip}
            <button
              type="button"
              onClick={() => onChange(value.filter((v) => v !== chip))}
              className="rounded-sm p-0.5 text-fg-subtle hover:bg-border hover:text-fg"
              aria-label={`Remove ${chip}`}
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
        <input
          id={id}
          value={draft}
          placeholder={value.length === 0 ? placeholder : undefined}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add(draft);
              setDraft('');
            } else if (e.key === 'Backspace' && !draft && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={() => {
            if (draft) {
              add(draft);
              setDraft('');
            }
          }}
          className="h-6 min-w-24 flex-1 bg-transparent px-1 text-base text-fg outline-none placeholder:text-fg-subtle"
        />
      </div>
      <input type="hidden" name={name} value={JSON.stringify(value)} />
      {remaining.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {remaining.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => add(s)}
              className={cn('h-6 rounded-sm border border-dashed border-border-strong px-2 text-sm text-fg-muted hover:border-accent hover:text-accent')}
            >
              + {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
