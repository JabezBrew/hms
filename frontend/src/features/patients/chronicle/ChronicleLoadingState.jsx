import { Skeleton } from '@/components/ui/skeleton';

export function ChronicleLoadingState({ pageMeta }) {
  return (
    <>
      {pageMeta}
      <div className="min-h-[calc(100svh-10rem)] min-w-0 flex-1" role="status">
        <span className="sr-only">Loading patient record…</span>
        <div className="space-y-2 border-b bg-card px-3 py-3 sm:px-4">
          <Skeleton className="h-8 w-full max-w-64" />
          <Skeleton className="h-5 w-full max-w-96" />
          <Skeleton className="h-8 w-full max-w-xl" />
        </div>
        <div className="border-b bg-sidebar px-3 py-3 sm:px-4">
          <Skeleton className="h-14 w-full max-w-4xl" />
        </div>
        <div className="flex">
          <div className="hidden w-[clamp(13.5rem,20vw,18rem)] space-y-4 border-r p-4 lg:block">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
          <div className="min-w-0 flex-1 space-y-4 p-3 sm:p-4">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        </div>
      </div>
    </>
  );
}
