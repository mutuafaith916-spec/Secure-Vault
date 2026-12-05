import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ClipboardEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

type AuthUser = {
  id: string
  fullName: string
  email: string
  role: 'USER' | 'ADMIN'
  profession?: string | null
  identityVerificationStatus?: 'PENDING' | 'APPROVED' | 'REJECTED'
}

type AuthResponse = {
  success: boolean
  message?: string
  user?: AuthUser
  mfaRequired?: boolean
  challengeToken?: string
}

type Feedback = { type: 'success' | 'error'; message: string }

type LoginNavigationState = {
  email?: string
  challengeToken?: string
  challengeSentAt?: number
  redirectToDashboard?: boolean
  notice?: string
}

function LoginPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const navigationState = location.state as LoginNavigationState | null
  const [email, setEmail] = useState(navigationState?.email || '')
  const [password, setPassword] = useState('')
  const [mfaDigits, setMfaDigits] = useState(['', '', '', '', '', ''])
  const [mfaChallenge, setMfaChallenge] = useState(navigationState?.challengeToken || '')
  const [resendAvailableAt, setResendAvailableAt] = useState(
    navigationState?.challengeSentAt ? navigationState.challengeSentAt + 60_000 : 0,
  )
  const [clock, setClock] = useState(navigationState?.challengeSentAt || 0)
  const mfaInputs = useRef<Array<HTMLInputElement | null>>([])
  const mfaCode = mfaDigits.join('')
  const resendSeconds = Math.max(0, Math.ceil((resendAvailableAt - clock) / 1000))
  const [forgotEmail, setForgotEmail] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [remember, setRemember] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isSendingReset, setIsSendingReset] = useState(false)
  const [isCheckingSession, setIsCheckingSession] = useState(true)
  const [isForgotPasswordOpen, setIsForgotPasswordOpen] = useState(false)
  const [user, setUser] = useState<AuthUser | null>(null)
  const [needsEmailVerification, setNeedsEmailVerification] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(
    navigationState?.notice ? { type: 'success', message: navigationState.notice } : null,
  )
  const [resetFeedback, setResetFeedback] = useState<Feedback | null>(null)

  useEffect(() => {
    if (!mfaChallenge) return
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    mfaInputs.current[0]?.focus()
    return () => window.clearInterval(timer)
  }, [mfaChallenge])

  useEffect(() => {
    let isMounted = true

    async function restoreSession() {
      try {
        let response = await fetch('/api/v1/auth/session', { credentials: 'include' })
        if (response.status === 401) {
          const refreshResponse = await fetch('/api/v1/auth/refresh', {
            method: 'POST',
            credentials: 'include',
          })
          if (refreshResponse.ok) {
            response = await fetch('/api/v1/auth/session', { credentials: 'include' })
          } else if (refreshResponse.status >= 500 && isMounted) {
            setFeedback({
              type: 'error',
              message: 'SecureVault could not verify your session. You can still sign in below.',
            })
          }
        } else if (!response.ok && isMounted) {
          setFeedback({
            type: 'error',
            message: 'SecureVault could not verify your session. You can still sign in below.',
          })
        }

        if (response.ok) {
          const result = await response.json() as AuthResponse
          if (isMounted && result.success && result.user) {
            setUser(result.user)
          }
        }
      } catch {
        if (isMounted) {
          setFeedback({
            type: 'error',
            message: 'We could not check your saved session. You can still sign in below.',
          })
        }
      } finally {
        if (isMounted) {
          setIsCheckingSession(false)
        }
      }
    }

    void restoreSession()
    return () => {
      isMounted = false
    }
  }, [])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFeedback(null)
    setIsSubmitting(true)

    try {
      const response = await fetch('/api/v1/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, rememberMe: remember }),
      })
      const result = await response.json() as AuthResponse

      if (!response.ok || !result.success) {
        setNeedsEmailVerification(response.status === 403)
        setFeedback({
          type: 'error',
          message: result.message || 'We could not sign you in. Please check your details and try again.',
        })
        return
      }

      if (result.mfaRequired && result.challengeToken) {
        setNeedsEmailVerification(false)
        const now = Date.now()
        setMfaChallenge(result.challengeToken)
        setMfaDigits(['', '', '', '', '', ''])
        setClock(now)
        setResendAvailableAt(now + 60_000)
        setPassword('')
        setFeedback({ type: 'success', message: result.message || 'Verify your sign-in to continue.' })
        return
      }

      if (!result.user) {
        setFeedback({ type: 'error', message: 'The sign-in response was incomplete. Please try again.' })
        return
      }
      setUser(result.user)
      setNeedsEmailVerification(false)
      setPassword('')
      setFeedback({ type: 'success', message: result.message || 'You have signed in successfully.' })
    } catch {
      setFeedback({
        type: 'error',
        message: 'We could not reach SecureVault. Please check your connection and try again.',
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleMfaSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mfaDigits.some((digit) => !digit)) {
      setFeedback({ type: 'error', message: 'Enter all six digits from your email to continue.' })
      return
    }
    setFeedback(null)
    setIsSubmitting(true)
    try {
      const response = await fetch('/api/v1/auth/mfa/email/verify', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: mfaChallenge, code: mfaCode }),
      })
      const result = await response.json() as AuthResponse
      if (!response.ok || !result.success || !result.user) {
        if (response.status === 401 && result.message?.toLowerCase().includes('sign-in challenge')) {
          setMfaChallenge('')
          setMfaDigits(['', '', '', '', '', ''])
          setFeedback({
            type: 'error',
            message: `${result.message} Enter your password again to start a fresh verification request.`,
          })
          return
        }
        const errorMessage = result.message?.toLowerCase() || ''
        const message = errorMessage.includes('expired')
          ? 'This verification code has expired. Request a new code to continue.'
          : errorMessage.includes('too many incorrect')
            ? 'Too many incorrect codes were entered. Start sign-in again to continue.'
            : response.status === 429 || errorMessage.includes('too many')
              ? result.message || 'Too many verification attempts. Please sign in again later.'
              : response.status >= 500
                ? 'SecureVault could not verify your code right now. Please try again.'
                : response.status === 401
                  ? 'That code is not correct. Check that you entered the newest code and try again.'
                  : result.message || 'We could not verify the code. Please try again.'
        setFeedback({
          type: 'error',
          message,
        })
        return
      }
      setUser(result.user)
      setMfaChallenge('')
      setMfaDigits(['', '', '', '', '', ''])
      const professionSlug = result.user.profession?.toLowerCase().replaceAll('_', '-') || 'professional'
      navigate(result.user.role === 'ADMIN' ? '/admin' : `/dashboard/${professionSlug}`, { replace: true })
    } catch {
      setFeedback({
        type: 'error',
        message: 'We could not reach SecureVault. Please check your connection and try again.',
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleEmailMfaRequest() {
    setFeedback(null)
    setIsSubmitting(true)
    try {
      const response = await fetch('/api/v1/auth/mfa/email/request', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: mfaChallenge }),
      })
      const result = await response.json() as AuthResponse
      if (!response.ok || !result.success) {
        const message = response.status === 503
          ? 'We could not deliver the email code. Your current code is still valid; please try again later.'
          : result.message || 'We could not send an email verification code. Please try again.'
        setFeedback({
          type: 'error',
          message,
        })
        return
      }
      setMfaDigits(['', '', '', '', '', ''])
      const now = Date.now()
      setClock(now)
      setResendAvailableAt(now + 60_000)
      setFeedback({ type: 'success', message: result.message || 'A new verification code was sent to your email.' })
    } catch {
      setFeedback({
        type: 'error',
        message: 'We could not reach SecureVault. Please check your connection and try again.',
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  function handleMfaDigitChange(index: number, value: string) {
    const pastedDigits = value.replace(/\D/g, '').slice(0, 6)
    if (pastedDigits.length > 1) {
      const nextDigits = Array.from({ length: 6 }, (_, digitIndex) => pastedDigits[digitIndex] || '')
      setMfaDigits(nextDigits)
      mfaInputs.current[Math.min(pastedDigits.length, 6) - 1]?.focus()
      return
    }

    const nextDigits = [...mfaDigits]
    nextDigits[index] = pastedDigits
    setMfaDigits(nextDigits)
    if (pastedDigits && index < 5) {
      mfaInputs.current[index + 1]?.focus()
    }
  }

  function handleMfaDigitKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Backspace' && !mfaDigits[index] && index > 0) {
      event.preventDefault()
      const nextDigits = [...mfaDigits]
      nextDigits[index - 1] = ''
      setMfaDigits(nextDigits)
      mfaInputs.current[index - 1]?.focus()
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault()
      mfaInputs.current[index - 1]?.focus()
    } else if (event.key === 'ArrowRight' && index < 5) {
      event.preventDefault()
      mfaInputs.current[index + 1]?.focus()
    }
  }

  function handleMfaPaste(event: ClipboardEvent<HTMLDivElement>) {
    const pastedDigits = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6)
    if (!pastedDigits) return
    event.preventDefault()
    setMfaDigits(Array.from({ length: 6 }, (_, index) => pastedDigits[index] || ''))
    mfaInputs.current[Math.min(pastedDigits.length, 6) - 1]?.focus()
  }

  async function handleForgotPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setResetFeedback(null)
    setIsSendingReset(true)

    try {
      const response = await fetch('/api/v1/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: forgotEmail }),
      })
      const result = await response.json() as AuthResponse
      if (!response.ok || !result.success) {
        setResetFeedback({
          type: 'error',
          message: result.message || 'We could not send a reset link. Please try again later.',
        })
        return
      }
      setResetFeedback({
        type: 'success',
        message: result.message || 'If an account exists for that email, a reset link will be sent shortly.',
      })
    } catch {
      setResetFeedback({
        type: 'error',
        message: 'We could not reach SecureVault. Please check your connection and try again.',
      })
    } finally {
      setIsSendingReset(false)
    }
  }

  async function handleLogout() {
    setFeedback(null)
    try {
      const response = await fetch('/api/v1/auth/logout', {
        method: 'POST',
        credentials: 'include',
      })
      const result = await response.json() as AuthResponse
      if (!response.ok || !result.success) {
        setFeedback({ type: 'error', message: result.message || 'We could not sign you out. Please try again.' })
        return
      }
      setUser(null)
      setFeedback({ type: 'success', message: result.message || 'You have signed out successfully.' })
    } catch {
      setFeedback({
        type: 'error',
        message: 'We could not reach SecureVault to sign you out. Please try again.',
      })
    }
  }

  return (
    <main className="auth-page">
      <Link className="brand auth-brand" to="/" aria-label="SecureVault home">
        <span className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" fill="none">
            <path d="M16 3.5 27 8v7.1c0 7.1-4.7 11.7-11 14.4C9.7 26.8 5 22.2 5 15.1V8l11-4.5Z" />
            <path d="m11.7 16.1 2.8 2.8 6-6" />
          </svg>
        </span>
        <span>Secure<span className="brand-accent">Vault</span></span>
      </Link>

      <section className="auth-layout">
        <aside className="auth-aside">
          <div className="aside-content">
            <div className="eyebrow"><span className="status-dot" /> YOUR PRIVATE SPACE</div>
            <h1>Good to have<br />you <span>back.</span></h1>
            <p>Your files are waiting in a safer place. Sign in to continue to your SecureVault.</p>
            <div className="aside-security">
              <span className="aside-security-icon">
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <rect x="4" y="10" width="16" height="11" rx="2" />
                  <path d="M8 10V7a4 4 0 0 1 8 0v3" />
                </svg>
              </span>
              <span><strong>Security comes first</strong><small>Your privacy is at the heart of SecureVault.</small></span>
            </div>
          </div>
          <span className="aside-caption">SECURE FILE ENCRYPTION &amp; CLOUD STORAGE</span>
        </aside>

        <section className="auth-panel">
          <div className="auth-form-wrap">
            <div className="mobile-auth-kicker">WELCOME BACK</div>
            <h2>{user ? 'Your vault session' : 'Sign in to your vault'}</h2>
            <p className="auth-intro">
              {user
                ? `Signed in as ${user.email}`
                : mfaChallenge
                  ? 'Enter the verification code sent to your email.'
                  : 'Enter your details to access your secure space.'}
            </p>

            {isCheckingSession ? (
              <p className="form-feedback" role="status">Checking your secure session…</p>
            ) : user ? (
              <div className="auth-form">
                {feedback && (
                  <p className={`form-feedback form-feedback-${feedback.type}`} role="status">{feedback.message}</p>
                )}
                <Link className="button auth-submit" to="/files">
                  Open your file vault <span aria-hidden="true">→</span>
                </Link>
                <button className="button auth-submit" type="button" onClick={handleLogout}>
                  Sign out <span aria-hidden="true">→</span>
                </button>
              </div>
            ) : mfaChallenge ? (
              <form className="auth-form" onSubmit={handleMfaSubmit}>
                <div className="otp-field">
                  <span className="otp-label">Email verification code</span>
                  <div className="otp-inputs" role="group" aria-label="Six-digit email verification code" onPaste={handleMfaPaste}>
                    {mfaDigits.map((digit, index) => (
                      <input
                        key={index}
                        ref={(element) => { mfaInputs.current[index] = element }}
                        type="text"
                        inputMode="numeric"
                        autoComplete={index === 0 ? 'one-time-code' : 'off'}
                        pattern="[0-9]"
                        maxLength={6}
                        value={digit}
                        aria-label={`Digit ${index + 1} of 6`}
                        onChange={(event) => handleMfaDigitChange(index, event.target.value)}
                        onKeyDown={(event) => handleMfaDigitKeyDown(index, event)}
                        required
                      />
                    ))}
                  </div>
                  <span className="otp-hint">Enter the code sent to your registered email address.</span>
                </div>
                {feedback && (
                  <p
                    className={`form-feedback form-feedback-${feedback.type}`}
                    role={feedback.type === 'error' ? 'alert' : 'status'}
                  >
                    {feedback.message}
                  </p>
                )}
                {needsEmailVerification && (
                  <Link className="text-button" to="/verify-email" state={{ email }}>
                    Resend email verification link
                  </Link>
                )}
                <button className="button auth-submit" type="submit" disabled={isSubmitting}>
                  {isSubmitting ? 'Verifying…' : 'Verify and sign in'}
                  <span aria-hidden="true">{isSubmitting ? '' : '→'}</span>
                </button>
                <div className="otp-actions">
                  <button
                    className="text-button otp-resend"
                    type="button"
                    onClick={() => void handleEmailMfaRequest()}
                    disabled={isSubmitting || resendSeconds > 0}
                  >
                    {resendSeconds > 0
                      ? `Resend code in ${String(Math.floor(resendSeconds / 60)).padStart(2, '0')}:${String(resendSeconds % 60).padStart(2, '0')}`
                      : 'Resend code'}
                  </button>
                  <span aria-live="polite">
                    {resendSeconds > 0 ? 'A new code will be available when the timer ends.' : 'You can request a new code now.'}
                  </span>
                </div>
                <button
                  className="text-button"
                  type="button"
                  onClick={() => {
                    setMfaChallenge('')
                    setMfaDigits(['', '', '', '', '', ''])
                    setResendAvailableAt(0)
                    setFeedback(null)
                  }}
                >
                  Back to password
                </button>
              </form>
            ) : (
              <>
                <form className="auth-form" onSubmit={handleSubmit}>
                  <label className="form-field">
                    <span>Email address</span>
                    <input
                      type="email"
                      name="email"
                      placeholder="you@example.com"
                      autoComplete="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      required
                    />
                  </label>
                  <label className="form-field">
                    <span>Password</span>
                    <span className="password-input">
                      <input
                        type={passwordVisible ? 'text' : 'password'}
                        name="password"
                        placeholder="Enter your password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        required
                      />
                      <button
                        className="password-toggle"
                        type="button"
                        onClick={() => setPasswordVisible((visible) => !visible)}
                        aria-label={passwordVisible ? 'Hide password' : 'Show password'}
                      >
                        {passwordVisible ? 'Hide' : 'Show'}
                      </button>
                    </span>
                  </label>
                  <div className="form-options">
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        name="remember"
                        checked={remember}
                        onChange={(event) => setRemember(event.target.checked)}
                      />
                      <span>Remember me</span>
                    </label>
                    <button
                      className="text-button"
                      type="button"
                      onClick={() => {
                        setForgotEmail(email)
                        setIsForgotPasswordOpen((isOpen) => !isOpen)
                        setResetFeedback(null)
                      }}
                    >
                      {isForgotPasswordOpen ? 'Back to sign in' : 'Forgot password?'}
                    </button>
                  </div>
                  {feedback && (
                    <p
                      className={`form-feedback form-feedback-${feedback.type}`}
                      role={feedback.type === 'error' ? 'alert' : 'status'}
                    >
                      {feedback.message}
                    </p>
                  )}
                  <button className="button auth-submit" type="submit" disabled={isSubmitting}>
                    {isSubmitting ? 'Signing in…' : 'Log in to SecureVault'}
                    <span aria-hidden="true">{isSubmitting ? '' : '→'}</span>
                  </button>
                </form>

                {isForgotPasswordOpen && (
                  <form className="auth-form reset-request-form" onSubmit={handleForgotPassword}>
                    <h3>Reset your password</h3>
                    <p className="auth-intro">Enter your account email and we’ll send a one-time reset link.</p>
                    <label className="form-field">
                      <span>Email address</span>
                      <input
                        type="email"
                        name="resetEmail"
                        autoComplete="email"
                        value={forgotEmail}
                        onChange={(event) => setForgotEmail(event.target.value)}
                        required
                      />
                    </label>
                    {resetFeedback && (
                      <p
                        className={`form-feedback form-feedback-${resetFeedback.type}`}
                        role={resetFeedback.type === 'error' ? 'alert' : 'status'}
                      >
                        {resetFeedback.message}
                      </p>
                    )}
                    <button className="button auth-submit" type="submit" disabled={isSendingReset}>
                      {isSendingReset ? 'Sending link…' : 'Send reset link'}
                      <span aria-hidden="true">{isSendingReset ? '' : '→'}</span>
                    </button>
                  </form>
                )}
              </>
            )}

            {!user && !mfaChallenge && !isCheckingSession && (
              <p className="auth-switch">New to SecureVault? <Link to="/register">Create an account</Link></p>
            )}
          </div>
        </section>
      </section>
      <footer className="auth-footer"><Link to="/">← Back to home</Link><span>SECUREVAULT · PRIVATE BY DESIGN</span></footer>
    </main>
  )
}

export default LoginPage
