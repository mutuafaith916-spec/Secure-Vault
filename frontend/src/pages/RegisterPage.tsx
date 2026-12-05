import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'

type RegistrationResponse = {
  success: boolean
  message: string
  accountCreated?: boolean
  verificationSentAt?: string
}

const professionOptions = [
  ['HEALTHCARE', 'Healthcare professional'],
  ['LEGAL', 'Lawyer / Legal professional'],
  ['FINANCE', 'Accountant / Financial professional'],
  ['EDUCATION', 'Teacher / Academic researcher'],
  ['BUSINESS', 'Business professional'],
  ['IT_CYBERSECURITY', 'IT / Cybersecurity professional'],
  ['GOVERNMENT', 'Government professional'],
  ['STUDENT', 'Student'],
  ['OTHER', 'Other'],
] as const

function RegisterPage() {
  const navigate = useNavigate()
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [profession, setProfession] = useState('')
  const [professionOther, setProfessionOther] = useState('')
  const [organization, setOrganization] = useState('')
  const [identityDocumentType, setIdentityDocumentType] = useState('NATIONAL_ID')
  const [identityCountry, setIdentityCountry] = useState('')
  const [identityNumber, setIdentityNumber] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [confirmVisible, setConfirmVisible] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFeedback(null)

    if (password !== confirmPassword) {
      setFeedback({ type: 'error', message: 'Your passwords do not match.' })
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch('/api/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName,
          email,
          password,
          profession,
          professionOther,
          organization,
          identityDocumentType,
          identityCountry,
          identityNumber,
          identityConsent: true,
        }),
      })
      const result = await response.json() as RegistrationResponse

      if (!response.ok || !result.success) {
        if (result.accountCreated) {
          navigate('/verify-email', {
            replace: true,
            state: {
              email,
              notice: result.message,
              noticeType: 'error',
            },
          })
          return
        }
        setFeedback({
          type: 'error',
          message: result.message || 'We could not create your account. Please try again.',
        })
        return
      }

      navigate('/verify-email', {
        replace: true,
        state: {
          email,
          sentAt: result.verificationSentAt ? Date.parse(result.verificationSentAt) : undefined,
          notice: result.message,
        },
      })
    } catch {
      setFeedback({
        type: 'error',
        message: 'We could not reach SecureVault. Please check your connection and try again.',
      })
    } finally {
      setIsSubmitting(false)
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

      <section className="auth-layout register-layout">
        <aside className="auth-aside register-aside">
          <div className="aside-content">
            <div className="eyebrow"><span className="status-dot" /> START WITH SECURITY</div>
            <h1>Secure your data<br />in the <span>digital age.</span></h1>
            <p>Create your SecureVault and bring your important files into a more private, protected space.</p>
            <div className="privacy-points">
              <div><span>âœ“</span> Your files, in your control</div>
              <div><span>âœ“</span> Privacy-minded by design</div>
              <div><span>âœ“</span> A simpler way to stay secure</div>
            </div>
          </div>
          <span className="aside-caption">A SAFER PLACE FOR WHAT MATTERS</span>
        </aside>

        <section className="auth-panel register-panel">
          <div className="auth-form-wrap">
            <div className="mobile-auth-kicker">CREATE YOUR ACCOUNT</div>
            <h2>Create your account</h2>
            <p className="auth-intro">Create your account and submit your professional identity profile for secure manual review.</p>
            <form className="auth-form register-form" onSubmit={handleSubmit}>
              <label className="form-field">
                <span>Full legal name</span>
                <input
                  type="text"
                  name="fullName"
                  placeholder="Your full name"
                  autoComplete="name"
                  maxLength={160}
                  value={fullName}
                  onChange={(event) => setFullName(event.target.value)}
                  required
                />
              </label>
              <label className="form-field">
                <span>Profession</span>
                <select value={profession} onChange={(event) => setProfession(event.target.value)} required>
                  <option value="" disabled>Select your profession</option>
                  {professionOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              {profession === 'OTHER' && (
                <label className="form-field">
                  <span>Specify your profession</span>
                  <input value={professionOther} onChange={(event) => setProfessionOther(event.target.value)} maxLength={120} required />
                </label>
              )}
              <label className="form-field">
                <span>Organization or institution <small>(optional)</small></span>
                <input value={organization} onChange={(event) => setOrganization(event.target.value)} maxLength={160} />
              </label>
              <label className="form-field">
                <span>Identification document type</span>
                <select value={identityDocumentType} onChange={(event) => setIdentityDocumentType(event.target.value)}>
                  <option value="NATIONAL_ID">National ID</option>
                  <option value="PASSPORT">Passport</option>
                </select>
              </label>
              <label className="form-field">
                <span>Country of identification</span>
                <input value={identityCountry} onChange={(event) => setIdentityCountry(event.target.value)} maxLength={80} autoComplete="country-name" required />
              </label>
              <label className="form-field">
                <span>Identification number</span>
                <input
                  value={identityNumber}
                  onChange={(event) => setIdentityNumber(event.target.value)}
                  maxLength={40}
                  autoComplete="off"
                  required
                />
                <small>Encrypted before storage. SecureVault does not verify identity automatically.</small>
              </label>
              <label className="form-field">
                <span>Email address</span>
                <input
                  type="email"
                  name="email"
                  placeholder="you@example.com"
                  autoComplete="email"
                  maxLength={320}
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
                    placeholder="Create a password"
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={128}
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
              <label className="form-field">
                <span>Confirm password</span>
                <span className="password-input">
                  <input
                    type={confirmVisible ? 'text' : 'password'}
                    name="confirmPassword"
                    placeholder="Enter your password again"
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={128}
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    required
                  />
                  <button
                    className="password-toggle"
                    type="button"
                    onClick={() => setConfirmVisible((visible) => !visible)}
                    aria-label={confirmVisible ? 'Hide password' : 'Show password'}
                  >
                    {confirmVisible ? 'Hide' : 'Show'}
                  </button>
                </span>
              </label>
              <label className="checkbox-label terms-label">
                <input type="checkbox" name="terms" required />
                <span>I agree to the <a href="#terms" onClick={(event) => event.preventDefault()}>Terms and Conditions</a></span>
              </label>
              <label className="checkbox-label terms-label">
                <input type="checkbox" name="identityConsent" required />
                <span>
                  I consent to encrypted processing of my identification details for manual account review.
                  Administrators must inspect my original document outside SecureVault. Format checks do not prove identity.
                </span>
              </label>
              {feedback && (
                <p
                  className={`form-feedback form-feedback-${feedback.type}`}
                  role={feedback.type === 'error' ? 'alert' : 'status'}
                >
                  {feedback.message}
                </p>
              )}
              <button className="button auth-submit" type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'Creating your accountâ€¦' : 'Create SecureVault account'}
                <span aria-hidden="true">{isSubmitting ? '' : 'â†’'}</span>
              </button>
            </form>
            <p className="auth-switch">Already have an account? <Link to="/login">Log in</Link></p>
          </div>
        </section>
      </section>
      <footer className="auth-footer"><Link to="/">â† Back to home</Link><span>SECUREVAULT Â· PRIVATE BY DESIGN</span></footer>
    </main>
  )
}

export default RegisterPage
