import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'

type Profession =
  | 'HEALTHCARE'
  | 'LEGAL'
  | 'FINANCE'
  | 'EDUCATION'
  | 'BUSINESS'
  | 'IT_CYBERSECURITY'
  | 'GOVERNMENT'
  | 'STUDENT'
  | 'OTHER'

interface Profile {
  fullName: string
  email: string
  profession: Profession | null
  professionOther: string | null
  organization: string | null
  identityDocumentType: 'NATIONAL_ID' | 'PASSPORT' | null
  identityCountry: string | null
  identityNumberMasked: string | null
  identityVerificationStatus: 'PENDING' | 'APPROVED' | 'REJECTED'
  identityReviewedAt: string | null
}

interface ApiResult {
  success: boolean
  message?: string
  profile?: Profile
  challengeToken?: string
  authorizationToken?: string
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

function ProfilePage() {
  const navigate = useNavigate()
  const [profile, setProfile] = useState<Profile | null>(null)
  const [profession, setProfession] = useState<Profession | ''>('')
  const [professionOther, setProfessionOther] = useState('')
  const [organization, setOrganization] = useState('')
  const [identityDocumentType, setIdentityDocumentType] = useState<'NATIONAL_ID' | 'PASSPORT'>('NATIONAL_ID')
  const [identityCountry, setIdentityCountry] = useState('')
  const [identityNumber, setIdentityNumber] = useState('')
  const [identityConsent, setIdentityConsent] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const [stepUpChallenge, setStepUpChallenge] = useState<string | null>(null)
  const [verificationCode, setVerificationCode] = useState('')
  const [verifyingStepUp, setVerifyingStepUp] = useState(false)

  useEffect(() => {
    let active = true
    void fetch('/api/v1/profile', { credentials: 'include' })
      .then(async (response) => {
        if (response.status === 401) {
          navigate('/login', { replace: true })
          return null
        }
        const result = await response.json() as ApiResult
        if (!response.ok || !result.success || !result.profile) {
          throw new Error(result.message || 'Your profile could not be loaded.')
        }
        return result.profile
      })
      .then((loaded) => {
        if (!active || !loaded) return
        setProfile(loaded)
        setProfession(loaded.profession || '')
        setProfessionOther(loaded.professionOther || '')
        setOrganization(loaded.organization || '')
        setIdentityDocumentType(loaded.identityDocumentType || 'NATIONAL_ID')
        setIdentityCountry(loaded.identityCountry || '')
      })
      .catch((error: unknown) => {
        if (active) setNotice({ type: 'error', message: error instanceof Error ? error.message : 'Your profile could not be loaded.' })
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [navigate])

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (identityNumber.trim()) {
      try {
        const response = await fetch('/api/v1/security/step-up/request', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'UPDATE_IDENTITY', resourceId: null }),
        })
        if (response.status === 401) {
          navigate('/login', { replace: true })
          return
        }
        const result = await response.json() as ApiResult
        if (!response.ok || !result.success || !result.challengeToken) {
          setNotice({ type: 'error', message: result.message || 'An identity verification code could not be sent.' })
          return
        }
        setVerificationCode('')
        setStepUpChallenge(result.challengeToken)
      } catch {
        setNotice({ type: 'error', message: 'An identity verification code could not be sent. Check your connection.' })
      }
      return
    }
    await submitProfile()
  }

