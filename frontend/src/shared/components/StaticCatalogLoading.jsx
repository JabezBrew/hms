import { Skeleton } from '@/components/ui/skeleton';

const placeholders = Array.from({ length: 25 }, (_, position) => `placeholder-${position}`);

// Geometry only. Neither row content nor selection controls exist until the live read succeeds.
export function StaticCatalogLoading({ rows, children, className, rowClassName }) {
  return (
    <>
      {children && <p role="status">{children}</p>}
      {rows > 0 && (
        <div aria-hidden="true" className={className}>
          {placeholders.slice(0, rows).map((key) => (
            <Skeleton key={key} className={`${rowClassName} motion-reduce:animate-none`} />
          ))}
        </div>
      )}
    </>
  );
}
