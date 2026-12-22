import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, Bus, CheckCircle2, Home, LocateFixed, Navigation, Phone } from 'lucide-react'
import AppShell from '../../layouts/AppShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import {
  driverCheckIn, driverDeclineRequest, driverOnMyWay, driverRequestMessage, driverSendOffer, driverTripStatus, getDriverRequests,
  getMyBusTrips, acceptHireOffer, declineHireOffer, getHireOffers, getHireMessages, sendHireMessage,
} from '../../services/travelService.js'
import RequestChat from '../../components/travel/RequestChat.jsx'
import { shareLocation } from '../../services/dispatchService.js'

const SEND_EVERY_MS = 15000

/** While the bus is on the road, send its location so students' families can follow it. */
function useShareBusLocation(onRoad) {
  const [state, setState] = useState('idle')
  useEffect(() => {
    if (!onRoad || !navigator.geolocation) return undefined
    let last = 0
    const watch = navigator.geolocation.watchPosition(
      (position) => {
        setState('on')
        if (Date.now() - last < SEND_EVERY_MS) return
        last = Date.now()
        shareLocation(position.coords.latitude, position.coords.longitude).catch(() => {})
      },
      () => setState('off'),
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 },
    )
    return () => navigator.geolocation.clearWatch(watch)
  }, [onRoad])
  return onRoad ? state : 'idle'
}
import { travelTime } from '../../utils/travel.js'
import { whenVisible } from '../../utils/whenVisible.js'

/** A private trip the driver collects at the passenger's home. */
function HomePickup({ passenger, tripOpen, onChanged }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function onMyWay() {
    setBusy(true)
    setError('')
    try {
      await driverOnMyWay(passenger.booking_id)
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not update.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="stack stack-sm home-pickup-card">
      <p className="small home-pickup-line"><Home size={15} aria-hidden="true" /> <span><strong>Home pickup:</strong> {passenger.pickup_address}</span></p>
      <Alert tone="error">{error}</Alert>
      <div className="row">
        {passenger.pickup_map_url && (
          <a className="btn btn-sm" href={passenger.pickup_map_url} target="_blank" rel="noreferrer">
            <Navigation size={16} aria-hidden="true" /> Directions
          </a>
        )}
        {passenger.phone && (
          <a className="btn btn-sm" href={`tel:${passenger.phone}`}><Phone size={16} aria-hidden="true" /> Call</a>
        )}
        {tripOpen && !passenger.checked_in && (passenger.driver_on_way_at ? (
          <span className="muted small">Passenger told you’re on the way.</span>
        ) : (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onMyWay}>I’m on my way</button>
        ))}
      </div>
      {!passenger.pickup_map_url && <p className="muted small">No map pin. Use the address and landmark, and call if you can’t find it.</p>}
    </div>
  )
}

