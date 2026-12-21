import { OssalLogo } from '@/components/OssalLogo'
import { LoadingSpinner } from '@/components/ui/loading-spinner'

export default function PublicAuthLoader() {
  return (
    <div
      className="flex min-h-dvh items-center justify-center bg-background px-5 py-10"
      role="status"
      aria-live="polite"
      aria-label="Loading Ossal"
    >
      <div className="flex flex-col items-center gap-4 text-center">
        <OssalLogo className="h-12 w-auto" />
        <LoadingSpinner className="h-8 w-16 text-primary" aria-hidden="true" />
      </div>
    </div>
  )
}
