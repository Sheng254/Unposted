import { Skeleton } from '@/components/ui/skeleton';

export default function OutreachEditorLoading() {
  return (
    <div aria-busy="true" aria-label="Loading draft">
      <Skeleton className="h-4 w-48" />
      <Skeleton className="mt-2 h-7 w-64" />
      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Skeleton className="h-[28rem] w-full rounded-lg" />
        <div className="flex flex-col gap-6">
          <Skeleton className="h-56 w-full rounded-lg" />
          <Skeleton className="h-40 w-full rounded-lg" />
          <Skeleton className="h-40 w-full rounded-lg" />
        </div>
      </div>
    </div>
  );
}