function BusTrip({ trip, onChanged }) {
  const [code, setCode] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function board(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    try {
      const row = await driverCheckIn(trip.id, code)
      setNotice(`Boarded: ${row.traveller_names.join(', ')}`)
      setCode('')
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not check this ticket.')
    }
  }
  async function status(next) {
    setBusy(true)
    setError('')
    try {
      await driverTripStatus(trip.id, next)
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not update.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="card stack">
      <div><StatusBadge kind="departure" status={trip.status} /></div>
      <h2 className="travel-route">{trip.hire_hours ? `Car by the hour · ${trip.hire_hours} hour${trip.hire_hours === 1 ? '' : 's'}`
        : <>{trip.origin} <ArrowRight size={18} aria-label="to" /> {trip.destination}</>}</h2>
      <p className="muted small">{travelTime(trip.departs_at)}{trip.hire_hours ? ' · Pickup at the passenger’s pin (below)'
        : ` · Pickup: ${trip.pickup_spot}${trip.drop_off ? ` · Drop-off: ${trip.drop_off}` : ''}`}</p>
      {trip.hire_hours
        ? <p>Car by the hour for <strong>{trip.hire_hours} hour{trip.hire_hours === 1 ? '' : 's'}</strong>. Board the passenger with their ticket code, tap Start hire, and End hire when you finish. You’re paid after you end it.</p>
        : <p><strong>{trip.seats_checked_in}</strong> of <strong>{trip.seats_booked}</strong> booked seats have boarded.</p>}
      <Alert tone="error">{error}</Alert>
      <Alert tone="success">{notice}</Alert>
      {['open', 'closed', 'departed'].includes(trip.status) && (
        <form className="row" onSubmit={board} style={{ alignItems: 'flex-end' }}>
          <label className="field" style={{ flex: '1 1 180px' }}>
            <span className="field-label">Passenger’s ticket code</span>
            <input className="input" required minLength={4} maxLength={20} value={code} autoCapitalize="characters"
              onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="EKT…" />
          </label>
          <button type="submit" className="btn btn-primary">Board</button>
        </form>
      )}
      <ul className="manifest-list" aria-label="Passengers">
        {trip.passengers.map((p) => (
          <li key={p.booking_id} className={p.checked_in ? 'is-done' : ''}>
            <span>
              {p.checked_in && <CheckCircle2 size={16} aria-label="Boarded" />} {p.traveller_names.join(', ')}{p.trip_type === 'private' ? ' (private car)' : ''}
            </span>
            <span className="muted small">
              {p.fully_paid ? (p.checked_in ? 'Boarded' : 'Paid') : 'Balance not paid'}
            </span>
            {p.pickup_mode === 'home' && (
              <HomePickup passenger={p} tripOpen={['open', 'closed'].includes(trip.status)} onChanged={onChanged} />
            )}
            {p.dropoff_mode === 'home' && (
              <div className="stack stack-sm home-pickup-card">
                <p className="small home-pickup-line"><Home size={15} aria-hidden="true" /> <span><strong>Home drop-off:</strong> {p.dropoff_address}</span></p>
                <div className="row">
                  {p.dropoff_map_url && (
                    <a className="btn btn-sm" href={p.dropoff_map_url} target="_blank" rel="noreferrer">
                      <Navigation size={16} aria-hidden="true" /> Directions
                    </a>
                  )}
                  {p.phone && <a className="btn btn-sm" href={`tel:${p.phone}`}><Phone size={16} aria-hidden="true" /> Call</a>}
                </div>
              </div>
            )}
          </li>
        ))}
        {trip.passengers.length === 0 && <li className="muted">No confirmed passengers yet.</li>}
      </ul>
      <div className="row">
        {['open', 'closed'].includes(trip.status) && (
          <button type="button" className="btn" disabled={busy} onClick={() => status('departed')}>{trip.hire_hours ? 'Start hire' : 'We’ve left'}</button>
        )}
        {trip.status === 'departed' && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => status('completed')}>{trip.hire_hours ? 'End hire' : 'We’ve arrived'}</button>
        )}
      </div>
      {trip.hire_hours && trip.passengers.length > 0 && <HireChat departureId={trip.id} />}
    </article>
  )
}

/** The chat with the passenger of a paid car hire (opens once they've paid). */
function HireChat({ departureId }) {
  const [open, setOpen] = useState(false)
  const [chat, setChat] = useState(null)
  const [error, setError] = useState('')
  const load = useCallback(() => getHireMessages(departureId).then((c) => { setChat(c); setError('') })
    .catch((err) => setError(err.message || 'The chat isn’t available.')), [departureId])
  useEffect(() => {
    if (!open) return undefined
    load()
    const timer = window.setInterval(whenVisible(load), 10000)
    return () => window.clearInterval(timer)
  }, [open, load])
  return (
    <div className="stack stack-sm">
      <div>
        <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide chat' : 'Chat with the passenger'}
        </button>
      </div>
      {open && error && <p className="muted small">{error}</p>}
      {open && chat && (
        <RequestChat request={{ messages: chat.messages }} canSend={chat.open} note={false}
          onSend={async (body) => setChat(await sendHireMessage(departureId, body))} />
      )}
    </div>
  )
}

function nigeriaInput(hoursAhead) {
  // Rounded up to the next quarter hour, so the 15-minute time box accepts ordinary times.
  const quarter = 15 * 60 * 1000
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(Math.ceil((Date.now() + hoursAhead * 3600 * 1000) / quarter) * quarter))
  const get = (type) => parts.find((p) => p.type === type)?.value
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

const REQUEST_LABEL = { open: 'New request', offered: 'Offer sent', booked: 'Booked', declined: 'Declined', cancelled: 'Cancelled' }