  async function submitProfile(authorizationToken?: string) {
    setSaving(true)
    setNotice(null)
    const body: Record<string, unknown> = { profession, professionOther, organization }
    if (identityNumber.trim()) {
      body.identityDocumentType = identityDocumentType
      body.identityCountry = identityCountry
      body.identityNumber = identityNumber
      body.identityConsent = identityConsent
    }
    try {
      const response = await fetch('/api/v1/profile', {
        method: 'PATCH',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(authorizationToken ? { 'x-reauthentication-token': authorizationToken } : {}),
        },
        body: JSON.stringify(body),
      })
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.profile) {
        setNotice({ type: 'error', message: result.message || 'Your profile could not be saved.' })
        return
      }
      setProfile(result.profile)
      setIdentityNumber('')
      setIdentityConsent(false)
      setNotice({ type: 'success', message: result.message || 'Your profile has been saved.' })
    } catch {
      setNotice({ type: 'error', message: 'SecureVault could not be reached. Check the connection and retry.' })
    } finally {
      setSaving(false)
    }
  }

  async function verifyStepUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!stepUpChallenge) return
    setVerifyingStepUp(true)
    try {
      const response = await fetch('/api/v1/security/step-up/verify', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: stepUpChallenge, code: verificationCode }),
      })
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.authorizationToken) {
        setNotice({ type: 'error', message: result.message || 'The verification code could not be confirmed.' })
        return
      }
      setStepUpChallenge(null)
      await submitProfile(result.authorizationToken)
    } catch {
      setNotice({ type: 'error', message: 'Your identity details could not be verified. Please retry.' })
    } finally {
      setVerifyingStepUp(false)
    }
  }

  return (
    <main className="vault-page">
      <header className="vault-header">
        <Link className="brand" to="/files" aria-label="SecureVault dashboard">
          <span>Secure<span className="brand-accent">Vault</span></span>
        </Link>
        <nav className="admin-nav" aria-label="Profile navigation"><Link to="/files">My vault</Link><span>Professional profile</span></nav>
      </header>
      <section className="vault-content admin-content">
        <div className="vault-heading">
          <div>
            <div className="section-kicker">ACCOUNT PROFILE</div>
            <h1>Professional profile</h1>
            <p>Update your profession and organization. Identity details are encrypted and shown only in masked form.</p>
          </div>
        </div>
        {notice && <p className={`form-feedback form-feedback-${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>{notice.message}</p>}
        {loading ? <div className="vault-empty-state" role="status">Loading your profile…</div> : profile && (
          <form className="auth-form profile-form" onSubmit={(event) => void saveProfile(event)}>
            <label className="form-field"><span>Full legal name</span><input value={profile.fullName} readOnly /></label>
            <label className="form-field"><span>Email address</span><input value={profile.email} readOnly /></label>
            <label className="form-field">
              <span>Profession</span>
              <select value={profession} onChange={(event) => setProfession(event.target.value as Profession)} required>
                <option value="" disabled>Select your profession</option>
                {professionOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            {profession === 'OTHER' && <label className="form-field"><span>Specify your profession</span><input value={professionOther} onChange={(event) => setProfessionOther(event.target.value)} maxLength={120} required /></label>}
            <label className="form-field"><span>Organization or institution (optional)</span><input value={organization} onChange={(event) => setOrganization(event.target.value)} maxLength={160} /></label>
            <section className="vault-encryption-details">
              <h2>Identity review</h2>
              <p>Status: <strong>{profile.identityVerificationStatus}</strong>{profile.identityReviewedAt ? ` · reviewed ${new Date(profile.identityReviewedAt).toLocaleDateString()}` : ''}</p>
              {profile.identityNumberMasked && <p>Current document: {profile.identityDocumentType} · {profile.identityCountry} · {profile.identityNumberMasked}</p>}
              <p>To replace identity details, enter the new document number below. Its previous value cannot be retrieved from the interface.</p>
              <label className="form-field">
                <span>Document type</span>
                <select value={identityDocumentType} onChange={(event) => setIdentityDocumentType(event.target.value as 'NATIONAL_ID' | 'PASSPORT')}>
                  <option value="NATIONAL_ID">National ID</option><option value="PASSPORT">Passport</option>
                </select>
              </label>
              <label className="form-field"><span>Country of identification</span><input value={identityCountry} onChange={(event) => setIdentityCountry(event.target.value)} maxLength={80} /></label>
              <label className="form-field"><span>New identification number</span><input value={identityNumber} onChange={(event) => setIdentityNumber(event.target.value)} maxLength={40} autoComplete="off" /></label>
              {identityNumber.trim() && (
                <label className="checkbox-label terms-label">
                  <input type="checkbox" checked={identityConsent} onChange={(event) => setIdentityConsent(event.target.checked)} required />
                  <span>I consent to encrypted processing. A SecureVault administrator must inspect my original document outside the system; format checks do not prove identity.</span>
                </label>
              )}
            </section>
            <button className="button auth-submit" type="submit" disabled={saving}>{saving ? 'Saving profile…' : 'Save professional profile'}</button>
          </form>
        )}
      </section>
      {stepUpChallenge && (
        <div className="vault-dialog-backdrop">
          <section className="vault-share-dialog" role="dialog" aria-modal="true" aria-labelledby="profile-step-up-heading">
            <div className="vault-share-dialog-heading">
              <div><div className="section-kicker">IDENTITY CHECK</div><h2 id="profile-step-up-heading">Verify identity update</h2></div>
              <button type="button" onClick={() => setStepUpChallenge(null)} aria-label="Close verification dialog">×</button>
            </div>
            <p>A six-digit code was sent to your account email. It is valid for five minutes.</p>
            <form className="vault-share-form" onSubmit={(event) => void verifyStepUp(event)}>
              <label>
                Email verification code
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={verificationCode}
                  onChange={(event) => setVerificationCode(event.target.value)}
                  required
                />
              </label>
              <button className="button" type="submit" disabled={verifyingStepUp || verificationCode.length !== 6}>
                {verifyingStepUp ? 'Verifying…' : 'Verify and save'}
              </button>
            </form>
          </section>
        </div>
      )}
    </main>
  )
}

export default ProfilePage
