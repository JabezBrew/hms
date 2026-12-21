// The document carries the original artwork once, even on an offline start.
export function OssalLogo({ className }) {
  return (
    <svg role="img" aria-label="Ossal" viewBox="0 0 2048 601.02" className={`ossal-logo ${className}`}>
      <use href="#ossal-logo" />
    </svg>
  )
}
