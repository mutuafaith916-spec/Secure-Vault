import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'

type VerificationResponse = {
  success: boolean
  message?: string
}

type VerificationNavigationState = {
  email?: string
  sentAt?: number
  notice?: string
  noticeType?: 'success' | 'error'
}

type Feedback = { type: 'success' | 'error'; message: string }

function VerifyEmailPage() {
  const location = useLocation()
  const navigationState = location.state as VerificationNavigationState | null
  const token = new URLSearchParams(location.search).get('token') || ''
  const [email, setEmail] = useState(navigationState?.email || '')
  const [feedback, setFeedback] = useState<Feedback | null>(
    navigationState?.notice
      ? { type: navigationState.noticeType || 'success', message: navigationState.notice }
      : null,
  )
  const [isVerifying, setIsVerifying] = useState(Boolean(token))
  const [isVerified, setIsVerified] = useState(false)
  const [isResending, setIsResending] = useState(false)
  const [resendAvailableAt, setResendAvailableAt] = useState(navigationState?.sentAt
    ? navigationState.sentAt + 60_000
    : 0)
  const [clock, setClock] = useState(navigationState?.sentAt || 0)
  const verificationRequest = useRef<Promise<{
    responseOk: boolean
    result: VerificationResponse
  }> | null>(null)
  const resendSeconds = Math.max(0, Math.ceil((resendAvailableAt - clock) / 1000))

  useEffect(() => {
    if (!resendAvailableAt) return
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [resendAvailableAt])

  useEffect(() => {
    if (!token) return
    let active = true

    if (!verificationRequest.current) {
      verificationRequest.current = fetch('/api/v1/auth/email/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      }).then(async (response) => ({
        responseOk: response.ok,
        result: await response.json() as VerificationResponse,
      })).catch(() => ({
        responseOk: false,
        result: { success: false, message: 'We could not verify your email. Check your connection and try the link again.' },
      }))
    }

    verificationRequest.current.then(({ responseOk, result }) => {
        if (!active) return
        if (!responseOk || !result.success) {
          setFeedback({
            type: 'error',
            message: result.message || 'This verification link is invalid or expired. Request a new link below.',
          })
          return
        }
        setFeedback({
          type: 'success',
          message: result.message || 'Your email is verified. You can now sign in.',
        })
        setIsVerified(true)
      }).finally(() => {
        if (active) setIsVerifying(false)
      })
    return () => {
      active = false
    }
  }, [token])

  async function handleResend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFeedback(null)
    setIsResending(true)
    try {
      const response = await fetch('/api/v1/auth/email/verification/resend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const result = await response.json() as VerificationResponse
      if (!response.ok || !result.success) {
        setFeedback({
          type: 'error',
          message: result.message || 'We could not request another verification link. Please try again later.',
        })
        return
      }
      const now = Date.now()
      setClock(now)
      setResendAvailableAt(now + 60_000)
      setFeedback({
        type: 'success',
        message: result.message || 'If your account needs verification, a link will be sent to that address.',
      })
    } catch {
      setFeedback({
        type: 'error',
        message: 'We could not reach SecureVault. Please check your connection and try again.',
      })
    } finally {
      setIsResending(false)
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
            <div className="eyebrow"><span className="status-dot" /> VERIFY YOUR EMAIL</div>
            <h1>One more step<br />to your <span>vault.</span></h1>
            <p>Confirm your email address to protect your account and continue to SecureVault.</p>
            <div className="aside-security">
              <span className="aside-security-icon" aria-hidden="true">✓</span>
              <span><strong>Secure account activation</strong><small>Verification links expire after 24 hours.</small></span>
            </div>
          </div>
          <span className="aside-caption">SECURE FILE ENCRYPTION &amp; CLOUD STORAGE</span>
        </aside>

        <section className="auth-panel">
          <div className="auth-form-wrap">
            <div className="mobile-auth-kicker">ACCOUNT VERIFICATION</div>
            <h2>{isVerifying ? 'Verifying your email' : 'Verify your email address'}</h2>
            <p className="auth-intro">
              {isVerifying
                ? 'Please wait while we confirm your verification link.'
                : 'Open the link we sent to your inbox. You must verify your email before signing in.'}
            </p>

            {isVerifying ? (
              <p className="form-feedback" role="status">Checking your secure verification link…</p>
            ) : (
              <div className="auth-form">
                {feedback && (
                  <p
                    className={`form-feedback form-feedback-${feedback.type}`}
                    role={feedback.type === 'error' ? 'alert' : 'status'}
                  >
                    {feedback.message}
                  </p>
                )}
                {isVerified && (
                  <Link className="button auth-submit" to="/login" state={{ email }}>
                    Continue to sign in <span aria-hidden="true">→</span>
                  </Link>
                )}
                {!isVerified && (
                  <form className="auth-form verification-resend-form" onSubmit={handleResend}>
                    <label className="form-field">
                      <span>Email address</span>
                      <input
                        type="email"
                        name="email"
                        autoComplete="email"
                        maxLength={320}
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        required
                      />
                    </label>
                    <button
                      className="button auth-submit"
                      type="submit"
                      disabled={isResending || resendSeconds > 0}
                    >
                      {isResending
                        ? 'Sending link…'
                        : resendSeconds > 0
                          ? `Resend available in 00:${String(resendSeconds).padStart(2, '0')}`
                          : 'Resend verification link'}
                      <span aria-hidden="true">{isResending ? '' : '→'}</span>
                    </button>
                  </form>
                )}
                <p className="auth-switch">Already verified? <Link to="/login" state={{ email }}>Sign in</Link></p>
              </div>
            )}
          </div>
        </section>
      </section>
      <footer className="auth-footer"><Link to="/">← Back to home</Link><span>SECUREVAULT · PRIVATE BY DESIGN</span></footer>
    </main>
  )
}

export default VerifyEmailPage
