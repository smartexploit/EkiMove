import { useEffect, useState } from 'react'
import { Motorbike } from 'lucide-react'
import Alert from '../ui/Alert.jsx'
import { getAdminSettings, saveAdminSettings } from '../../services/accountService.js'

/** Super-admin control for the motorcycle second-passenger rule. */
export default function BookingRulesCard() {
  const [rules, setRules] = useState(null)
  const [enabled, setEnabled] = useState(true)
  const [requireId, setRequireId] = useState(false)
  const [requireContact, setRequireContact] = useState(true)
  const [lead, setLead] = useState('20')
  const [delivery, setDelivery] = useState({ enabled: true, medium: '200', large: '300' })
  const [fee, setFee] = useState('')
  const [extraCap, setExtraCap] = useState('30')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    getAdminSettings()
      .then((data) => {
        if (!active) return
        setRules(data)
        setEnabled(data.motorcycle_second_passenger_enabled)
        setRequireId(Boolean(data.require_verified_passengers))
        setRequireContact(data.require_contact_verification !== false)
        setLead(String(data.schedule_lead_minutes || 20))
        if (data.delivery) {
          setDelivery({ enabled: data.delivery.enabled, medium: String(data.delivery.medium_extra),
            large: String(data.delivery.large_extra) })
        }
        setFee(String(data.motorcycle_second_passenger_fee))
        setExtraCap(String(data.fare_adjustment_max_percent ?? 30))
      })
      .catch((err) => active && setError(err.message || 'Could not load booking rules.'))
    return () => {
      active = false
    }
  }, [])

  async function save(event) {
    event.preventDefault()
    const amount = Number(fee)
    if (!Number.isInteger(amount) || amount < 0) return setError('Enter the extra charge in whole naira.')
    const leadMinutes = Number(lead)
    if (!Number.isInteger(leadMinutes) || leadMinutes < 5 || leadMinutes > 120) {
      return setError('Start looking for drivers 5 to 120 minutes before a booked pickup.')
    }
    const cap = Number(extraCap)
    if (!Number.isInteger(cap) || cap < 0 || cap > 100) return setError('Set the extra-charge limit from 0 to 100%.')
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const data = await saveAdminSettings({
        motorcycle_second_passenger_enabled: enabled,
        motorcycle_second_passenger_fee: amount,
        require_verified_passengers: requireId,
        require_contact_verification: requireContact,
        schedule_lead_minutes: leadMinutes,
        delivery_enabled: delivery.enabled,
        delivery_medium_extra: Number(delivery.medium || 0),
        delivery_large_extra: Number(delivery.large || 0),
        fare_adjustment_max_percent: cap,
      })
      setRules(data)
      setNotice('Saved. New bookings use these rules straight away.')
    } catch (err) {
      setError(err.message || 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card stack" onSubmit={save} aria-labelledby="rules-title">
      <div className="row" style={{ gap: 10, flexWrap: 'nowrap' }}>
        <span className="instant-icon" aria-hidden="true"><Motorbike size={20} /></span>
        <div>
          <h2 id="rules-title" className="section-title">Booking rules</h2>
          <p className="muted small">Cars carry up to 4 passengers. A motorcycle carries 1.</p>
        </div>
      </div>
      <Alert tone="error">{error}</Alert>
      <Alert tone="success">{notice}</Alert>
      {rules && (
        <>
          <label className="check-row">
            <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
            Allow a second passenger on motorcycles
          </label>
          <label className="field">
            <span className="field-label">Extra charge for the second passenger (₦)</span>
            <input className="input" inputMode="numeric" value={fee} disabled={!enabled}
              onChange={(event) => setFee(event.target.value.replace(/[^\d]/g, ''))} />
            <span className="field-hint">
              Used on every motorcycle route, unless that route's own “extra passenger” amount is set
              above ₦0, which then applies instead.
            </span>
          </label>
          <label className="check-row">
            <input type="checkbox" checked={delivery.enabled}
              onChange={(event) => setDelivery((d) => ({ ...d, enabled: event.target.checked }))} />
            Package deliveries are on
          </label>
          <div className="date-row">
            <label className="field">
              <span className="field-label">Medium package extra (₦)</span>
              <input className="input" inputMode="numeric" value={delivery.medium} disabled={!delivery.enabled}
                onChange={(event) => setDelivery((d) => ({ ...d, medium: event.target.value.replace(/[^\d]/g, '').slice(0, 5) }))} />
            </label>
            <label className="field">
              <span className="field-label">Large package extra (₦)</span>
              <input className="input" inputMode="numeric" value={delivery.large} disabled={!delivery.enabled}
                onChange={(event) => setDelivery((d) => ({ ...d, large: event.target.value.replace(/[^\d]/g, '').slice(0, 5) }))} />
            </label>
          </div>
          <span className="field-hint" style={{ marginTop: -8 }}>
            Added to the route’s motorcycle fare (small and medium) or car fare (large).
          </span>
          <label className="field">
            <span className="field-label">Rides booked for later: start finding a driver (minutes before pickup)</span>
            <input className="input" inputMode="numeric" value={lead}
              onChange={(event) => setLead(event.target.value.replace(/[^\d]/g, '').slice(0, 3))} />
          </label>
          <label className="field">
            <span className="field-label">Most a driver can ask as an extra charge (% of the fare)</span>
            <input className="input" inputMode="numeric" value={extraCap}
              onChange={(event) => setExtraCap(event.target.value.replace(/[^\d]/g, '').slice(0, 3))} />
            <span className="field-hint">
              For an extra stop, a new destination, heavy luggage, a long wait or a very bad road. The passenger
              must accept it and pays in the app. Set 0 to switch extra charges off.
            </span>
          </label>
          <label className="check-row">
            <input type="checkbox" checked={requireId} onChange={(event) => setRequireId(event.target.checked)} />
            Passengers must verify their ID before booking
          </label>
          <label className="check-row">
            <input type="checkbox" checked={requireContact} onChange={(event) => setRequireContact(event.target.checked)} />
            <span>
              Everyone confirms their phone number or email with a code
              <span className="field-hint" style={{ display: 'block' }}>
                {rules.sms_configured || rules.email_configured
                  ? `Codes are on (${[rules.sms_configured && 'text messages', rules.email_configured && 'email'].filter(Boolean).join(' and ')}). Untick this if the provider has a problem.`
                  : 'Codes switch on once text messages or email are set up on the server.'}
              </span>
            </span>
          </label>
          <div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Saving…' : 'Save booking rules'}
            </button>
          </div>
        </>
      )}
    </form>
  )
}
