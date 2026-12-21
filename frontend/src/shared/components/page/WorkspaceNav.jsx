import { Link } from 'react-router-dom'
import { cn } from '@/lib/utils'

// These views are separate URLs. Links preserve browser history, open-in-tab
// and keyboard behavior without announcing a nonexistent tabpanel.
export function WorkspaceNav({ label, items, activeHref, className }) {
  if (items.length < 2) return null

  return (
    <nav aria-label={label} className={cn('flex min-w-0 flex-wrap gap-x-1 border-b border-border px-3 pt-2 sm:px-5', className)}>
      {items.map(({ href, label: name }) => (
        <Link
          key={href}
          to={href}
          aria-current={href === activeHref ? 'page' : undefined}
          className="inline-flex min-h-10 items-center border-b-2 border-transparent px-2 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current=page]:border-primary aria-[current=page]:text-primary"
        >
          {name}
        </Link>
      ))}
    </nav>
  )
}
