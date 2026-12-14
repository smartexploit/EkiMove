import { useState } from 'react'
import Alert from '../ui/Alert.jsx'
import { apiRequest } from '../../services/authService.js'
import { formatNaira } from '../../utils/format.js'

/** The passenger's side of an extra charge: accept or decline, then pay it into their account number. */
export default function ExtraChargeAnswer({ rideId, adjustment, onAnswered }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  if (!adjustment) return null
  const amount = formatNaira(adjustment.amount, { decimals: 0 })

  async function answer(accept) {
    setBusy(true)
    setError('')
    try {
      await apiRequest(`/api/v1/rides/${rideId}/fare-adjustment/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accept }),
      })
      onAnswered?.()
    } catch (err) {
      setError(err.message || 'Could not save your answer.')
    } finally {
      setBusy(false)
    }
  }

  async function copy(number) {
    try {
      await navigator.clipboard.writeText(number)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="extra-charge stack stack-sm">
      {adjustment.status === 'requested' && (
        <>
          <p style={{ fontWeight: 700, margin: 0 }}>Your driver asks for {amount} extra</p>
          <p className="small" style={{ margin: 0 }}>
            Reason: {adjustment.reason_label}{adjustment.note ? ` — ${adjustment.note}` : ''}
          </p>
          <p className="small muted" style={{ margin: 0 }}>
            If you decline, the trip continues at the agreed fare. Don&rsquo;t pay the driver cash for it.
          </p>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => answer(true)}>
              Accept {amount}
            </button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => answer(false)}>Decline</button>
          </div>
        </>
      )}
      {adjustment.status === 'accepted' && (
        <>
          <p style={{ fontWeight: 700, margin: 0 }}>Pay the {amount} extra</p>
          {adjustment.pay_to ? (
            <>
              <p className="small" style={{ margin: 0 }}>
                Transfer exactly {amount} to your EkiMove account. It is confirmed automatically.
              </p>
              <p className="small" style={{ margin: 0 }}>
                <strong>{adjustment.pay_to.account_number}</strong> · {adjustment.pay_to.bank_name}
                <br />{adjustment.pay_to.account_name}
              </p>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn btn-sm" onClick={() => copy(adjustment.pay_to.account_number)}>
                  {copied ? 'Copied' : 'Copy account number'}
                </button>
              </div>
            </>
          ) : (
            <p className="small" style={{ margin: 0 }}>
              Get your EkiMove account number on the Payments page, then transfer exactly {amount}.
            </p>
          )}
        </>
      )}
      {adjustment.status === 'paid' && <p className="small" style={{ margin: 0 }}>Extra {amount} paid. Thank you.</p>}
      {adjustment.status === 'declined' && (
        <p className="small" style={{ margin: 0 }}>You declined the {amount} extra. The agreed fare stands.</p>
      )}
      <Alert tone="error">{error}</Alert>
    </div>
  )
}
