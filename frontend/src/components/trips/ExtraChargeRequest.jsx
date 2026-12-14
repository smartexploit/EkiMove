import { useState } from 'react'
import Alert from '../ui/Alert.jsx'
import { apiRequest } from '../../services/authService.js'
import { formatNaira } from '../../utils/format.js'

/** The driver's side of an extra charge: one request per trip, for a listed reason, up to the cap. */
export default function ExtraChargeRequest({ ride, onChanged }) {
  const options = ride.fare_adjustment_options
  const adjustment = ride.fare_adjustment
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const url = `/api/v1/driver/rides/${ride.id}/fare-adjustment`

  async function send(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await apiRequest(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, amount: Number(amount), note: note.trim() || null }),
      })
      setOpen(false)
      onChanged?.()
    } catch (err) {
      setError(err.message || 'Could not send the request.')
    } finally {
      setBusy(false)
    }
  }

  async function withdraw() {
    setBusy(true)
    setError('')
    try {
      await apiRequest(url, { method: 'DELETE' })
      onChanged?.()
    } catch (err) {
      setError(err.message || 'Could not withdraw the request.')
    } finally {
      setBusy(false)
    }
  }

  if (adjustment) {
    const value = formatNaira(adjustment.amount, { decimals: 0 })
    const text = {
      requested: `You asked for ${value} extra (${adjustment.reason_label}). Waiting for the passenger.`,
      accepted: `The passenger accepted ${value} extra. You’re credited once they pay in the app.`,
      paid: `Extra ${value} paid. It’s added to your earnings.`,
      declined: `The passenger declined the ${value} extra. The agreed fare stands.`,
    }[adjustment.status]
    return (
      <div className="extra-charge stack stack-sm">
        <p className="small" style={{ margin: 0 }}>{text}</p>
        {adjustment.status === 'requested' && (
          <div className="row">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={withdraw}>Withdraw request</button>
          </div>
        )}
        <Alert tone="error">{error}</Alert>
      </div>
    )
  }
  if (!options?.enabled || Number(options.max_amount) < 50) return null

  if (!open) {
    return (
      <div className="row">
        <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>Ask for an extra charge</button>
      </div>
    )
  }

  const max = Number(options.max_amount)
  const valid = reason && Number(amount) >= 50 && Number(amount) <= max
  return (
    <form className="extra-charge stack stack-sm" onSubmit={send}>
      <p className="small" style={{ margin: 0 }}>
        Only if the trip changed. The passenger must accept, and pays in the app. One request per trip,
        up to {formatNaira(max, { decimals: 0 })}.
      </p>
      <label className="field" htmlFor={`extra-reason-${ride.id}`}>
        <span className="field-label">Reason</span>
        <select id={`extra-reason-${ride.id}`} className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">Choose a reason</option>
          {options.reasons.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>
      </label>
      <label className="field" htmlFor={`extra-amount-${ride.id}`}>
        <span className="field-label">Amount (₦50 – {formatNaira(max, { decimals: 0 })})</span>
        <input id={`extra-amount-${ride.id}`} className="input" inputMode="numeric" value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/\D/g, '').slice(0, 7))} placeholder="e.g. 300" />
      </label>
      <label className="field" htmlFor={`extra-note-${ride.id}`}>
        <span className="field-label">Short note (optional)</span>
        <input id={`extra-note-${ride.id}`} className="input" maxLength={300} value={note}
          onChange={(e) => setNote(e.target.value)} placeholder="e.g. Stop at the pharmacy on Ajilosun" />
      </label>
      <div className="row" style={{ gap: 8 }}>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !valid}>Send to passenger</button>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <Alert tone="error">{error}</Alert>
    </form>
  )
}
