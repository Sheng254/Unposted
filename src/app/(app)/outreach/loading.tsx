import { Skeleton } from '@/components/ui/skeleton';

export default function OutreachLoading() {
  return (
    <div aria-busy="true" aria-label="Loading outreach">
      <Skeleton className="h-7 w-40" />
      <Skeleton className="mt-2 h-4 w-96 max-w-full" />
      <Skeleton className="mb-4 mt-8 h-8 w-full max-w-lg" />
      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex items-center gap-4 border-b border-border px-4 py-3 last:border-b-0">
            <div className="flex-1">
              <Skeleton className="h-4 w-56" />
              <Skeleton className="mt-1.5 h-3.5 w-80 max-w-full" />
            </div>
            <Skeleton className="h-5 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}
