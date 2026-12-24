import { useCallback, useEffect, useMemo, useState } from 'react'
import { Clock, Phone } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'

import Alert from '../../components/ui/Alert.jsx'
import AppShell from '../../layouts/AppShell.jsx'
import PlaceField from '../../components/travel/PlaceField.jsx'
import RequestChat from '../../components/travel/RequestChat.jsx'
import { getStoredUser } from '../../services/authService.js'
import {
  addHireTime, bookHire, getHireMessages, getHireOptions, getMyHires, getMyTickets, quoteHire, sendHireMessage,
  verifyTicketPayment,
} from '../../services/travelService.js'
import { formatNaira } from '../../utils/format.js'
import { MessageDriver, TicketCard } from './TravelPage.jsx'

const naira = (value) => formatNaira(value, { decimals: 0 })
const ADO_EKITI = { latitude: 7.6233, longitude: 5.2214 }

/** The earliest start, in Nigerian time, as a datetime-local value. */
function localMin(hours) {
  // Rounded up to the next quarter hour: a 15-minute time box counts its steps from this value,
  // so an odd minute here would make ordinary times like 10:00 invalid.
  const quarter = 15 * 60 * 1000
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(Math.ceil((Date.now() + hours * 3600 * 1000 + quarter) / quarter) * quarter))
  const get = (type) => parts.find((p) => p.type === type)?.value
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

const STATUS = {
  searching: ['Finding your driver… You’ll pay once a driver accepts.', 'info'],
  offered: ['Waiting for a driver to accept. You’ll pay once they do.', 'info'],
  accepted: ['Confirmed. Your driver is booked. You can call or chat with them below.', 'success'],
  no_driver: ['No driver could take this hire. Nothing was charged. Please try another time.', 'warning'],
  cancelled: ['Cancelled', 'warning'],
  done: ['Finished', 'success'],
}

/** More hours on a confirmed hire, before it ends. The extra shows on the ticket as the amount to pay. */
function AddTime({ ticket, rate, onAdded }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ended = ['completed', 'cancelled'].includes(ticket.departure?.status)
  if (ticket.hire?.status !== 'accepted' || ended || !['paid', 'reserved', 'awaiting_payment'].includes(ticket.status)) return null
  async function add(hours) {
    setBusy(true)
    setError('')
    try {
      await addHireTime(ticket.id, hours)
      onAdded()
    } catch (err) {
      setError(err.message || 'Could not add time.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="card stack stack-sm">
      <p className="small"><strong>Need more time?</strong> Add hours at {naira(rate)} an hour, then pay the extra here.</p>
      <Alert tone="error">{error}</Alert>
      <div className="row">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => add(1)}>Add 1 hour</button>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => add(2)}>Add 2 hours</button>
      </div>
    </div>
  )
}

/** After paying: the driver's name, car and number, and a chat in the app. */
function DriverContact({ hire }) {
  const [chat, setChat] = useState(null)
  const [open, setOpen] = useState(false)
  const load = useCallback(() => getHireMessages(hire.departure_id).then(setChat).catch(() => {}), [hire.departure_id])
  useEffect(() => {
    if (!open) return undefined
    load()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') load() }, 10000)
    return () => window.clearInterval(timer)
  }, [open, load])
  const d = hire.driver
  return (
    <div className="card stack stack-sm" aria-label="Your driver">
      <p className="small"><strong>Your driver: {d.name}</strong>{d.vehicle ? ` · ${d.vehicle}` : ''}{d.plate ? ` · ${d.plate}` : ''}</p>
      <div className="row">
        {d.phone && <a className="btn btn-sm" href={`tel:${d.phone}`}><Phone size={16} aria-hidden="true" /> Call {d.name.split(' ')[0]}</a>}
        <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide chat' : `Chat with ${d.name.split(' ')[0]}`}
        </button>
      </div>
      {open && chat && (
        <RequestChat request={{ messages: chat.messages }} canSend={chat.open} note={false}
          onSend={async (body) => setChat(await sendHireMessage(hire.departure_id, body))} />
      )}
    </div>
  )
}

function HireStatus({ hire, ticket }) {
  const unpaid = ticket?.status === 'awaiting_payment'
  const extraDue = hire.status === 'accepted' && ticket?.status === 'reserved' && Number(ticket?.due_now) > 0
  const [text, tone] = extraDue
    ? [`Pay the extra ${naira(ticket.due_now)} for the time you added, using the details below.`, 'warning']
    : hire.status === 'accepted' && unpaid
    ? ['A driver has accepted. Pay with Paystack below to confirm your hire.', 'warning']
    : STATUS[hire.status] || ['', 'info']
  return text ? <Alert tone={tone}>{text}</Alert> : null
}

