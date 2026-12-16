export function AuthSurface({ children, hidden = false }) {
  return (
    <div hidden={hidden} className="hms-workspace-shell flex min-h-dvh items-center justify-center p-4 sm:p-8">
      <div className="hms-workspace-sheet w-full max-w-[460px] p-6 sm:p-10">
        {children}
      </div>
    </div>
  )
}
