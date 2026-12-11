import { Navigate, Route, Routes } from 'react-router-dom'

import { LoginForm } from '@/components/auth/login-form'
import { ResetPasswordForm } from '@/components/auth/reset-password-form'
import { ResetPasswordConfirmForm } from '@/components/auth/reset-password-confirm-form'

function AuthSurface({ children }) {
  return (
    <div className="hms-workspace-shell flex min-h-dvh items-center justify-center p-4 sm:p-8">
      <div className="hms-workspace-sheet w-full max-w-[460px] p-6 sm:p-10">
        {children}
      </div>
    </div>
  )
}

export default function PublicAuthApp() {
  return (
    <Routes>
      <Route
        path="/login"
        element={
          <AuthSurface>
            <LoginForm />
          </AuthSurface>
        }
      />
      <Route
        path="/reset-password"
        element={
          <AuthSurface>
            <ResetPasswordForm />
          </AuthSurface>
        }
      />
      <Route
        path="/reset-password/confirm"
        element={
          <AuthSurface>
            <ResetPasswordConfirmForm />
          </AuthSurface>
        }
      />
      <Route path="*" element={<Navigate to="/login" />} />
    </Routes>
  )
}
