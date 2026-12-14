import { useState } from 'react'
import { MessageSquareText } from 'lucide-react'
import Alert from '../ui/Alert.jsx'
import { apiRequest } from '../../services/authService.js'

/** The passenger's pickup note: shown on the live ride, editable until pickup. */
export default function PickupNote({ requestId, note, editable, onSaved }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(note || '')
  // What this screen last saved; until then, what the server sent.
  const [saved, setSaved] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const shown = saved ?? note ?? ''

  async function save(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = await apiRequest(`/api/v1/ride-requests/${requestId}/pickup-note`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: text.trim() || null }),
      })
      setSaved(result.pickup_note || '')
      setEditing(false)
      onSaved?.()
    } catch (err) {
      setError(err.message || 'Could not save the note.')
    } finally {
      setBusy(false)
    }
  }

  if (!editable && !shown) return null

  if (editing) {
    return (
      <form className="pickup-note stack stack-sm" onSubmit={save}>
        <label className="field" htmlFor={`pickup-note-${requestId}`}>
          <span className="field-label">How will your driver find you?</span>
          <input id={`pickup-note-${requestId}`} className="input" maxLength={200} value={text} autoFocus
            onChange={(event) => setText(event.target.value)}
            placeholder="e.g. Beside the blue gate, opposite the filling station" />
        </label>
        <div className="row" style={{ gap: 8 }}>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
            {busy ? 'Saving…' : 'Save note'}
          </button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
        </div>
        <Alert tone="error">{error}</Alert>
      </form>
    )
  }

  return (
    <div className="pickup-note row" style={{ gap: 8, flexWrap: 'nowrap', alignItems: 'flex-start' }}>
      <MessageSquareText size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
      <p className="small" style={{ margin: 0, flex: 1 }}>
        {shown ? <><strong>Pickup note:</strong> {shown}</> : 'Add a note so your driver finds you faster.'}
      </p>
      {editable && (
        <button type="button" className="btn btn-sm" onClick={() => { setText(shown || ''); setEditing(true) }}>
          {shown ? 'Edit' : 'Add note'}
        </button>
      )}
    </div>
  )
}
