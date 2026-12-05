'use client';

import * as React from 'react';
import { Check, X } from 'lucide-react';
import { Select } from '@/components/ui/input';
import { cn } from '@/lib/cn';

export interface Option {
  value: string;
  label: string;
}

/** A set of on/off chips. Each chip is a toggle button, so screen readers announce its state. */
export function ToggleChips({
  options,
  value,
  onChange,
  disabled,
  label,
}: {
  options: readonly Option[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  /** Accessible name for the group. */
  label: string;
}) {
  const selected = new Set(value);
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = selected.has(o.value);
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(on ? value.filter((v) => v !== o.value) : options.filter((x) => selected.has(x.value) || x.value === o.value).map((x) => x.value))}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-sm transition-colors disabled:pointer-events-none disabled:opacity-60',
              on
                ? 'border-accent bg-accent-soft font-medium text-accent-soft-fg'
                : 'border-border-strong bg-surface text-fg-muted hover:bg-surface-2 hover:text-fg',
            )}
          >
            {on && <Check className="size-3.5" aria-hidden="true" />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Pick several values from a long list: a select to add, removable chips for what's chosen. */
export function MultiSelect({
  id,
  options,
  value,
  onChange,
  disabled,
  placeholder,
}: {
  id: string;
  options: readonly Option[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  placeholder: string;
}) {
  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  const remaining = options.filter((o) => !value.includes(o.value));
  return (
    <div className="flex flex-col gap-2">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1">
          {value.map((v) => (
            <li key={v} className="inline-flex h-6 items-center gap-1 rounded-sm bg-surface-3 pl-2 pr-1 text-sm text-fg">
              {labelOf(v)}
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange(value.filter((x) => x !== v))}
                className="rounded-sm p-0.5 text-fg-subtle hover:bg-border hover:text-fg disabled:opacity-60"
                aria-label={`Remove ${labelOf(v)}`}
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Select
        id={id}
        value=""
        disabled={disabled || remaining.length === 0}
        onChange={(e) => {
          if (e.target.value) onChange([...value, e.target.value]);
        }}
        className="sm:max-w-xs"
      >
        <option value="">{placeholder}</option>
        {remaining.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** One country, or none. */
export function CountrySelect({
  id,
  options,
  value,
  onChange,
  disabled,
}: {
  id: string;
  options: readonly { code: string; name: string }[];
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean;
}) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">Choose a country</option>
      {options.map((c) => (
        <option key={c.code} value={c.code}>
          {c.name}
        </option>
      ))}
    </Select>
  );
}