export default function HirePage() {
  const user = getStoredUser()
  const [options, setOptions] = useState(null)
  // Atọ́nà's "Book 3 hours" button can pre-fill ?hours=3&start=2026-12-26T10:00.
  const [hours, setHours] = useState(() => {
    const asked = Number(new URLSearchParams(window.location.search).get('hours'))
    return [1, 2, 3, 4, 6, 10].includes(asked) ? asked : 3
  })
  const [when, setWhen] = useState(() => {
    const asked = new URLSearchParams(window.location.search).get('start') || ''
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(asked) ? asked : ''
  })
  const [address, setAddress] = useState('')
  const [pin, setPin] = useState(null)
  const [passengers, setPassengers] = useState(1)
  const [notes, setNotes] = useState('')
  const [email, setEmail] = useState(user?.email || '')
  const [price, setPrice] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [hires, setHires] = useState([])
  const [payment, setPayment] = useState(null)
  const [rides, setRides] = useState([])
  const [notice, setNotice] = useState('')
  const [searchParams] = useSearchParams()
  const returned = Number(searchParams.get('paid')) || 0

  const load = useCallback(() => Promise.all([getMyHires(), getMyTickets()])
    .then(([mine, tickets]) => {
      setHires(mine)
      setPayment(tickets.payment)
      // Car rides agreed with a driver in the chat (below) are booked as tickets too.
      setRides(tickets.bookings.filter((t) => t.departure?.local_ride && ['awaiting_payment', 'reserved', 'paid'].includes(t.status)))
    }).catch(() => {}), [])
  useEffect(() => {
    getHireOptions().then(setOptions).catch(() => setOptions({ enabled: false }))
    load()
  }, [load])
  // Back from Paystack (?paid=…): check the payment now.
  useEffect(() => {
    if (!returned) return
    verifyTicketPayment(returned)
      .then((r) => setNotice(Number(r.credited) > 0 ? 'Payment received. Your hire is confirmed.'
        : 'We haven’t received the payment yet. If you paid, it will show here within a few minutes.'))
      .catch(() => setNotice('We couldn’t check the payment just now. If you paid, it will show here soon.'))
      .finally(load)
  }, [returned, load])
  const waiting = hires.some((h) => ['searching', 'offered'].includes(h.hire?.status))
  useEffect(() => {
    if (!waiting) return undefined
    const timer = window.setInterval(load, 15000)
    return () => window.clearInterval(timer)
  }, [waiting, load])

  useEffect(() => {
    if (!pin) return undefined
    let live = true
    quoteHire({ hours, pickup_latitude: pin.latitude, pickup_longitude: pin.longitude })
      .then((q) => { if (live) { setPrice(q); setError('') } })
      .catch((err) => { if (live) { setPrice(null); setError(err.message || 'Could not price that pickup.') } })
    return () => { live = false }
  }, [hours, pin])

  const durations = useMemo(() => options?.durations || [1, 2, 3, 4, 6, 10], [options])

  async function submit(event) {
    event.preventDefault()
    if (!pin) { setError('Drop your pickup pin on the map first.'); return }
    setBusy(true)
    setError('')
    try {
      await bookHire({
        hours, starts_at: when, pickup_latitude: pin.latitude, pickup_longitude: pin.longitude,
        pickup_address: address.trim() || null, passengers: Number(passengers), notes: notes.trim() || null,
        email: email.trim() || null,
      })
      setWhen(''); setNotes(''); setPin(null); setAddress(''); setPrice(null)
      await load()
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (err) {
      setError(err.message || 'Could not book the car.')
    } finally {
      setBusy(false)
    }
  }

  const current = hires.filter((h) => !['cancelled', 'done', 'no_driver'].includes(h.hire?.status) && h.status !== 'cancelled')
  const past = hires.filter((h) => !current.includes(h)).slice(0, 5)

  return (
    <AppShell title="Car by the hour"
      description="A car and a verified EkiMove driver for as long as you need, anywhere in Ekiti: errands, events, visits, office runs. One price, paid in the app. EkiMove holds your money until the hire ends.">
      <div className="stack stack-lg">
      <Alert tone="success">{notice}</Alert>

      {current.length > 0 && (
        <section className="stack" aria-labelledby="my-hires-title">
          <h2 id="my-hires-title" className="section-title">Your hires</h2>
          {current.map((h) => (
            <div key={h.id} className="stack stack-sm">
              <HireStatus hire={h.hire} ticket={h} />
              <TicketCard ticket={h} payment={payment} onChanged={load} />
              {h.hire?.driver && <DriverContact hire={h.hire} />}
              <AddTime ticket={h} rate={options?.hourly_rate} onAdded={load} />
            </div>
          ))}
        </section>
      )}

      {rides.length > 0 && (
        <section className="stack" aria-labelledby="my-rides-title">
          <h2 id="my-rides-title" className="section-title">Your car rides</h2>
          {rides.map((t) => <TicketCard key={t.id} ticket={t} payment={payment} onChanged={load} />)}
        </section>
      )}

      {options && !options.enabled && (
        <Alert tone="info">Car by the hour isn’t available right now. Please check back soon, or call EkiMove.</Alert>
      )}

      {options?.enabled && (
        <form className="card stack" onSubmit={submit} aria-labelledby="hire-title">
          <h2 id="hire-title" className="section-title title-with-icon"><Clock size={20} aria-hidden="true" /> Book a car</h2>
          <p className="muted small">{naira(options.hourly_rate)} an hour, with about {options.km_per_hour} km of driving
            included each hour. A full day ({options.full_day_hours} hours) costs {options.full_day_charged_hours} hours.
            Pickups outside Ado-Ekiti have a small pickup charge.</p>

          <fieldset className="choice-list">
            <legend className="choice-legend">How long do you need the car?</legend>
            <div className="hire-hours" role="group">
              {durations.map((h) => (
                <button key={h} type="button" className="pill" aria-pressed={hours === h} onClick={() => setHours(h)}>
                  {h === options.full_day_hours ? 'Full day' : h === 1 ? '1 hour' : `${h} hours`}
                </button>
              ))}
            </div>
          </fieldset>

          <label className="field"><span className="field-label">When should the driver pick you up? (Nigerian time)</span>
            <input className="input" type="datetime-local" required step={900} min={localMin(options.min_notice_hours)}
              value={when} onChange={(e) => setWhen(e.target.value)} />
            <span className="field-hint">At least {options.min_notice_hours} hours from now.</span></label>

          <PlaceField label="Address or landmark" placeholder="e.g. 12 Ajilosun Street, blue gate"
            address={address} onAddress={setAddress} pin={pin} onPin={setPin} center={ADO_EKITI} end="pickup" allowHere />

          <label className="field"><span className="field-label">How many people?</span>
            <select className="select" value={passengers} onChange={(e) => setPassengers(e.target.value)}>
              {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
            </select></label>

          <label className="field"><span className="field-label">Your plan <span className="muted">(optional)</span></span>
            <textarea className="input" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Church, then the market, then back home" /></label>

          <label className="field"><span className="field-label">Email for your ticket</span>
            <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>

          {price && (
            <dl className="door-quote">
              <div><dt>{hours === options.full_day_hours ? 'Full day' : hours === 1 ? '1 hour' : `${hours} hours`}</dt><dd>{naira(price.hire_price)}</dd></div>
              {Number(price.pickup_fee) > 0 && <div><dt>Pickup outside Ado-Ekiti</dt><dd>{naira(price.pickup_fee)}</dd></div>}
              <div className="door-total"><dt>Total</dt><dd>{naira(price.total)}</dd></div>
            </dl>
          )}
          <p className="muted small">Book now and pay later: the app sends your hire to a free driver, who has
            {' '}{options.accept_minutes} minutes to accept. Once a driver accepts, you pay with Paystack (card, transfer
            or USSD) and can call or chat with them. Cancel up to {options.refund_cutoff_hours} hours before the start
            for a full refund.</p>
          <Alert tone="error">{error}</Alert>
          <button type="submit" className="btn btn-primary btn-block" disabled={busy || !price}>
            {busy ? 'Booking…' : price ? `Book for ${naira(price.total)} (pay later)` : 'Drop your pickup pin to see the price'}
          </button>
        </form>
      )}

      <MessageDriver kind="ride" user={user} company={null} onBooked={() => { load(); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />

      {past.length > 0 && (
        <section className="stack" aria-labelledby="past-hires-title">
          <h2 id="past-hires-title" className="section-title">Past hires</h2>
          {past.map((h) => (
            <div key={h.id} className="stack stack-sm">
              <HireStatus hire={h.hire} ticket={h} />
              <TicketCard ticket={h} payment={payment} onChanged={load} />
            </div>
          ))}
        </section>
      )}
      </div>
    </AppShell>
  )
}
