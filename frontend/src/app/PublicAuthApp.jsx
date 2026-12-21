import { lazy, Suspense } from 'react'
import { Navigate, Outlet, Route, Routes } from 'react-router-dom'

import { LoginForm } from '@/components/auth/login-form'
import { AuthSurface } from './AuthSurface'
import { preloadOnLoginFocus } from './sessionBoot'
import PublicAuthLoader from './PublicAuthLoader'

const ResetPasswordForm = lazy(() => import('@/components/auth/reset-password-form')
  .then(({ ResetPasswordForm }) => ({ default: ResetPasswordForm })))
const ResetPasswordConfirmForm = lazy(() => import('@/components/auth/reset-password-confirm-form')
  .then(({ ResetPasswordConfirmForm }) => ({ default: ResetPasswordConfirmForm })))

export default function PublicAuthApp({ connect }) {
  return (
    <Suspense fallback={<PublicAuthLoader />}>
      <Routes>
        <Route element={<AuthSurface hidden={Boolean(connect)}><Outlet /></AuthSurface>}>
          <Route path="/login" element={<LoginForm connect={connect} onInputFocus={preloadOnLoginFocus} />} />
          <Route path="/reset-password" element={<ResetPasswordForm />} />
          <Route path="/reset-password/confirm" element={<ResetPasswordConfirmForm />} />
        </Route>
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </Suspense>
  )
}
