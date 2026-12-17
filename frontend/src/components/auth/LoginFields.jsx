import Eye from 'lucide-react/dist/esm/icons/eye.js';
import EyeOff from 'lucide-react/dist/esm/icons/eye-off.js';
import LogIn from 'lucide-react/dist/esm/icons/log-in.js';
import { isRustV2ApiMode } from "../../lib/api/v2/runtime"
import { Root as Label } from "@radix-ui/react-label"
import styles from "../ui/public-control-styles.js"
import { getDefaultFacilityCode, isMultiFacilityModeEnabled } from "../../lib/runtime-config"
import { useReducer, useRef, useSyncExternalStore } from "react"
import { isLoginOffline, subscribeLoginConnection } from './loginConnection'

function createInitialLoginFormState() {
  return {
    email: "",
    password: "",
    facilityCode: getDefaultFacilityCode() || "",
    showPassword: false,
    isLoading: false,
  }
}

function loginFormReducer(state, action) {
  switch (action.type) {
    case "patch":
      return { ...state, ...action.patch }
    default:
      return state
  }
}

export function LoginFields(props) {
  // Unmount the fields on link loss so credentials cannot survive reconnect.
  const offline = useSyncExternalStore(subscribeLoginConnection, isLoginOffline)
  if (offline) return <p role="status" className="text-center">You’re offline. Reconnect to sign in.</p>
  return <Credentials {...props} />
}

function Credentials({ submit, authError, onInputFocus }) {
  const [state, dispatch] = useReducer(loginFormReducer, null, createInitialLoginFormState)
  const { email, password, facilityCode, showPassword, isLoading } = state
  const isSubmittingRef = useRef(false)
  const showFacilityCode = isRustV2ApiMode() || isMultiFacilityModeEnabled()

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmittingRef.current || isLoginOffline()) {
      return;
    }
    isSubmittingRef.current = true;
    dispatch({ type: "patch", patch: { isLoading: true } })

    try {
      const setup = e.nativeEvent?.submitter?.value === 'setup'
      const facility = showFacilityCode ? facilityCode.trim().toUpperCase() : undefined
      await submit(email.trim(), password, facility, setup)
    } catch {
      // Error is already handled in the auth provider
    } finally {
      isSubmittingRef.current = false;
      dispatch({ type: "patch", patch: { isLoading: false, password: '' } })
    }
  }

  return (
    <div className="mx-auto flex w-full flex-col justify-center gap-7">
      {/* Header */}
      <div className="flex flex-col items-center gap-4 text-center">
        <div className="flex size-14 items-center justify-center rounded-2xl border border-border bg-secondary text-primary">
          <LogIn className="size-6" aria-hidden="true" />
        </div>
        <div className="space-y-1.5">
          <h1 className="font-display text-3xl text-foreground">
            Welcome Back
          </h1>
          <p className="text-sm text-muted-foreground">
            Sign in to access your account
          </p>
        </div>
      </div>

      {/* Login Form */}
      <form onSubmit={handleSubmit} className="space-y-5">
        {isRustV2ApiMode() && authError && <p role="alert" className="text-sm text-destructive">{authError}</p>}
        <div className="space-y-4">
          <div className="space-y-2">
            <Label data-slot="label" htmlFor="email" className={styles.label}>
              Email Address
            </Label>
            <input
              data-slot="input"
              id="email"
              placeholder="name@example.com"
              type="email"
              autoCapitalize="none"
              autoComplete="email"
              onFocus={onInputFocus}
              autoCorrect="off"
              disabled={isLoading}
              value={email}
              onChange={(e) => dispatch({ type: "patch", patch: { email: e.target.value } })}
              required
              className={styles.email}
            />
          </div>

          {showFacilityCode && (
            <div className="space-y-2">
              <Label data-slot="label" htmlFor="facility-code" className={styles.label}>
                Facility Code
              </Label>
              <input
                data-slot="input"
                id="facility-code"
                placeholder="HMS"
                type="text"
                autoCapitalize="characters"
                autoComplete="organization"
                onFocus={onInputFocus}
                autoCorrect="off"
                disabled={isLoading}
                value={facilityCode}
                onChange={(e) => dispatch({ type: "patch", patch: { facilityCode: e.target.value.toUpperCase() } })}
                required
                className={styles.facility}
              />
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label data-slot="label" htmlFor="password" className={styles.label}>
                Password
              </Label>
              <a
                href="/reset-password"
                className="text-xs font-medium text-primary hover:underline underline-offset-4 transition-colors"
              >
                Forgot password?
              </a>
            </div>
            <div className="relative">
              <input
                data-slot="input"
                id="password"
                type={showPassword ? "text" : "password"}
                autoCapitalize="none"
                autoComplete="current-password"
                onFocus={onInputFocus}
                disabled={isLoading}
                value={password}
                onChange={(e) => dispatch({ type: "patch", patch: { password: e.target.value } })}
                className={styles.password}
                required
              />
              <button
                type="button"
                onClick={() => dispatch({ type: "patch", patch: { showPassword: !showPassword } })}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors p-1 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                {showPassword ? (
                  <EyeOff className="size-4" aria-hidden="true" />
                ) : (
                  <Eye className="size-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </div>

        <button
          data-slot="button"
          type="submit"
          disabled={isLoading}
          className={styles.signIn}
        >
          {isLoading ? "Signing in..." : "Sign In"}
        </button>
        {isRustV2ApiMode() && <button data-slot="button" type="submit" name="intent" value="setup" className={styles.setup} disabled={isLoading}>Set up first passkey</button>}
      </form>

    </div>
  )
}
