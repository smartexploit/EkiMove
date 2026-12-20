import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, Bus, CheckCircle2, Home, LocateFixed, Navigation, Phone } from 'lucide-react'
import AppShell from '../../layouts/AppShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import { driverCheckIn, driverOnMyWay, driverTripStatus, getMyBusTrips } from '../../services/travelService.js'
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
      <h2 className="travel-route">{trip.origin} <ArrowRight size={18} aria-label="to" /> {trip.destination}</h2>
      <p className="muted small">{travelTime(trip.departs_at)} · Pickup: {trip.pickup_spot}{trip.drop_off ? ` · Drop-off: ${trip.drop_off}` : ''}</p>
      <p><strong>{trip.seats_checked_in}</strong> of <strong>{trip.seats_booked}</strong> booked seats have boarded.</p>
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
          <button type="button" className="btn" disabled={busy} onClick={() => status('departed')}>We’ve left</button>
        )}
        {trip.status === 'departed' && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => status('completed')}>We’ve arrived</button>
        )}
      </div>
    </article>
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
        {trips.loaded && trips.list.length === 0 && (
          <div className="card empty">
            <span className="empty-icon"><Bus size={28} aria-hidden="true" /></span>
            <p className="muted">No travel trips are assigned to you yet. The EkiMove team will add you to a departure.</p>
          </div>
        )}
        {trips.list.map((t) => <BusTrip key={t.id} trip={t} onChanged={load} />)}
      </div>
    </AppShell>
  )
}
