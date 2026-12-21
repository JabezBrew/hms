import { LoadingSpinner } from '@/components/ui/loading-spinner';
import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import XCircle from 'lucide-react/dist/esm/icons/circle-x.js';
import Eye from 'lucide-react/dist/esm/icons/eye.js';
import EyeOff from 'lucide-react/dist/esm/icons/eye-off.js';
import { forgetResetLink, resetLinkToken } from '@/lib/resetLink'
import { useEffect, useLayoutEffect, useReducer, useState } from 'react'
import { useSearchParams, useNavigate } from 'react-router-dom'
import { authApi } from '@/shared/api/auth'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Alert, AlertDescription } from '../ui/alert'
import { notifications } from '../../lib/notifications'
import { PASSWORD_POLICY_MIN_LENGTH, passwordMeetsPolicy, passwordPolicyErrorMessage } from '../../lib/password-policy'

const initialResetConfirmState = {
  isValidating: true,
  isTokenValid: false,
  userEmail: '',
  password: '',
  passwordConfirm: '',
  showPassword: false,
  isSubmitting: false,
  isSuccess: false,
  error: null,
}

function resetConfirmReducer(state, action) {
  switch (action.type) {
    case 'patch':
      return { ...state, ...action.patch }
    default:
      return state
  }
}

export function ResetPasswordConfirmForm() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const [token] = useState(() => searchParams.get('token') || resetLinkToken())
  useLayoutEffect(() => {
    forgetResetLink()
    if (searchParams.has('token')) navigate('/reset-password/confirm', { replace: true })
  }, [navigate, searchParams])

  const [state, dispatch] = useReducer(resetConfirmReducer, initialResetConfirmState)
  const {
    isValidating,
    isTokenValid,
    userEmail,
    password,
    passwordConfirm,
    showPassword,
    isSubmitting,
    isSuccess,
    error,
  } = state

  useEffect(() => {
    const validateToken = async () => {
      if (!token) {
        dispatch({
          type: 'patch',
          patch: { isValidating: false, error: 'This link is incomplete. Open the full link in your email or request a new one.' },
        })
        return
      }

      try {
        const response = await authApi.validateResetToken(token)
        if (response.valid) {
          dispatch({
            type: 'patch',
            patch: { isTokenValid: true, userEmail: response.email },
          })
        } else {
          dispatch({
            type: 'patch',
            patch: { error: 'This link is invalid or has expired. Request a new one to continue.' },
          })
        }
      } catch {
        dispatch({
          type: 'patch',
          patch: { error: 'We couldn’t verify this link. Check your connection and reopen it, or request a new link.' },
        })
      } finally {
        dispatch({ type: 'patch', patch: { isValidating: false } })
      }
    }

    validateToken()
  }, [token])

  const handleSubmit = async (e) => {
    e.preventDefault()
    dispatch({ type: 'patch', patch: { error: null } })

    if (password !== passwordConfirm) {
      dispatch({ type: 'patch', patch: { error: 'Passwords do not match.' } })
      return
    }

    if (!passwordMeetsPolicy(password)) {
      dispatch({ type: 'patch', patch: { error: passwordPolicyErrorMessage() } })
      return
    }

    dispatch({ type: 'patch', patch: { isSubmitting: true } })

    try {
      await authApi.resetPassword(token, password, passwordConfirm)
      dispatch({ type: 'patch', patch: { isSuccess: true } })
      notifications.success('Password reset successfully!')

      setTimeout(() => navigate('/login', { replace: true }), 3000)
    } catch (err) {
      dispatch({
        type: 'patch',
        patch: { error: err.message || 'Failed to reset password.' },
      })
    } finally {
      dispatch({ type: 'patch', patch: { isSubmitting: false } })
    }
  }

  if (isValidating) {
    return (
      <div className="mx-auto flex w-full flex-col items-center justify-center gap-y-6">
        <LoadingSpinner className="size-8 text-primary" aria-hidden="true" />
        <p role="status" className="text-sm text-muted-foreground">Validating reset link…</p>
      </div>
    )
  }

  if (isSuccess) {
    return (
      <div className="mx-auto flex w-full flex-col items-center justify-center gap-y-6">
        <CheckCircle className="size-10 text-primary" aria-hidden="true" />
        <div className="text-center">
          <h1 className="font-display text-3xl text-foreground">Password Reset Complete</h1>
          <p className="mt-2 text-sm text-muted-foreground">Redirecting to login…</p>
        </div>
        <Button className="h-11 w-full" asChild><a href="/login">Go to Login</a></Button>
      </div>
    )
  }

  if (!isTokenValid) {
    return (
      <div className="mx-auto flex w-full flex-col items-center justify-center gap-y-6">
        <XCircle className="size-10 text-destructive" aria-hidden="true" />
        <div className="text-center">
          <h1 className="font-display text-3xl text-foreground">Invalid Reset Link</h1>
          <p className="mt-2 text-sm text-muted-foreground">{error}</p>
        </div>
        <Button className="h-11 w-full" asChild><a href="/reset-password">Request New Reset Link</a></Button>
        <a href="/login" className="text-sm font-medium text-primary underline-offset-4 hover:underline">Back to login</a>
      </div>
    )
  }

  return (
    <div className="mx-auto flex w-full flex-col justify-center gap-y-6">
      <div className="flex flex-col gap-y-2 text-center">
        <h1 className="font-display text-3xl text-foreground">Create New Password</h1>
        <p className="break-words text-sm text-muted-foreground">
          {userEmail ? `Enter a new password for ${userEmail}` : 'Enter a new password to complete the reset.'}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="grid gap-4">
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}

        <div className="grid gap-2">
          <Label htmlFor="password">New Password</Label>
          <div className="relative">
            <Input
              id="password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => dispatch({ type: 'patch', patch: { password: e.target.value } })}
              required
              minLength={PASSWORD_POLICY_MIN_LENGTH}
              disabled={isSubmitting}
              className="h-11 pr-11"
              autoComplete="new-password"
              aria-describedby="password-policy"
            />
            <button
              type="button"
              onClick={() => dispatch({ type: 'patch', patch: { showPassword: !showPassword } })}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute right-1 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {showPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
            </button>
          </div>
          <p id="password-policy" className="text-sm text-muted-foreground">
            Use at least {PASSWORD_POLICY_MIN_LENGTH} characters with uppercase and lowercase letters, a number and a special character.
          </p>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="passwordConfirm">Confirm Password</Label>
          <Input
            id="passwordConfirm"
            className="h-11"
            autoComplete="new-password"
            type={showPassword ? 'text' : 'password'}
            value={passwordConfirm}
            onChange={(e) => dispatch({ type: 'patch', patch: { passwordConfirm: e.target.value } })}
            required
            minLength={PASSWORD_POLICY_MIN_LENGTH}
            disabled={isSubmitting}
          />
        </div>

        <Button className="h-11" type="submit" disabled={isSubmitting}>
          {isSubmitting ? <><LoadingSpinner className="mr-2 size-4" />Resetting…</> : 'Reset Password'}
        </Button>
      </form>

      <div className="text-center text-sm">
        <a href="/login" className="text-primary hover:underline">Back to Login</a>
      </div>
    </div>
  )
}
