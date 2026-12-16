import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { LoginFields } from '@/components/auth/LoginFields'
import { ThemeProvider } from '@/components/theme-provider'
import { getAuthValue } from '@/lib/auth-storage'
import { AuthSurface } from './AuthSurface'

// Keep the actual controls mounted while the router and session provider load.
// A submit waits for that provider. No input values enter the handoff or storage.
export default function LoginEntry({ early, runtime: Runtime }) {
  const [form, setForm] = useState(early ? {} : null)
  const current = useRef(null)
  const waiting = useRef(null)

  const connect = useCallback(binding => {
    current.current = binding
    setForm(binding)
    waiting.current?.()
    waiting.current = null
  }, [])

  const failed = Runtime === null
  useLayoutEffect(() => {
    const clear = () => {
      current.current = null
      waiting.current?.()
      waiting.current = null
    }
    const close = () => connect(null)
    if (failed) clear()
    window.addEventListener('pagehide', close)
    return () => {
      window.removeEventListener('pagehide', close)
      clear()
    }
  }, [connect, failed])

  async function submit(...values) {
    if (!current.current) await new Promise(resolve => { waiting.current = resolve })
    if (!current.current) return
    // A different tab can establish an identity before the provider connects.
    // Discard a stale submit instead of using it to retire that new account.
    if (window.location.pathname !== '/login' || getAuthValue('user')) {
      connect(null)
      return
    }
    await current.current.submit(...values)
  }

  if (failed) {
    return (
      <AuthSurface>
        <p role="alert">HMS could not finish loading. Check your connection and reload.</p>
        <button type="button" onClick={() => window.location.reload()}>Reload</button>
      </AuthSurface>
    )
  }

  return (
    <ThemeProvider>
      {form && (
        <AuthSurface><LoginFields submit={submit} authError={form.error} onInputFocus={form.onInputFocus} /></AuthSurface>
      )}
      {Runtime && <Runtime connect={form ? connect : undefined} />}
    </ThemeProvider>
  )
}
