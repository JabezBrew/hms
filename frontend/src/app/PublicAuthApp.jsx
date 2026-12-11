import { lazy, Suspense } from 'react'
import { Navigate, Outlet, Route, Routes } from 'react-router-dom'

import { LoginForm } from '@/components/auth/login-form'
import PublicAuthLoader from './PublicAuthLoader'

const ResetPasswordForm = lazy(() => import('@/components/auth/reset-password-form')
  .then(({ ResetPasswordForm }) => ({ default: ResetPasswordForm })))
const ResetPasswordConfirmForm = lazy(() => import('@/components/auth/reset-password-confirm-form')
  .then(({ ResetPasswordConfirmForm }) => ({ default: ResetPasswordConfirmForm })))

function AuthSurface() {
  return (
    <div className="hms-workspace-shell flex min-h-dvh items-center justify-center p-4 sm:p-8">
      <div className="hms-workspace-sheet w-full max-w-[460px] p-6 sm:p-10">
        <Outlet />
      </div>
    </div>
  )
}

export default function PublicAuthApp() {
  return (
    <Suspense fallback={<PublicAuthLoader />}>
      <Routes>
        <Route element={<AuthSurface />}>
          <Route path="/login" element={<LoginForm />} />
          <Route path="/reset-password" element={<ResetPasswordForm />} />
          <Route path="/reset-password/confirm" element={<ResetPasswordConfirmForm />} />
        </Route>
        <Route path="*" element={<Navigate to="/login" />} />
      </Routes>
    </Suspense>
  )
}
