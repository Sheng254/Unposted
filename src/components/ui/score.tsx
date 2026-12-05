import { cn } from '@/lib/cn';

/** Fit score as a number plus a 5-segment meter. Colour encodes strength, the number carries the value. */
export function Score({ value, className }: { value: number; className?: string }) {
  const filled = Math.max(1, Math.round(value / 20));
  const tone = value >= 70 ? 'bg-success' : value >= 45 ? 'bg-accent' : 'bg-fg-subtle';
  return (
    <div className={cn('flex items-center gap-2', className)} aria-label={`Fit score ${value} out of 100`}>
      <span className="tabular w-6 text-right text-base font-semibold text-fg">{value}</span>
      <div className="flex gap-0.5" aria-hidden="true">
        {Array.from({ length: 5 }, (_, i) => (
          <span key={i} className={cn('h-3 w-1 rounded-full', i < filled ? tone : 'bg-surface-3')} />
        ))}
      </div>
    </div>
  );
}
