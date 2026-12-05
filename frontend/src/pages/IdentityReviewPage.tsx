import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'

interface Application {
  id: string
  fullName: string
  email: string
  profession: string | null
  professionOther: string | null
  organization: string | null
  documentType: string | null
  country: string | null
  documentNumberMasked: string | null
  submittedAt: string | null
  history: Array<{
    decision: 'APPROVED' | 'REJECTED'
    reviewedAt: string
    reviewer: { fullName: string; email: string } | null
  }>
}

interface ApiResult {
  success: boolean
  message?: string
  status?: 'PENDING' | 'APPROVED' | 'REJECTED'
  applications?: Application[]
  pagination?: { page: number; pageSize: number; total: number }
}

const professionLabels: Record<string, string> = {
  HEALTHCARE: 'Healthcare professional',
  LEGAL: 'Lawyer / Legal professional',
  FINANCE: 'Accountant / Financial professional',
  EDUCATION: 'Teacher / Academic researcher',
  BUSINESS: 'Business professional',
  IT_CYBERSECURITY: 'IT / Cybersecurity professional',
  GOVERNMENT: 'Government professional',
  STUDENT: 'Student',
  OTHER: 'Other',
}

async function fetchWithSession(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, { ...init, credentials: 'include' })
}

function IdentityReviewPage() {
  const navigate = useNavigate()
  const [applications, setApplications] = useState<Application[]>([])
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState<'PENDING' | 'APPROVED' | 'REJECTED'>('PENDING')
  const [total, setTotal] = useState(0)
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null)

  const loadQueue = useCallback(async () => {
    try {
      const response = await fetchWithSession(`/api/v1/admin/identity-verifications?page=${page}&status=${status}`)
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (response.status === 403) {
        setNotice({ type: 'error', message: 'Administrator access is required to review identity applications.' })
        return
      }
      if (!response.ok || !result.success || !result.applications || !result.pagination) {
        setNotice({ type: 'error', message: result.message || 'The identity review queue could not be loaded.' })
        return
      }
      setApplications(result.applications)
      setTotal(result.pagination.total)
      setNotice(null)
    } catch {
      setNotice({ type: 'error', message: 'SecureVault could not be reached. Check the connection and retry.' })
    }
  }, [navigate, page, status])

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void loadQueue(), 0)
    return () => window.clearTimeout(initialLoad)
  }, [loadQueue])

  async function decide(application: Application, decision: 'APPROVED' | 'REJECTED') {
    if (!confirmed[application.id]) return
    const action = decision === 'APPROVED' ? 'approve' : 'reject'
    if (!window.confirm(`Confirm ${action} for ${application.fullName} after reviewing the original document outside SecureVault?`)) return
    setBusy(application.id)
    setNotice(null)
    try {
      const response = await fetchWithSession(`/api/v1/admin/identity-verifications/${encodeURIComponent(application.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, confirmedOfflineReview: true }),
      })
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({ type: 'error', message: result.message || 'The decision could not be recorded.' })
        return
      }
      setConfirmed((current) => ({ ...current, [application.id]: false }))
      await loadQueue()
      setNotice({ type: 'success', message: result.message || 'The review decision was recorded.' })
    } catch {
      setNotice({ type: 'error', message: 'The decision could not be recorded. Check your connection.' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <main className="vault-page">
      <header className="vault-header">
        <Link className="brand" to="/admin" aria-label="SecureVault administrator console"><span>Secure<span className="brand-accent">Vault</span></span></Link>
        <nav className="admin-nav" aria-label="Administrator navigation"><Link to="/admin">Administrator console</Link><span>Identity review</span><Link to="/files">My vault</Link></nav>
      </header>
      <section className="vault-content admin-content">
        <div className="vault-heading">
          <div><div className="section-kicker">MANUAL IDENTITY REVIEW</div><h1>Verification queue</h1><p>Review submitted profile details against the applicant’s original document outside SecureVault. SecureVault does not authenticate documents or prove identity automatically.</p></div>
          <button type="button" className="vault-refresh" onClick={() => void loadQueue()}>Refresh</button>
        </div>
        <label className="form-field identity-status-filter">
          <span>Review status</span>
          <select value={status} onChange={(event) => {
            setPage(1)
            setStatus(event.target.value as typeof status)
          }}>
            <option value="PENDING">Pending</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </label>
        {notice && <p className={`form-feedback form-feedback-${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>{notice.message}</p>}
        {applications.length === 0 ? <div className="vault-empty-state">No {status.toLowerCase()} applications with submitted identity details.</div> : (
          <div className="identity-review-list">
            {applications.map((application) => (
              <article className="vault-encryption-details identity-review-card" key={application.id}>
                <div className="vault-list-heading"><div><h2>{application.fullName}</h2><p>{application.email}</p></div><span className={`admin-alert-severity severity-${status === 'APPROVED' ? 'low' : status === 'REJECTED' ? 'high' : 'medium'}`}>{status}</span></div>
                <dl>
                  <div><dt>Profession</dt><dd>{application.profession ? professionLabels[application.profession] || application.profession : 'Not provided'}{application.profession === 'OTHER' && application.professionOther ? ` · ${application.professionOther}` : ''}</dd></div>
                  <div><dt>Organization</dt><dd>{application.organization || 'Not provided'}</dd></div>
                  <div><dt>Identification</dt><dd>{application.documentType || 'Not provided'} · {application.country || 'Not provided'} · {application.documentNumberMasked || 'Not available'}</dd></div>
                  <div><dt>Submitted</dt><dd>{application.submittedAt ? new Date(application.submittedAt).toLocaleString() : 'Not available'}</dd></div>
                </dl>
                {application.history.length > 0 && (
                  <section><h3>Previous decisions</h3><ul className="vault-activity-list">{application.history.map((item, index) => <li key={`${item.reviewedAt}-${index}`}><span><strong>{item.decision}</strong><small>{item.reviewer ? `Reviewed by ${item.reviewer.fullName}` : 'Reviewer account unavailable'}</small></span><time dateTime={item.reviewedAt}>{new Date(item.reviewedAt).toLocaleString()}</time></li>)}</ul></section>
                )}
                {status === 'PENDING' && <>
                  <label className="checkbox-label terms-label">
                    <input type="checkbox" checked={confirmed[application.id] || false} onChange={(event) => setConfirmed((current) => ({ ...current, [application.id]: event.target.checked }))} />
                    <span>I inspected the applicant’s original document outside SecureVault. This review is manual and is not an automated authenticity check.</span>
                  </label>
                  <div className="admin-alert-actions">
                    <button type="button" disabled={!confirmed[application.id] || busy === application.id} onClick={() => void decide(application, 'APPROVED')}>Approve after review</button>
                    <button type="button" disabled={!confirmed[application.id] || busy === application.id} onClick={() => void decide(application, 'REJECTED')}>Reject after review</button>
                  </div>
                </>}
              </article>
            ))}
          </div>
        )}
        <div className="admin-pagination">
          <button type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button>
          <span>Page {page} · {total} pending applications</span>
          <button type="button" disabled={page >= Math.ceil(total / 25)} onClick={() => setPage((value) => value + 1)}>Next</button>
        </div>
      </section>
    </main>
  )
}

export default IdentityReviewPage
