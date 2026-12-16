import { lazy, useCallback, useLayoutEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { FactorLoginLoader } from '@/features/auth/FactorLoginLoader'
import { useAuth } from '@/lib/auth.jsx'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { notifications } from '@/lib/notifications'
import { LoginFields } from './LoginFields'

const MFAChallenge = lazy(() => import('./MFAChallenge').then(({ MFAChallenge }) => ({ default: MFAChallenge })))

export function LoginForm({ connect, onInputFocus }) {
  const { login, startPasskeySetup, mfaSession, pendingFactor, cancelPendingLogin, error } = useAuth()
  const navigate = useNavigate()
  const submit = useCallback(async (email, password, facility, setup) => {
    const authenticate = setup ? startPasskeySetup : login
    const response = facility === undefined
      ? await login(email, password)
      : await authenticate(email, password, facility)
    if (response?.mfaRequired) return
    notifications.success('Logged in successfully')
    navigate('/')
  }, [login, navigate, startPasskeySetup])

  useLayoutEffect(() => () => cancelPendingLogin?.(), [cancelPendingLogin])
  useLayoutEffect(() => {
    if (!connect) return
    connect(pendingFactor || mfaSession ? null : { submit, error, onInputFocus })
    return () => connect(null)
  }, [connect, error, mfaSession, onInputFocus, pendingFactor, submit])

  if (isRustV2ApiMode() && pendingFactor) return <FactorLoginLoader />
  if (mfaSession) return <MFAChallenge />
  return connect ? null : <LoginFields submit={submit} authError={error} onInputFocus={onInputFocus} />
}
