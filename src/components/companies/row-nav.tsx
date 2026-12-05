'use client';

import * as React from 'react';

/**
 * Adds j/k navigation between the row links inside it (links marked with data-row-link).
 * Enter opens the focused row because each row is a real link.
 */
export function RowNav({ children, className }: { children: React.ReactNode; className?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'j' && e.key !== 'k') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]')) return;
      const links = Array.from(ref.current?.querySelectorAll<HTMLAnchorElement>('a[data-row-link]') ?? []);
      if (links.length === 0) return;
      e.preventDefault();
      const current = links.findIndex((l) => l === document.activeElement);
      const next =
        current === -1 ? (e.key === 'j' ? 0 : links.length - 1) : Math.min(Math.max(current + (e.key === 'j' ? 1 : -1), 0), links.length - 1);
      links[next]?.focus();
      links[next]?.scrollIntoView({ block: 'nearest' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
