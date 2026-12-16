import { useState } from 'react'
import { Button } from '@/components/ui/button'

// The authenticated toaster unmounts at sign-out. Keep this public notice
// separate so an update never carries clinical notifications between sessions.
export default function UpdateNotice() {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null
  return (
    <aside className="fixed inset-x-3 bottom-3 z-[400] mx-auto flex max-w-md flex-wrap items-center gap-2 rounded-xl border bg-popover p-3 text-sm text-popover-foreground shadow-lg">
      <p role="status" className="min-w-40 flex-1">HMS has an update. Save your work before reloading.</p>
      <Button size="sm" variant="ghost" onClick={() => setDismissed(true)}>Later</Button>
      <Button size="sm" onClick={() => window.location.reload()}>Reload</Button>
    </aside>
  )
}
