'use client';

import * as React from 'react';
import * as D from '@radix-ui/react-dialog';
import { useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { CornerDownLeft, Moon, Search } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Kbd } from '@/components/ui/kbd';
import { NAV_ITEMS } from './nav-items';

interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: React.ComponentType<{ className?: string }>;
  run: () => void;
}

/** Cmd/Ctrl+K palette for navigation, company search, and quick actions. "g t" style chords also navigate. */
export function CommandPalette() {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [index, setIndex] = React.useState(0);

  React.useEffect(() => {
    let pendingG = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
        return;
      }
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable=true]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (pendingG) {
        const item = NAV_ITEMS.find((n) => n.shortcut.endsWith(e.key.toUpperCase()));
        pendingG = false;
        if (item) {
          e.preventDefault();
          router.push(item.href);
        }
        return;
      }
      if (e.key === 'g') {
        pendingG = true;
        clearTimeout(timer);
        timer = setTimeout(() => (pendingG = false), 900);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router]);

  const close = () => {
    setOpen(false);
    setQuery('');
    setIndex(0);
  };

  const commands: Command[] = React.useMemo(() => {
    const nav: Command[] = NAV_ITEMS.map((n) => ({
      id: n.href,
      label: `Go to ${n.label}`,
      hint: n.shortcut,
      icon: n.icon,
      run: () => router.push(n.href),
    }));
    const actions: Command[] = [
      {
        id: 'theme',
        label: resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode',
        icon: Moon,
        run: () => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'),
      },
    ];
    const q = query.trim();
    const search: Command[] = q
      ? [{ id: 'search', label: `Search companies for “${q}”`, icon: Search, run: () => router.push(`/companies?q=${encodeURIComponent(q)}`) }]
      : [];
    const all = [...nav, ...actions];
    const filtered = q ? all.filter((c) => c.label.toLowerCase().includes(q.toLowerCase())) : all;
    return [...filtered, ...search];
  }, [query, resolvedTheme, router, setTheme]);

  const select = (cmd: Command | undefined) => {
    if (!cmd) return;
    close();
    cmd.run();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-8 w-full items-center gap-2 rounded-md border border-border bg-surface px-2 text-base text-fg-subtle shadow-sm hover:border-border-strong"
      >
        <Search className="size-4" aria-hidden="true" />
        <span className="flex-1 text-left">Search</span>
        <Kbd>⌘K</Kbd>
      </button>
      <D.Root open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <D.Portal>
          <D.Overlay className="fixed inset-0 z-50 bg-overlay animate-fade-in" />
          <D.Content
            className="fixed left-1/2 top-[14vh] z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-lg border border-border bg-surface shadow-lg animate-slide-up"
            aria-describedby={undefined}
          >
            <D.Title className="sr-only">Command menu</D.Title>
            <div className="flex items-center gap-2 border-b border-border px-3">
              <Search className="size-4 text-fg-subtle" aria-hidden="true" />
              <input
                autoFocus
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setIndex((i) => Math.min(i + 1, commands.length - 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setIndex((i) => Math.max(i - 1, 0));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    select(commands[index]);
                  }
                }}
                placeholder="Type a command or search companies…"
                className="h-11 flex-1 bg-transparent text-md text-fg outline-none placeholder:text-fg-subtle"
                aria-label="Command"
              />
            </div>
            <ul role="listbox" className="max-h-80 overflow-y-auto p-1">
              {commands.map((cmd, i) => (
                <li key={cmd.id} role="option" aria-selected={i === index}>
                  <button
                    type="button"
                    onMouseMove={() => setIndex(i)}
                    onClick={() => select(cmd)}
                    className={cn(
                      'flex h-9 w-full items-center gap-2.5 rounded-sm px-2 text-left text-base',
                      i === index ? 'bg-surface-3 text-fg' : 'text-fg-muted',
                    )}
                  >
                    <cmd.icon className="size-4 text-fg-subtle" />
                    <span className="flex-1 truncate">{cmd.label}</span>
                    {cmd.hint && <span className="text-xs text-fg-subtle">{cmd.hint}</span>}
                    {i === index && <CornerDownLeft className="size-3.5 text-fg-subtle" aria-hidden="true" />}
                  </button>
                </li>
              ))}
              {commands.length === 0 && <li className="px-3 py-6 text-center text-sm text-fg-subtle">No matching commands</li>}
            </ul>
          </D.Content>
        </D.Portal>
      </D.Root>
    </>
  );
}
