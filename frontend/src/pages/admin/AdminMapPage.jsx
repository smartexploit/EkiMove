import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import AdminShell from '../../layouts/AdminShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import LazyMap from '../../components/map/LazyMap.jsx'
import { getLiveMap } from '../../services/tripService.js'
import { markDelivered } from '../../services/deliveryService.js'
import { formatDateTime } from '../../utils/format.js'
import { whenVisible } from '../../utils/whenVisible.js'

const REFRESH_MS = 15000
const STATE = {
  free: ['Free', 'driver'],
  offered: ['Offered a trip', 'driver-offered'],
  on_trip: ['On a trip', 'driver-busy'],
}

export default function AdminMapPage() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')

  const load = useCallback(() => getLiveMap()
    .then((result) => {
      setData(result)
      setError('')
    })
    .catch((err) => setError(err.message || 'Could not load the map.')), [])

  useEffect(() => {
    let active = true
    Promise.resolve().then(() => active && load())
    const timer = window.setInterval(whenVisible(load), REFRESH_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [load])

  const markers = useMemo(() => {
    if (!data) return []
    const list = data.drivers
      .filter((d) => d.latitude != null)
      .map((d) => ({
        id: `d${d.driver_id}`,
        kind: d.location_stale ? 'driver-stale' : STATE[d.state][1],
        latitude: d.latitude,
        longitude: d.longitude,
        label: d.name.split(' ').map((p) => p[0]).join('').slice(0, 2),
        popup: `${d.name} · ${d.phone}\n${d.plates.join(', ')}\n${STATE[d.state][0]}${d.location_stale ? ' · location over 5 min old' : ''}`,
      }))
    data.trips.forEach((t) => {
      if (t.pickup) list.push({ id: `p${t.ride_id}`, kind: 'pickup', ...t.pickup, popup: `Trip #${t.ride_id} pickup: ${t.pickup.name}` })
    })
    ;(data.buses || []).forEach((bus) => {
      if (bus.location) {
        list.push({ id: `bus${bus.departure_id}`, kind: bus.location.stale ? 'driver-stale' : 'driver-busy',
          latitude: bus.location.latitude, longitude: bus.location.longitude, label: 'BUS',
          popup: `Student bus ${bus.route}\n${bus.driver_name || ''} ${bus.plate_number || ''}\n${bus.seats_booked} students` })
      }
    })
    return list
  }, [data])

  const located = data?.drivers.filter((d) => d.latitude != null).length || 0

  async function finish(trip) {
    const reason = window.prompt(`Why is trip #${trip.ride_id} being marked delivered? (kept in the log)`)
    if (!reason || reason.trim().length < 3) return
    try {
      await markDelivered(trip.ride_id, reason.trim())
      load()
    } catch (err) {
      setError(err.message || 'Could not mark it delivered.')
    }
  }

  return (
    <AdminShell
      title="Live map"
      description="Online drivers and live trips. Updates every 10 seconds."
      actions={
        <button type="button" className="btn btn-sm" onClick={load}>
          <RefreshCw size={16} aria-hidden="true" /> Refresh
        </button>
      }
    >
      <div className="stack">
        <Alert tone="error">{error}</Alert>
        {data && (
          <>
            <div className="stat-grid">
              <div className="stat"><p className="stat-label">Drivers online</p><p className="stat-value">{data.drivers.length}</p>
                <p className="stat-note">{located} sharing location</p></div>
              <div className="stat"><p className="stat-label">Free</p><p className="stat-value">{data.drivers.filter((d) => d.state === 'free').length}</p></div>
              <div className="stat"><p className="stat-label">On a trip</p><p className="stat-value">{data.drivers.filter((d) => d.state === 'on_trip').length}</p></div>
              <div className="stat"><p className="stat-label">Live trips</p><p className="stat-value">{data.trips.length}</p></div>
            </div>
            <div className="map-legend small" aria-hidden="true">
              <span><i className="map-pin map-pin-driver" /> Free</span>
              <span><i className="map-pin map-pin-offered" /> Offered</span>
              <span><i className="map-pin map-pin-busy" /> On a trip</span>
              <span><i className="map-pin map-pin-stale" /> Location old</span>
              <span><i className="map-pin map-pin-pickup" /> Pickup</span>
            </div>
            <LazyMap markers={markers} height={460} label="Online drivers and pickups on a map" />

            <section className="stack stack-sm" aria-labelledby="online-title">
              <h2 id="online-title" className="section-title">Online drivers</h2>
              {data.drivers.length === 0 ? (
                <p className="card muted small">No drivers are online right now.</p>
              ) : (
                <ul className="list-card" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                  {data.drivers.map((d) => (
                    <li className="list-item" key={d.driver_id}>
                      <div className="list-item-main">
                        <p className="list-item-title">
                          <Link className="text-link" to={`/admin/people?role=driver&id=${d.user_id}`}>{d.name}</Link>
                        </p>
                        <p className="list-item-meta">
                          {d.phone} · {d.plates.join(', ')} ·{' '}
                          {d.location_updated_at ? `location ${formatDateTime(d.location_updated_at)}` : 'not sharing location'}
                        </p>
                      </div>
                      <span className={`badge ${d.state === 'on_trip' ? 'badge-red' : d.state === 'offered' ? 'badge-gold' : 'badge-green'}`}>
                        {STATE[d.state][0]}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {(data.buses || []).length > 0 && (
              <section className="stack stack-sm" aria-labelledby="buses-title">
                <h2 id="buses-title" className="section-title">Student buses on the road</h2>
                <ul className="list-card" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                  {data.buses.map((bus) => (
                    <li className="list-item" key={bus.departure_id}>
                      <div className="list-item-main">
                        <p className="list-item-title">{bus.route} · {bus.seats_booked} students</p>
                        <p className="list-item-meta">
                          {bus.driver_name || 'No driver'}{bus.plate_number ? ` · ${bus.plate_number}` : ''} ·{' '}
                          {bus.location ? `location ${formatDateTime(bus.location.updated_at)}` : 'not sharing location yet'}
                        </p>
                      </div>
                      <Link className="btn btn-sm" to="/admin/travel">Travel desk</Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="stack stack-sm" aria-labelledby="trips-title">
              <h2 id="trips-title" className="section-title">Live trips</h2>
              {data.trips.length === 0 ? (
                <p className="card muted small">No trips in progress.</p>
              ) : (
                <ul className="list-card" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                  {data.trips.map((t) => (
                    <li className="list-item" key={t.ride_id}>
                      <div className="list-item-main">
                        <p className="list-item-title">
                          #{t.ride_id} · {t.route}
                          {t.service_type === 'delivery' && <> <span className="badge badge-gold">Delivery</span></>}
                        </p>
                        <p className="list-item-meta">
                          {t.service_type === 'delivery' ? 'Sender' : 'Passenger'} {t.passenger} ({t.passenger_phone}) · Driver {t.driver}
                          {t.recipient ? ` · To ${t.recipient}` : ''}
                        </p>
                        {t.service_type === 'delivery' && t.status === 'in_progress' && (
                          <button type="button" className="link-button link-tap small" onClick={() => finish(t)}>
                            Mark delivered (after calling the recipient)
                          </button>
                        )}
                      </div>
                      <StatusBadge status={t.status} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </AdminShell>
  )
}
