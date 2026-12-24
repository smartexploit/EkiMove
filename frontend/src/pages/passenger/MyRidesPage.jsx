import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus, RefreshCw, Route } from 'lucide-react'
import AppShell from '../../layouts/AppShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import { vehicleLabel } from '../../utils/vehicles.js'
import { getMyTickets } from '../../services/travelService.js'
import SOSButton from '../../components/SOSButton.jsx'
import CancelRide from '../../components/CancelRide.jsx'
import TripTracker from '../../components/trips/TripTracker.jsx'
import RateTrip from '../../components/trips/RateTrip.jsx'
import ConfirmArrival from '../../components/trips/ConfirmArrival.jsx'
import ShareMyLocation from '../../components/trips/ShareMyLocation.jsx'
import PickupNote from '../../components/trips/PickupNote.jsx'
import ExtraChargeAnswer from '../../components/trips/ExtraChargeAnswer.jsx'
import TripChat from '../../components/trips/TripChat.jsx'
import CallButton from '../../components/calls/CallButton.jsx'
import DeliveryCode from '../../components/trips/DeliveryCode.jsx'
import { formatPickupTime } from '../../utils/schedule.js'
import { getProfile } from '../../services/accountService.js'
import { apiRequest } from '../../services/authService.js'
import { formatNaira, formatShortDate, initials } from '../../utils/format.js'
import {
  PROGRESS_STEPS,
  isActiveRide,
  progressIndex,
  rideStatus,
} from '../../utils/rides.js'

function LiveRide({ ride, onChanged, emergencyContact }) {
  const status = rideStatus(ride)
  const step = progressIndex(status)

  return (
    <section className="live-card" id={`ride-${ride.id}`} aria-labelledby={`ride-${ride.id}-title`}>
      <div className="row row-between">
        <StatusBadge status={status} />
        <span className="small" style={{ color: 'var(--green-200)' }}>
          Request #{ride.id}
        </span>
      </div>

      <div>
        <h2 id={`ride-${ride.id}-title`} style={{ fontSize: 24, fontWeight: 800 }}>
          {ride.origin_text} → {ride.destination_text}
        </h2>
        <p className="small" style={{ marginTop: 4, color: 'var(--green-200)' }}>
          {ride.delivery
            ? `${ride.delivery.size ? `${ride.delivery.size[0].toUpperCase()}${ride.delivery.size.slice(1)} package` : 'Package'} by ${vehicleLabel(ride.vehicle_type).toLowerCase()}`
            : `${vehicleLabel(ride.vehicle_type)} · ${ride.passenger_count} ${ride.passenger_count === 1 ? 'passenger' : 'passengers'}`} ·{' '}
          {ride.status === 'quote_requested' ? 'Price to be agreed' : formatNaira(ride.amount_to_pay ?? ride.quoted_fare)}
          {Number(ride.discount_amount) > 0 && ` (${formatNaira(ride.discount_amount, { decimals: 0 })} promo off)`}
        </p>
        {ride.scheduled_for && (
          <p className="small" style={{ marginTop: 4, fontWeight: 800 }}>
            Pickup {formatPickupTime(ride.scheduled_for)}
          </p>
        )}
      </div>

      {ride.delivery && (
        <p className="small" style={{ color: 'var(--green-200)' }}>
          Package to {ride.delivery.recipient_name}: {ride.load_description}{ride.delivery.fragile ? ' (fragile)' : ''}
        </p>
      )}
      {ride.delivery && <DeliveryCode ride={ride} />}

      {ride.service_type === 'haulage' && (
        <p className="small" style={{ color: 'var(--green-200)' }}>
          Load: {ride.load_description}
        </p>
      )}

      {['quote_requested', 'quoted'].includes(status) ? (
        <p className="small">
          {status === 'quoted'
            ? 'Your quote is ready. '
            : "We're agreeing a price with you in chat. "}
          <Link className="text-link-light" to="/move-a-load">
            {status === 'quoted' ? 'Review and accept it' : 'See your load booking'}
          </Link>
        </p>
      ) : status !== 'incident_review' && (
        <ol className="progress" aria-label="Ride progress">
          {PROGRESS_STEPS.map(([key, label], index) => (
            <li
              key={key}
              className={`${index <= step ? 'is-done' : ''} ${index === step ? 'is-current' : ''}`.trim()}
              aria-current={index === step ? 'step' : undefined}
            >
              {label}
            </li>
          ))}
        </ol>
      )}

      {ride.assigned_ride_id ? (
        <div className="driver-chip">
          <span className="avatar" aria-hidden="true">{initials(ride.driver_name)}</span>
          <div style={{ minWidth: 0 }}>
            <p style={{ fontWeight: 800 }}>
              {ride.driver_name ? `${ride.driver_name} · verified driver` : 'Verified driver'}
            </p>
            <p className="small" style={{ color: 'var(--green-200)', marginTop: 2 }}>
              {ride.vehicle_name || vehicleLabel(ride.vehicle_type)}
              {ride.vehicle_plate ? (
                <>
                  {' · Plate '}
                  <span className="plate">{ride.vehicle_plate}</span>
                </>
              ) : null}
            </p>
          </div>
        </div>
      ) : ['quote_requested', 'quoted'].includes(status) ? null : (
        <p className="small" style={{ color: 'var(--green-200)' }}>
          {ride.dispatch_status === 'scheduled'
            ? 'Booked. We’ll start finding your driver shortly before pickup and notify you.'
            : ride.dispatch_status === 'offering'
            ? 'Offering your trip to a nearby verified driver…'
            : ride.dispatch_status === 'manual'
              ? 'Our team is finding you a driver. You can also cancel for free.'
              : 'Looking for a free verified driver near you…'}{' '}
          This page updates on its own.
        </p>
      )}

      {!['quote_requested', 'quoted'].includes(status) && (
        <PickupNote requestId={ride.id} note={ride.pickup_note}
          editable={!ride.ride_status || ['assigned', 'driver_arriving'].includes(ride.ride_status)} />
      )}

      {ride.assigned_ride_id && (
        <div className="row">
          {ride.payment_status === 'confirmed' ? (
            <StatusBadge status="confirmed" kind="payment" />
          ) : (
            <Link className="btn" to={`/payments?rideId=${ride.assigned_ride_id}`}>
              Pay for ride
            </Link>
          )}
          <SOSButton rideId={ride.assigned_ride_id} rideStatus={ride.ride_status} />
        </div>
      )}

      {ride.assigned_ride_id && ['assigned', 'driver_arriving', 'in_progress'].includes(ride.ride_status) && (
        <>
          {['assigned', 'driver_arriving'].includes(ride.ride_status) && (
            <ShareMyLocation rideId={ride.assigned_ride_id} />
          )}
          {ride.fare_adjustment && ride.fare_adjustment.status !== 'paid' && (
            <ExtraChargeAnswer rideId={ride.assigned_ride_id} adjustment={ride.fare_adjustment} onAnswered={onChanged} />
          )}
          <div className="trip-contact">
            <CallButton rideId={ride.assigned_ride_id} other="driver" name={ride.driver_name} />
            <TripChat rideId={ride.assigned_ride_id} who="passenger" unread={ride.chat_unread || 0} />
          </div>
          <TripTracker rideId={ride.assigned_ride_id} emergencyContact={emergencyContact} />
        </>
      )}

      <CancelRide requestId={ride.id} status={status} onCancelled={onChanged} />
    </section>
  )
}

