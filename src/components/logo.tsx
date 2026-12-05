import Link from 'next/link';
import { cn } from '@/lib/cn';

/** Wordmark: a solid square with an open corner (a door left ajar), plus the name. */
export function Logo({ href = '/', className }: { href?: string; className?: string }) {
  return (
    <Link href={href} className={cn('inline-flex items-center gap-2 text-fg', className)} aria-label="Unposted home">
      <svg viewBox="0 0 20 20" className="size-5" aria-hidden="true">
        <path d="M3 3h14v8h-6v6H3z" fill="currentColor" />
        <path d="M13 13h4v4h-4z" fill="var(--accent)" />
      </svg>
      <span className="text-md font-semibold tracking-tight">Unposted</span>
    </Link>
  );
}
