import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Bus, RefreshCw, Route } from 'lucide-react'
import AppShell from '../../layouts/AppShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import SOSButton from '../../components/SOSButton.jsx'
import ProfileStrip from '../../components/ProfileStrip.jsx'
import { TRIPS_CHANGED_EVENT } from '../../services/dispatchService.js'
import RateTrip from '../../components/trips/RateTrip.jsx'
import TripChat from '../../components/trips/TripChat.jsx'
import PassengerWhereabouts from '../../components/trips/PassengerWhereabouts.jsx'
import ExtraChargeRequest from '../../components/trips/ExtraChargeRequest.jsx'
import CallButton from '../../components/calls/CallButton.jsx'
import { formatPickupTime } from '../../utils/schedule.js'
import { BadgeCheck, Star } from 'lucide-react'
import { apiRequest } from '../../services/authService.js'
import { formatNaira, formatShortDate } from '../../utils/format.js'
import { vehicleLabel } from '../../utils/vehicles.js'
import { whenVisible } from '../../utils/whenVisible.js'
import { getMyBusTrips } from '../../services/travelService.js'

/** Bus drivers on student-travel departures get a way to their passenger lists. */
function BusTripsCard() {
  const [count, setCount] = useState(0)
  useEffect(() => {
    let active = true
    getMyBusTrips().then((list) => active && setCount(list.length)).catch(() => {})
    return () => {
      active = false
    }
  }, [])
  if (!count) return null
  return (
    <Link className="card row row-between" to="/driver/travel" style={{ textDecoration: 'none', color: 'inherit' }}>
      <span className="row" style={{ gap: 10 }}><Bus size={22} aria-hidden="true" /> <strong>Travel trips</strong></span>
      <span className="muted small">{count} departure{count === 1 ? '' : 's'} · Open passenger list</span>
    </Link>
  )
}

const nextStatus = {
  assigned: 'driver_arriving',
  driver_arriving: 'in_progress',
  in_progress: 'completed',
}

const actionLabels = {
  assigned: 'Confirm arrival',
  driver_arriving: 'Start trip',
  in_progress: 'Complete trip',
}

const statusLabels = {
  assigned: 'Assigned',
  driver_arriving: 'Arrived at pickup',
  in_progress: 'Trip in progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
  incident_review: 'Incident under review',
}

const STEPS = [
  ['assigned', 'Confirm arrival at pickup'],
  ['driver_arriving', 'Start trip'],
  ['in_progress', 'Complete trip'],
]

const DELIVERY_STEPS = {
  assigned: 'Confirm arrival at pickup',
  driver_arriving: 'Collect the package',
  in_progress: 'Hand over with the code',
}

const ACTIVE = new Set(['assigned', 'driver_arriving', 'in_progress', 'incident_review'])

