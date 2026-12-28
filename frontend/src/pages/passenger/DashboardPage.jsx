import { useEffect, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { ArrowRight, Bus, Clock, Gift, Package, Truck } from 'lucide-react'
import VehicleIcon from '../../components/ui/VehicleIcon.jsx'
import useBookingRules from '../../hooks/useBookingRules.js'
import AppShell from '../../layouts/AppShell.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import InstallAppCard from '../../components/pwa/InstallAppCard.jsx'
import { apiRequest } from '../../services/authService.js'
import { firstName, formatNaira } from '../../utils/format.js'
import { isActiveRide, rideStatus } from '../../utils/rides.js'

const DASH_TILES = [
  ['/book-ride?vehicle=car', 'car', 'Ride', 'Around town'],
  ['/book-ride?vehicle=motorcycle', 'motorcycle', 'Okada', 'Quick trips'],
  ['/hire', 'hire', 'Hourly', 'Any town'],
  ['/travel', 'travel', 'Travel', 'Other cities'],
  ['/move-a-load', 'load', 'Move', 'Vans and trucks'],
  ['/send-package', 'package', 'Send', 'Packages'],
]

function DashIcon({ kind }) {
  if (kind === 'hire') return <Clock size={24} aria-hidden="true" />
  if (kind === 'travel') return <Bus size={24} aria-hidden="true" />
  if (kind === 'load') return <Truck size={24} aria-hidden="true" />
  if (kind === 'package') return <Package size={24} aria-hidden="true" />
  return <VehicleIcon type={kind} size={28} />
}

export default function DashboardPage() {
  const { user } = useOutletContext()
  const [activeRide, setActiveRide] = useState(null)
  const rules = useBookingRules()
  // Hide vehicles switched off in the fare calculator. Until the rules load,
  // keep the motorcycle hidden so it never flashes up when it's off.
  const vehiclesOff = Array.isArray(rules.vehicles_off) ? rules.vehicles_off : ['motorcycle']

  useEffect(() => {
    let active = true
    apiRequest('/api/v1/ride-requests/my-rides?limit=5')
      .then((data) => {
        if (!active || !Array.isArray(data)) return
        setActiveRide(data.find(isActiveRide) || null)
      })
      .catch(() => {
        // The dashboard still works without ride data.
      })
    return () => {
      active = false
    }
  }, [])

  return (
    <AppShell hideHead>
      <div className="stack stack-lg">
        <section className="where-to where-to-compact" aria-labelledby="where-to-title">
          <p className="eyebrow" style={{ color: 'var(--gold-500)' }}>
            Hello, {firstName(user.full_name)}
          </p>
          <h1 id="where-to-title">Where to today?</h1>
          <nav className="dash-tiles" aria-label="What would you like to book?">
            {DASH_TILES.filter(([, kind]) => !vehiclesOff.includes(kind)).map(([to, kind, title, sub]) => (
              <Link key={to} to={to} className="hx-tile">
                <span className="hx-tile-icon"><DashIcon kind={kind} /></span>
                <span className="hx-tile-title">{title}</span>
                <span className="hx-tile-sub">{sub}</span>
              </Link>
            ))}
          </nav>
        </section>

        <InstallAppCard />

        {activeRide && (
          <Link
            to="/my-rides"
            className="card row row-between"
            style={{ textDecoration: 'none', color: 'inherit', flexWrap: 'nowrap' }}
          >
            <div className="stack stack-sm" style={{ minWidth: 0 }}>
              <div className="row" style={{ gap: 8 }}>
                <StatusBadge status={rideStatus(activeRide)} />
                <span className="muted small">Request #{activeRide.id}</span>
              </div>
              <p className="list-item-title">
                {activeRide.origin_text} → {activeRide.destination_text}
              </p>
              <p className="muted small">
                {formatNaira(activeRide.amount_to_pay ?? activeRide.quoted_fare)}
                {activeRide.driver_name ? ` · Driver ${activeRide.driver_name}` : ''}
              </p>
            </div>
            <ArrowRight size={22} aria-hidden="true" style={{ flexShrink: 0 }} />
          </Link>
        )}

        <Link to="/invite" className="dash-invite">
          <Gift size={18} aria-hidden="true" />
          <span><strong>Invite friends, save on rides.</strong> You both get money off.</span>
          <ArrowRight size={18} aria-hidden="true" />
        </Link>
      </div>
    </AppShell>
  )
}
