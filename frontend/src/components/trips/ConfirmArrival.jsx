import { useState } from 'react'
import Alert from '../ui/Alert.jsx'
import { apiRequest } from '../../services/authService.js'

/** "Did you reach your drop-off?" after a trip. Yes pays the driver; No holds it for EkiMove to check. */
export default function ConfirmArrival({ rideId, destination, onAnswered }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [saying, setSaying] = useState(false)
  const [note, setNote] = useState('')

  async function answer(arrived) {
    setBusy(true)
    setError('')
    try {
      const result = await apiRequest(`/api/v1/rides/${rideId}/arrival`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(arrived ? { arrived } : { arrived, note: note.trim() || null }),
      })
      setDone(result.message)
      onAnswered?.(arrived)
    } catch (err) {
      setError(err.message || 'Could not save your answer.')
    } finally {
      setBusy(false)
    }
  }

  if (done) return <Alert tone="success">{done}</Alert>

  return (
    <div className="card card-outline stack stack-sm" style={{ padding: 14, marginTop: 10, width: '100%', boxSizing: 'border-box' }}>
      <p style={{ fontWeight: 700, margin: 0 }}>Did you reach {destination || 'your drop-off'}?</p>
      {!saying ? (
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => answer(true)}>
            Yes, I arrived
          </button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setSaying(true)}>
            No, I didn&rsquo;t
          </button>
        </div>
      ) : (
        <div className="stack stack-sm">
          <label className="field" htmlFor={`arrival-note-${rideId}`}>
            <span className="field-label">What happened? (optional)</span>
            <input id={`arrival-note-${rideId}`} className="input" maxLength={500} value={note}
              onChange={(event) => setNote(event.target.value)} placeholder="e.g. The driver dropped me halfway" />
          </label>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn btn-danger-outline btn-sm" disabled={busy} onClick={() => answer(false)}>
              Report it
            </button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setSaying(false)}>Back</button>
          </div>
        </div>
      )}
      <Alert tone="error">{error}</Alert>
    </div>
  )
}