function CurrentTrip({ ride, busy, onAdvance, onChanged }) {
  const stepIndex = STEPS.findIndex(([key]) => key === ride.status)
  const [pin, setPin] = useState('')
  const [code, setCode] = useState('')
  const delivery = ride.delivery
  const needsCode = delivery?.code_required && ride.status === 'in_progress'

  return (
    <section className="card card-lg stack" aria-labelledby={`trip-${ride.id}`}>
      <div className="row row-between">
        <h2 id={`trip-${ride.id}`} className="card-title">
          {delivery ? 'Delivery' : 'Trip'} #{ride.id}
        </h2>
        <StatusBadge status={ride.status} kind="driverTrip" />
      </div>

      <div className="route">
        <div className="route-rail" aria-hidden="true">
          <span className="route-dot" />
          <span className="route-line" />
          <span className="route-end" />
        </div>
        <div>
          <p className="route-label">Pickup</p>
          <p className="route-value">{ride.origin_text}</p>
        </div>
        <div>
          <p className="route-label">Destination</p>
          <p className="route-value">{ride.destination_text}</p>
        </div>
      </div>

      {ride.passenger_name && (
        <p className="row small" style={{ gap: 8 }}>
          <strong>Passenger: {ride.passenger_name}</strong>
          {ride.passenger_verified && (
            <span className="badge badge-green"><BadgeCheck size={14} aria-hidden="true" /> ID verified</span>
          )}
          {ride.passenger_rating?.average && (
            <span className="muted"><Star size={13} aria-hidden="true" /> {ride.passenger_rating.average}</span>
          )}
        </p>
      )}
      {ride.pickup_note && ['assigned', 'driver_arriving'].includes(ride.status) && (
        <p className="pickup-note small"><strong>Pickup note:</strong> {ride.pickup_note}</p>
      )}
      {ride.load_description && (
        <p className="small"><strong>{delivery ? 'Package' : 'Load'}:</strong> {ride.load_description}</p>
      )}
      {delivery && (
        <div className="delivery-box small">
          <p>
            <strong>{delivery.size ? `${delivery.size[0].toUpperCase()}${delivery.size.slice(1)} package` : 'Package'}</strong>
            {delivery.fragile && <span className="badge badge-gold" style={{ marginLeft: 8 }}>Fragile</span>}
          </p>
          <p>Recipient: <strong>{delivery.recipient_name}</strong> ·{' '}
            <a className="text-link" href={`tel:${delivery.recipient_phone}`}>{delivery.recipient_phone}</a></p>
          {delivery.notes && <p>Directions: {delivery.notes}</p>}
          <p className="muted">Collect it with the sender’s pickup PIN. Hand it over only when the recipient gives you their
            4-digit delivery code.</p>
        </div>
      )}
      {ride.scheduled_for && ['assigned', 'driver_arriving'].includes(ride.status) && (
        <p className="small"><strong>Booked pickup time:</strong> {formatPickupTime(ride.scheduled_for)}</p>
      )}

      <dl className="kv">
        <div><dt>Vehicle</dt><dd>{vehicleLabel(ride.vehicle_type)}</dd></div>
        {!delivery && <div><dt>Passengers</dt><dd>{ride.passenger_count}</dd></div>}
        <div><dt>Agreed fare</dt><dd>{formatNaira(ride.agreed_fare, { decimals: 0 })}</dd></div>
        {ride.earning && (
          <div>
            <dt>You earn</dt>
            <dd style={{ color: 'var(--green-800)' }}>
              {formatNaira(ride.earning.earning, { decimals: 0 })}
              <span className="muted small" style={{ fontWeight: 600 }}>
                {' '}after {formatNaira(ride.earning.commission, { decimals: 0 })} commission
              </span>
            </dd>
          </div>
        )}
      </dl>

      {stepIndex !== -1 && (
        <ol className="steps" aria-label="Trip steps">
          {STEPS.map(([key, label], index) => (
            <li
              key={key}
              className={index < stepIndex ? 'is-done' : index === stepIndex ? 'is-current' : ''}
              aria-current={index === stepIndex ? 'step' : undefined}
            >
              <span className="step-num" aria-hidden="true">{index + 1}</span>
              {delivery ? DELIVERY_STEPS[key] : label}
            </li>
          ))}
        </ol>
      )}

      <PassengerWhereabouts ride={ride} />

      {ride.status === 'driver_arriving' && ride.pin_required && (
        <label className="field pin-entry">
          <span className="field-label">Passenger's 4-digit pickup PIN</span>
          <input className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={4}
            value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
            placeholder="Ask the passenger" aria-describedby={`pin-hint-${ride.id}`} />
          <span className="field-hint" id={`pin-hint-${ride.id}`}>
            Only start once the passenger is with you and gives you this PIN from their app.
          </span>
        </label>
      )}

      {needsCode && (
        <label className="field pin-entry">
          <span className="field-label">Recipient's 4-digit delivery code</span>
          <input className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={4}
            value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
            placeholder="Ask the recipient" aria-describedby={`code-hint-${ride.id}`} />
          <span className="field-hint" id={`code-hint-${ride.id}`}>
            Recipient can’t find the code? Message Support before leaving the package.
          </span>
        </label>
      )}

      <div className="row">
        {nextStatus[ride.status] && (
          <button
            type="button"
            className="btn btn-accent btn-lg"
            style={{ flexGrow: 1 }}
            onClick={() => onAdvance(ride, pin, code)}
            disabled={busy !== null || (ride.status === 'driver_arriving' && ride.pin_required && pin.length !== 4)
              || (needsCode && code.length !== 4)}
          >
            {busy === ride.id ? 'Updating…' : delivery
              ? { assigned: 'Confirm arrival', driver_arriving: 'Collect package', in_progress: 'Hand over package' }[ride.status]
              : actionLabels[ride.status]}
          </button>
        )}
        <SOSButton rideId={ride.id} rideStatus={ride.status} />
      </div>
      {['assigned', 'driver_arriving', 'in_progress'].includes(ride.status) && (
        <div className="trip-contact">
          <CallButton rideId={ride.id} other="passenger" name={ride.passenger_name} />
          <TripChat rideId={ride.id} who="driver" unread={ride.chat_unread || 0} />
        </div>
      )}
      {['driver_arriving', 'in_progress'].includes(ride.status) && (
        <ExtraChargeRequest ride={ride} onChanged={onChanged} />
      )}
    </section>
  )
}

