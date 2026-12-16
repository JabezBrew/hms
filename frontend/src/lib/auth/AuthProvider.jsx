import { Suspense } from 'react'
import PublicAuthLoader from '@/app/PublicAuthLoader'
import SessionProvider from './AuthSessionProvider'

export function AuthProvider({ children, Runtime = SessionProvider }) {
  return <Suspense fallback={<PublicAuthLoader />}><Runtime>{children}</Runtime></Suspense>
}