/** A passenger asked this driver for a private trip: chat, then send an offer they can book and pay in the app. */
function PrivateRequestCard({ request, onChanged }) {
  const [offering, setOffering] = useState(false)
  const [form, setForm] = useState(() => ({
    when: '', price: request.offer?.price ? Number(request.offer.price) : '',
    pickup: request.offer?.pickup || '',
  }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const live = ['open', 'offered'].includes(request.status)
  async function offer(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await driverSendOffer(request.id, { departs_at: form.when, price: String(form.price), pickup: form.pickup.trim() })
      setOffering(false)
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not send the offer.')
    } finally {
      setBusy(false)
    }
  }
  async function decline() {
    setError('')
    try {
      await driverDeclineRequest(request.id)
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not decline.')
    }
  }
  return (
    <article className="card stack stack-sm">
      <div className="row row-between">
        <div>
          {request.kind === 'ride' && <span className="badge badge-green">Car ride in Ekiti</span>}
          <strong>{request.passenger.first_name}: {request.origin} to {request.destination}</strong>
          <p className="muted small">{request.seats} {request.seats > 1 ? 'people' : 'person'} · wants to leave {travelTime(request.wanted_at)}</p>
        </div>
        <span className={`status-chip ${request.status}`}>{REQUEST_LABEL[request.status]}</span>
      </div>
      {request.offer && <p className="small">Your offer: <strong>₦{Number(request.offer.price).toLocaleString('en-NG')}</strong> · {travelTime(request.offer.departs_at)}{request.offer.pickup ? ` · ${request.offer.pickup}` : ''}</p>}
      <RequestChat request={request} canSend={live} onSend={async (body) => { await driverRequestMessage(request.id, body); onChanged() }} />
      <Alert tone="error">{error}</Alert>
      {live && !offering && (
        <div className="row">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setOffering(true)}>{request.offer ? 'Change offer' : 'Send an offer'}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={decline}>Can’t take it</button>
        </div>
      )}
      {offering && (
        <form className="stack stack-sm offer-box" onSubmit={offer}>
          <label className="field"><span className="field-label">Date and time (Nigerian time)</span>
            <input className="input" type="datetime-local" required min={nigeriaInput(request.kind === 'ride' ? 1 : 3)} step={900} value={form.when}
              onChange={(e) => setForm((f) => ({ ...f, when: e.target.value }))} /></label>
          <label className="field"><span className="field-label">Price for the whole car (₦)</span>
            <input className="input" type="number" min="1" step="500" required value={form.price}
              onChange={(e) => setForm((f) => ({ ...f, price: e.target.value }))} />
            <span className="field-hint">The passenger pays this in the app. EkiMove’s 10% comes off it, like any trip.</span></label>
          <label className="field"><span className="field-label">Where you’ll pick them up</span>
            <input className="input" maxLength={160} value={form.pickup} placeholder="e.g. Their gate on Ajilosun Street"
              onChange={(e) => setForm((f) => ({ ...f, pickup: e.target.value }))} /></label>
          <div className="row">
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Sending…' : 'Send offer'}</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOffering(false)}>Cancel</button>
          </div>
        </form>
      )}
    </article>
  )
}

