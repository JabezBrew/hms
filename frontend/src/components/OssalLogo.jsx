// This also runs before the session loads. Pulling in the workspace class
// merger here would block the login form on the entire vendor UI chunk.
const cn = (...classes) => classes.filter(Boolean).join(' ')

// The document carries the original artwork once, even on an offline start.
export function OssalLogo({ className }) {
  return (
    <svg role="img" aria-label="Ossal" viewBox="0 0 2048 601.02" className={cn('ossal-logo', className)}>
      <use href="#ossal-logo" />
    </svg>
  )
}
