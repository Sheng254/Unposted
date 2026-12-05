import { Skeleton } from '@/components/ui/skeleton';

export default function QualityLoading() {
  return (
    <div className="max-w-4xl" aria-busy="true" aria-label="Loading signal quality">
      <div className="pb-6">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="mt-2 h-7 w-48" />
        <Skeleton className="mt-2 h-4 w-96 max-w-full" />
      </div>
      <div className="flex flex-col gap-6">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="rounded-lg border border-border bg-surface p-4">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="mt-2 h-4 w-80 max-w-full" />
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {Array.from({ length: 3 }, (_, j) => (
                <Skeleton key={j} className="h-14" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