function PrivateRequests() {
  const [rows, setRows] = useState(null)
  const load = useCallback(() => getDriverRequests().then(setRows).catch(() => {}), [])
  useEffect(() => {
    let live = true
    getDriverRequests().then((r) => live && setRows(r)).catch(() => {})
    const timer = window.setInterval(whenVisible(() => getDriverRequests().then((r) => live && setRows(r)).catch(() => {})), 15000)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [])
  const shown = (rows || []).filter((r) => r.status !== 'cancelled' && r.status !== 'declined').slice(0, 10)
  if (shown.length === 0) return null
  return (
    <section className="stack" aria-labelledby="req-title">
      <h2 id="req-title" className="section-title">Private trip requests</h2>
      {shown.map((r) => <PrivateRequestCard key={r.id} request={r} onChanged={load} />)}
    </section>
  )
}

/** Car-by-the-hour requests waiting for this driver: accept or decline before the time runs out. */
function HireOffers({ onChanged }) {
  const [offers, setOffers] = useState([])
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const load = useCallback(() => getHireOffers().then(setOffers).catch(() => {}), [])
  useEffect(() => {
    load()
    const poll = window.setInterval(whenVisible(load), 15000)
    const clock = window.setInterval(() => setNow(Date.now()), 1000)
    return () => { window.clearInterval(poll); window.clearInterval(clock) }
  }, [load])
  async function answer(id, accept) {
    setBusy(id)
    setError('')
    try {
      await (accept ? acceptHireOffer(id) : declineHireOffer(id))
      await load()
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not answer this hire.')
      load()
    } finally {
      setBusy(null)
    }
  }
  if (offers.length === 0) return error ? <Alert tone="error">{error}</Alert> : null
  return (
    <section className="stack" aria-labelledby="hire-offers-title">
      <h2 id="hire-offers-title" className="section-title">Car hire requests</h2>
      <Alert tone="error">{error}</Alert>
      {offers.map((o) => {
        const left = Math.max(0, Math.round((new Date(o.offer_expires_at) - now) / 1000))
        return (
          <article key={o.departure_id} className="card stack stack-sm hire-offer">
            <p className="list-item-title">{o.hours} hours · {travelTime(o.starts_at)}</p>
            <p className="small">Pickup: {o.pickup_address || 'Pinned on the map'}
              {o.pickup_map_url && <> · <a href={o.pickup_map_url} target="_blank" rel="noreferrer">Open map</a></>}</p>
            <p className="small">{o.passengers} {o.passengers === 1 ? 'person' : 'people'}
              {o.notes ? ` · ${o.notes.replace("Passenger's plan: ", 'Plan: ')}` : ''}</p>
            <p className="small"><strong>Hire price: ₦{Number(o.pay).toLocaleString('en-NG')}</strong>
              {' · The passenger pays EkiMove with Paystack once you accept'}</p>
            <p className="muted small">Answer within {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}, or it goes to the next driver.</p>
            <div className="row">
              <button type="button" className="btn btn-primary" disabled={busy === o.departure_id || left === 0}
                onClick={() => answer(o.departure_id, true)}>Accept</button>
              <button type="button" className="btn" disabled={busy === o.departure_id || left === 0}
                onClick={() => answer(o.departure_id, false)}>Decline</button>
            </div>
          </article>
        )
      })}
    </section>
  )
}

export default function DriverTravelPage() {
  const [trips, setTrips] = useState({ loaded: false, list: [] })
  const [error, setError] = useState('')
  const load = useCallback(() => getMyBusTrips().then((list) => setTrips({ loaded: true, list }))
    .catch((err) => setError(err.message || 'Could not load your travel trips.')), [])
  useEffect(() => {
    let active = true
    getMyBusTrips().then((list) => active && setTrips({ loaded: true, list }))
      .catch((err) => active && setError(err.message || 'Could not load your travel trips.'))
    return () => {
      active = false
    }
  }, [])

  // Share location on the road, and while driving to a home pickup so the passenger can follow the car.
  const onRoad = trips.list.some((t) => t.status === 'departed'
    || (['open', 'closed'].includes(t.status) && t.passengers.some((p) => p.driver_on_way_at && !p.checked_in)))
  const sharing = useShareBusLocation(onRoad)

  return (
    <AppShell title="Travel trips" description="Your travel departures. Board each passenger with their ticket code.">
      <div className="stack">
        <Alert tone="error">{error}</Alert>
        {sharing === 'on' && (
          <p className="instant-status is-paid"><LocateFixed size={18} aria-hidden="true" /> Sharing your location with your passengers and their families. Keep this page open until you arrive.</p>
        )}
        {sharing === 'off' && (
          <Alert tone="warning">Turn on location for EkiMove so families can follow the trip.</Alert>
        )}
        <HireOffers onChanged={load} />
        {trips.loaded && trips.list.length === 0 && (
          <div className="card empty">
            <span className="empty-icon"><Bus size={28} aria-hidden="true" /></span>
            <p className="muted">No travel trips are assigned to you yet. The EkiMove team will add you to a departure.</p>
          </div>
        )}
        <PrivateRequests />
        {trips.list.map((t) => <BusTrip key={t.id} trip={t} onChanged={load} />)}
      </div>
    </AppShell>
  )
}
