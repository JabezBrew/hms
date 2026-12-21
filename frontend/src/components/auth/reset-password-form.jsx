import { useState } from 'react'
import { useAuth } from "../../lib/auth.jsx"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { Label } from "../ui/label"

export function ResetPasswordForm() {
  const [email, setEmail] = useState("")
  const [isLoading, setIsLoading] = useState(false)
  const [isSubmitted, setIsSubmitted] = useState(false)
  const { resetPassword } = useAuth()

  const handleSubmit = async (e) => {
    e.preventDefault()
    setIsLoading(true)

    try {
      await resetPassword(email.trim())
      setIsSubmitted(true)
    } catch {
      // Error is already handled in the auth provider
    } finally {
      setIsLoading(false)
    }
  }

  if (isSubmitted) {
    return (
      <div className="mx-auto flex w-full flex-col justify-center gap-y-6">
        <div className="flex flex-col gap-y-2 text-center">
          <h1 className="font-display text-3xl text-foreground">
            Check your email
          </h1>
          <p className="text-sm text-muted-foreground">
            If there’s an account for this email at this facility, you’ll receive a password reset link.
          </p>
        </div>
        <Button className="h-11 w-full" asChild>
          <a href="/login">Back to login</a>
        </Button>
      </div>
    )
  }

  return (
    <div className="mx-auto flex w-full flex-col justify-center gap-y-6">
      <div className="flex flex-col gap-y-2 text-center">
        <h1 className="font-display text-3xl text-foreground">
          Reset your password
        </h1>
        <p className="text-sm text-muted-foreground">
          Enter your email to request a password reset link.
        </p>
      </div>
      <div className="grid gap-6">
        <form onSubmit={handleSubmit}>
          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                className="h-11"
                placeholder="name@example.com"
                type="email"
                autoCapitalize="none"
                autoComplete="email"
                autoCorrect="off"
                disabled={isLoading}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <Button className="h-11" type="submit" disabled={isLoading}>
              {isLoading ? "Sending..." : "Send reset link"}
            </Button>
          </div>
        </form>
        <div className="text-center text-sm">
          Remember your password?{" "}
          <a
            href="/login"
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            Back to login
          </a>
        </div>
      </div>
    </div>
  )
}
