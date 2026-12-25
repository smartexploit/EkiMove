import { useEffect, useState } from 'react'
import { Send } from 'lucide-react'
import AdminShell from '../../layouts/AdminShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import { apiRequest } from '../../services/authService.js'

const AUDIENCES = [
  ['everyone', 'Everyone'],
  ['passengers', 'Passengers'],
  ['drivers', 'Drivers'],
]
const LINKS = [
  ['/', 'Home page'],
  ['/book-ride', 'Book a ride'],
  ['/hire', 'Car by the hour'],
  ['/travel', 'Travel'],
  ['/move-a-load', 'Move a load'],
  ['/send-package', 'Send a package'],
]
const IDEAS = {
  title: 'Merry Christmas from EkiMove',
  body: 'Thank you for moving with us this year. Travel safe and enjoy every moment with the people you love. Ẹ ku ọdun!',
}

export default function AdminAnnouncementsPage() {
  const [reach, setReach] = useState(null)
  const [audience, setAudience] = useState('everyone')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [url, setUrl] = useState('/')
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null)

  useEffect(() => {
    apiRequest('/api/v1/admin/announcements/reach')
      .then(setReach)
      .catch((err) => setError(err.message || 'Could not load how many people this reaches.'))
  }, [])

  const target = reach?.audiences?.[audience]
  const ready = title.trim().length >= 3 && body.trim().length >= 5

  async function send() {
    setSending(true)
    setError('')
    try {
      const result = await apiRequest('/api/v1/admin/announcements', {
        method: 'POST', body: JSON.stringify({ audience, title: title.trim(), body: body.trim(), url }),
      })
      setDone(result)
      setTitle('')
      setBody('')
    } catch (err) {
      setError(err.message || 'Could not send the announcement.')
    } finally {
      setSending(false)
      setConfirming(false)
    }
  }

  return (
    <AdminShell
      title="Announcements"
      description="Send a phone notification to everyone, or to all passengers or drivers. It reaches people who turned on notifications in the app."
    >
      <div className="stack stack-lg" style={{ maxWidth: 640 }}>
        {error && <Alert tone="error">{error}</Alert>}
        {done && (
          <Alert tone="success">
            Sent to {done.people} {done.people === 1 ? 'person' : 'people'} ({done.phones} {done.phones === 1 ? 'phone' : 'phones'}).
          </Alert>
        )}
        {reach && !reach.push_enabled && (
          <Alert tone="warning">Phone notifications are switched off on the server, so announcements can’t be sent.</Alert>
        )}

        <div className="field">
          <span className="field-label">Send to</span>
          <div className="chip-row" role="radiogroup" aria-label="Send to">
            {AUDIENCES.map(([value, label]) => (
              <button key={value} type="button" className="pill" role="radio" aria-checked={audience === value}
                aria-pressed={audience === value} onClick={() => { setAudience(value); setConfirming(false) }}>
                {label}
              </button>
            ))}
          </div>
          {target && target.with_notifications === 0 && (
            <p className="field-hint">Nobody in this group has turned on notifications yet, so there’s no one to send to.</p>
          )}
          {target && target.with_notifications > 0 && (
            <p className="field-hint">
              {target.with_notifications} of {target.accounts} {target.accounts === 1 ? 'account has' : 'accounts have'} notifications on and will get this.
            </p>
          )}
        </div>

        <label className="field">
          <span className="field-label">Title</span>
          <input className="input" value={title} maxLength={60} placeholder={IDEAS.title}
            onChange={(e) => { setTitle(e.target.value); setConfirming(false) }} />
          <span className="field-hint">{title.length}/60</span>
        </label>

        <label className="field">
          <span className="field-label">Message</span>
          <textarea className="input" rows={4} value={body} maxLength={240} placeholder={IDEAS.body}
            onChange={(e) => { setBody(e.target.value); setConfirming(false) }} />
          <span className="field-hint">{body.length}/240. Phones show about the first 100 characters.</span>
        </label>

        <label className="field">
          <span className="field-label">Opens when tapped</span>
          <select className="input" value={url} onChange={(e) => setUrl(e.target.value)}>
            {LINKS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>

        {!title && !body && (
          <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }}
            onClick={() => { setTitle(IDEAS.title); setBody(IDEAS.body) }}>
            Use the Christmas greeting
          </button>
        )}

        {ready && (
          <div className="card" aria-label="Preview">
            <p className="small muted" style={{ margin: 0 }}>Preview</p>
            <p style={{ margin: '6px 0 2px', fontWeight: 800 }}>{title.trim()}</p>
            <p className="small" style={{ margin: 0 }}>{body.trim()}</p>
          </div>
        )}

        {!confirming ? (
          <button type="button" className="btn btn-primary"
            disabled={!ready || !reach?.push_enabled || !target?.with_notifications}
            onClick={() => setConfirming(true)}>
            <Send size={18} aria-hidden="true" /> Send announcement
          </button>
        ) : (
          <div className="card stack stack-sm">
            <p style={{ margin: 0, fontWeight: 700 }}>
              Send this to {target?.with_notifications ?? 0} {target?.with_notifications === 1 ? 'person' : 'people'} now? It can’t be taken back.
            </p>
            <div className="row">
              <button type="button" className="btn btn-primary" disabled={sending} onClick={send}>
                {sending ? 'Sending…' : 'Yes, send now'}
              </button>
              <button type="button" className="btn" disabled={sending} onClick={() => setConfirming(false)}>Not yet</button>
            </div>
          </div>
        )}
      </div>
    </AdminShell>
  )
}
