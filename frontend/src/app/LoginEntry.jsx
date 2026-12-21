import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { LoginFields } from '@/components/auth/LoginFields'
import { isLoginOffline } from '@/components/auth/loginConnection'
import { ThemeProvider } from '@/components/theme-provider'
import styles from '@/components/ui/public-control-styles'
import { getAuthValue } from '@/lib/auth-storage'
import { AuthSurface } from './AuthSurface'

// Keep the actual controls mounted while the router and session provider load.
// A submit waits for that provider. No input values enter the handoff or storage.
export default function LoginEntry({ early, runtime: Runtime }) {
  const [form, setForm] = useState(early ? {} : null)
  const current = useRef(null)
  const waiting = useRef(null)
  const generation = useRef(0)

  const connect = useCallback(binding => {
    current.current = binding
    setForm(binding)
    waiting.current?.()
    waiting.current = null
  }, [])

  const failed = Runtime === null
  useLayoutEffect(() => {
    const retire = () => {
      generation.current++
      waiting.current?.()
      waiting.current = null
    }
    const clear = () => {
      current.current = null
      retire()
    }
    const close = () => {
      retire()
      connect(null)
    }
    // A reconnect must never release credentials queued for the provider.
    const disconnect = () => {
      if (isLoginOffline()) retire()
    }
    if (failed) clear()
    window.addEventListener('pagehide', close)
    window.addEventListener('offline', disconnect)
    return () => {
      window.removeEventListener('pagehide', close)
      window.removeEventListener('offline', disconnect)
      clear()
    }
  }, [connect, failed])

  async function submit(...values) {
    if (isLoginOffline()) return
    const start = generation.current
    if (!current.current) await new Promise(resolve => { waiting.current = resolve })
    if (!current.current || generation.current !== start || isLoginOffline()) return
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
        <p role="alert" className="mb-4">Ossal could not finish loading. Check your connection and reload.</p>
        <button type="button" data-slot="button" className={styles.setup} onClick={() => window.location.reload()}>Reload</button>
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
