import { MapPin, Navigation } from 'lucide-react'

function directions(point) {
  return `https://www.google.com/maps/dir/?api=1&destination=${point.latitude},${point.longitude}&travelmode=driving`
}

function ago(iso) {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  return `${Math.round(seconds / 60)} min ago`
}

function distance(metres) {
  return metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : `${Math.round(metres)} m`
}

/** For the driver before pickup: where the passenger is now, and directions there or to the pickup point. */
export default function PassengerWhereabouts({ ride }) {
  if (!['assigned', 'driver_arriving'].includes(ride.status)) return null
  const live = ride.passenger_location
  const pickup = ride.pickup_point

  return (
    <div className="whereabouts stack stack-sm">
      <p className="row small" style={{ gap: 6, margin: 0, fontWeight: 700 }}>
        <MapPin size={16} aria-hidden="true" />
        {live ? 'Passenger’s live location' : 'Passenger location not shared'}
      </p>
      {live ? (
        <p className="small" style={{ margin: 0 }}>
          Updated {ago(live.updated_at)}
          {live.from_pickup_m != null && <> · {distance(live.from_pickup_m)} from the pickup point</>}
          {live.accuracy_m ? <> · accurate to {distance(live.accuracy_m)}</> : null}
        </p>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>Go to the pickup point, or call the passenger.</p>
      )}
      {live?.moved_away && (
        <p className="small whereabouts-warn" style={{ margin: 0 }}>
          The passenger has moved away from the pickup point. Head to their live location or call them.
        </p>
      )}
      <div className="row" style={{ gap: 8 }}>
        {live && (
          <a className="btn btn-primary btn-sm" href={directions(live)} target="_blank" rel="noreferrer">
            <Navigation size={15} aria-hidden="true" /> Navigate to passenger
          </a>
        )}
        {pickup && (
          <a className="btn btn-sm" href={directions(pickup)} target="_blank" rel="noreferrer">
            <Navigation size={15} aria-hidden="true" /> Navigate to pickup
          </a>
        )}
      </div>
    </div>
  )
}
