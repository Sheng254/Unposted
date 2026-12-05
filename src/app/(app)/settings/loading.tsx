import { Skeleton } from '@/components/ui/skeleton';

export default function SettingsLoading() {
  return (
    <div className="max-w-2xl" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-7 w-32" />
      <div className="mt-8 flex flex-col gap-6">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-32 w-full rounded-lg" />
        ))}
      </div>
    </div>
  );
}