export default function DriverTripsPage() {
  const [rides, setRides] = useState([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [busyRide, setBusyRide] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const beforePickup = rides.some((ride) => ['assigned', 'driver_arriving'].includes(ride.status)
    || ride.fare_adjustment?.status === 'requested')

  // Load trips, then keep checking for new assignments every 15 seconds.
  useEffect(() => {
    let cancelled = false

    async function fetchRides() {
      try {
        const data = await apiRequest('/api/v1/driver/rides')
        if (!cancelled) {
          setRides(Array.isArray(data) ? data : [])
          setError('')
        }
      } catch (err) {
        if (!cancelled) setError(err.message || 'Unable to load your assigned trips.')
      } finally {
        if (!cancelled) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    }

    fetchRides()
    // Faster while the driver is heading to a passenger who shares their location.
    const intervalId = window.setInterval(whenVisible(fetchRides), beforePickup ? 8000 : 15000)
    // Reload at once when the driver accepts an offer.
    window.addEventListener(TRIPS_CHANGED_EVENT, fetchRides)
    return () => {
      cancelled = true
      window.clearInterval(intervalId)
      window.removeEventListener(TRIPS_CHANGED_EVENT, fetchRides)
    }
  }, [refreshKey, beforePickup])

  function refresh() {
    setRefreshing(true)
    setRefreshKey((value) => value + 1)
  }

  async function advanceRide(ride, pin, code) {
    const status = nextStatus[ride.status]
    if (!status) return

    setBusyRide(ride.id)
    setError('')
    setNotice('')

    try {
      const result = await apiRequest(`/api/v1/driver/rides/${ride.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(status === 'in_progress' ? { status, pickup_pin: pin }
          : status === 'completed' && ride.delivery?.code_required ? { status, delivery_code: code } : { status }),
      })
      setNotice(result?.message ? `Trip #${ride.id}: ${result.message}` : `Trip #${ride.id} updated: ${statusLabels[status]}.`)
      refresh()
    } catch (err) {
      setError(err.message || 'Unable to update trip status.')
    } finally {
      setBusyRide(null)
    }
  }

  const activeTrips = rides.filter((ride) => ACTIVE.has(ride.status))
  const pastTrips = rides.filter((ride) => !ACTIVE.has(ride.status))

  return (
    <AppShell
      title="My trips"
      description="New assignments appear here automatically."
      actions={
        <button type="button" className="btn btn-sm" onClick={refresh} disabled={refreshing}>
          <RefreshCw size={16} aria-hidden="true" /> {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      }
    >
      <div className="stack">
        <ProfileStrip />
        <BusTripsCard />
        <Alert tone="error">{error}</Alert>
        <Alert tone="success">{notice}</Alert>

        {loading ? (
          <div className="loading-block" role="status">
            <span className="spinner" aria-hidden="true" /> Loading your trips…
          </div>
        ) : rides.length === 0 ? (
          <div className="card empty">
            <span className="empty-icon"><Route size={28} aria-hidden="true" /></span>
            <h2>No trips yet</h2>
            <p className="muted" style={{ maxWidth: 420 }}>
              Make sure you're online. New assignments will show up here.
            </p>
            <Link className="btn btn-primary" to="/driver/status">
              Check my status
            </Link>
          </div>
        ) : (
          <div className="two-col">
            <div className="stack">
              {activeTrips.length > 0 ? (
                activeTrips.map((ride) => (
                  <CurrentTrip key={ride.id} ride={ride} busy={busyRide} onAdvance={advanceRide} onChanged={refresh} />
                ))
              ) : (
                <div className="card stack stack-sm">
                  <h2 className="section-title">No trip in progress</h2>
                  <p className="muted small">Stay online to receive your next assignment.</p>
                </div>
              )}
            </div>

            <section className="stack stack-sm" aria-labelledby="past-trips">
              <h2 id="past-trips" className="section-title" style={{ padding: '0 4px' }}>
                Earlier trips
              </h2>
              {pastTrips.length === 0 ? (
                <p className="card muted small">Completed trips will show here.</p>
              ) : (
                <ul className="list-card" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                  {pastTrips.map((ride) => (
                    <li className="list-item" key={ride.id}>
                      <div className="list-item-main">
                        <p className="list-item-title">
                          {ride.origin_text} → {ride.destination_text}
                        </p>
                        <p className="list-item-meta">
                          Trip #{ride.id} · {formatShortDate(ride.completed_at || ride.created_at)} ·{' '}
                          {ride.earning?.credited
                            ? `You earned ${formatNaira(ride.earning.earning, { decimals: 0 })}`
                            : formatNaira(ride.agreed_fare, { decimals: 0 })}
                        </p>
                        {['completed', 'cancelled'].includes(ride.status) && (
                          <p className="list-item-meta">
                            <Link className="text-link" to={`/receipts/${ride.id}`}>Receipt</Link>
                          </p>
                        )}
                        {ride.status === 'completed' && (
                          <RateTrip rideId={ride.id} existing={ride.my_rating} who="passenger" />
                        )}
                      </div>
                      <StatusBadge status={ride.status} kind="driverTrip" />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
    </AppShell>
  )
}