const BOOKING_STATUS = {
  awaiting_payment: 'Waiting for payment', reserved: 'Deposit paid', paid: 'Paid', boarded: 'On board',
  completed: 'Completed', cancelled: 'Cancelled', expired: 'Not paid in time',
}

/** Car hires, car rides agreed with a driver, and travel tickets, each linking to its own page. */
function BookedTrips() {
  const [items, setItems] = useState([])
  useEffect(() => {
    getMyTickets().then((data) => setItems(data.bookings.slice(0, 8))).catch(() => {})
  }, [])
  if (items.length === 0) return null
  return (
    <section className="stack stack-sm" aria-labelledby="booked-trips">
      <h2 id="booked-trips" className="section-title" style={{ padding: '0 4px' }}>Car hires and booked trips</h2>
      <ul className="list-card" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
        {items.map((t) => {
          const dep = t.departure
          const local = dep.hire_hours || dep.local_ride
          const waiting = dep.hire_hours && dep.hire_status !== 'accepted' && t.status === 'awaiting_payment'
          return (
            <li key={t.id}>
              <Link className="list-item" to={local ? '/hire' : '/travel'} style={{ color: 'inherit', textDecoration: 'none' }}>
                <div className="list-item-main">
                  <p className="list-item-title">
                    {dep.hire_hours ? `Car by the hour · ${dep.hire_hours} hour${dep.hire_hours === 1 ? '' : 's'}`
                      : dep.local_ride ? `Car ride: ${dep.origin} to ${dep.destination}` : `${dep.origin} to ${dep.destination}`}
                  </p>
                  <p className="list-item-meta">
                    {new Intl.DateTimeFormat('en-NG', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(dep.departs_at))}
                    {' · '}{waiting ? 'Finding your driver' : BOOKING_STATUS[t.status] || t.status}
                  </p>
                </div>
                <span aria-hidden="true">›</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export default function MyRidesPage() {
  const [rides, setRides] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [emergencyContact, setEmergencyContact] = useState(null)

  useEffect(() => {
    let active = true
    getProfile().then((me) => active && setEmergencyContact(me.emergency_contact)).catch(() => {})
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true

    // Check every 10 seconds while a trip is open, else once a minute, and
    // never while the app is in the background.
    let hasOpenTrip = false
    let ticks = 0
    async function fetchRides() {
      try {
        const data = await apiRequest('/api/v1/ride-requests/my-rides')
        if (active) {
          const list = Array.isArray(data) ? data : []
          hasOpenTrip = list.some(isActiveRide)
          setRides(list)
          setError('')
        }
      } catch (err) {
        if (active) {
          setError(err.message || 'Unable to load your rides.')
        }
      } finally {
        if (active) setLoading(false)
      }
    }

    fetchRides()
    const intervalId = window.setInterval(() => {
      ticks += 1
      if (document.visibilityState !== 'visible') return
      if (hasOpenTrip || ticks % 6 === 0) fetchRides()
    }, 10000)

    return () => {
      active = false
      window.clearInterval(intervalId)
    }
  }, [refreshKey])

  const activeRides = rides.filter(isActiveRide)
  const pastRides = rides.filter((ride) => !isActiveRide(ride))

  return (
    <AppShell
      title="My rides"
      description="Live rides update every 10 seconds while this page is open."
      actions={
        <>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setRefreshKey((value) => value + 1)}
          >
            <RefreshCw size={16} aria-hidden="true" /> Refresh
          </button>
          <Link className="btn btn-primary btn-sm" to="/book-ride">
            <Plus size={16} aria-hidden="true" /> New ride
          </Link>
        </>
      }
    >
      {loading && (
        <div className="loading-block" role="status">
          <span className="spinner" aria-hidden="true" /> Loading your rides…
        </div>
      )}

      {!loading && error && (
        <Alert tone="error">
          {error}{' '}
          <button
            type="button"
            className="btn btn-sm"
            style={{ marginLeft: 8 }}
            onClick={() => setRefreshKey((value) => value + 1)}
          >
            Try again
          </button>
        </Alert>
      )}

      {!loading && !error && rides.length === 0 && (
        <div className="card empty">
          <span className="empty-icon"><Route size={28} aria-hidden="true" /></span>
          <h2>No rides yet</h2>
          <p className="muted">Your ride requests will appear here.</p>
          <Link className="btn btn-accent" to="/book-ride">
            Book your first ride
          </Link>
        </div>
      )}

      {!loading && <BookedTrips />}
      {!loading && rides.length > 0 && (
        <div className="two-col">
          <div className="stack">
            {activeRides.length > 0 ? (
              activeRides.map((ride) => (
                <LiveRide
                  key={ride.id}
                  ride={ride}
                  emergencyContact={emergencyContact}
                  onChanged={() => setRefreshKey((value) => value + 1)}
                />
              ))
            ) : (
              <div className="card stack stack-sm">
                <h2 className="section-title">No ride in progress</h2>
                <p className="muted small">Ready for your next trip?</p>
                <div>
                  <Link className="btn btn-accent btn-sm" to="/book-ride">
                    Book a ride
                  </Link>
                </div>
              </div>
            )}
          </div>

          <section className="stack stack-sm" aria-labelledby="past-rides">
            <h2 id="past-rides" className="section-title" style={{ padding: '0 4px' }}>
              Earlier rides
            </h2>
            {pastRides.length === 0 ? (
              <p className="card muted small">Completed and cancelled rides will show here.</p>
            ) : (
              <ul className="list-card" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                {pastRides.map((ride) => (
                  <li className="list-item" key={ride.id}>
                    <div className="list-item-main">
                      <p className="list-item-title">
                        {ride.origin_text} → {ride.destination_text}
                      </p>
                      <p className="list-item-meta">
                        {vehicleLabel(ride.vehicle_type)} · {formatShortDate(ride.created_at)} ·{' '}
                        {formatNaira(ride.amount_to_pay ?? ride.quoted_fare, { decimals: 0 })}
                      </p>
                      {ride.refund_status && (
                        <p className="list-item-meta">
                          {ride.refund_status === 'paid' ? 'Refunded' : 'Refund on the way'}:{' '}
                          {formatNaira(ride.refund_amount, { decimals: 0 })}
                          {Number(ride.cancellation_fee) > 0 &&
                            ` · fee ${formatNaira(ride.cancellation_fee, { decimals: 0 })}`}
                        </p>
                      )}
                      {ride.assigned_ride_id && ['completed', 'cancelled'].includes(ride.ride_status) && (
                        <p className="list-item-meta">
                          <Link className="text-link" to={`/receipts/${ride.assigned_ride_id}`}>Receipt</Link>
                        </p>
                      )}
                      {ride.origin_place_id && ride.destination_place_id && ride.service_type !== 'haulage' && (
                        <p className="list-item-meta">
                          <Link className="text-link" to={`/book-ride?area=${ride.service_area_id || ''}&from=${ride.origin_place_id}&to=${ride.destination_place_id}&vehicle=${ride.vehicle_type}&passengers=${ride.passenger_count}`}>
                            Ride again
                          </Link>
                        </p>
                      )}
                      {ride.assigned_ride_id && ride.ride_status === 'completed' && ride.ask_arrival && (
                        <ConfirmArrival rideId={ride.assigned_ride_id} destination={ride.destination_text} />
                      )}
                      {ride.assigned_ride_id && ride.ride_status === 'completed' && (
                        <RateTrip rideId={ride.assigned_ride_id} existing={ride.my_rating} who="driver" />
                      )}
                    </div>
                    <StatusBadge status={rideStatus(ride)} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </AppShell>
  )
}
