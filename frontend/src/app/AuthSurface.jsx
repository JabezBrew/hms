export function AuthSurface({ children, hidden = false }) {
  return (
    <div hidden={hidden} className="hms-workspace-shell flex min-h-dvh items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-[460px] rounded-[var(--radius-panel-token)] border border-border bg-card p-6 shadow-[var(--shadow-card)] sm:p-10">
        {children}
      </div>
    </div>
  )
}
