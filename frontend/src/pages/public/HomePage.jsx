import { Link } from 'react-router-dom'
import {
  ArrowRight,
  BadgeCheck,
  Bus,
  CalendarClock,
  Clock,
  Package,
  Search,
  Siren,
  Wallet,
} from 'lucide-react'
import VehicleIcon from '../../components/ui/VehicleIcon.jsx'
import AtonaFloatingAssistant from '../../components/AtonaFloatingAssistant.jsx'
import InstallAppCard from '../../components/pwa/InstallAppCard.jsx'
import useBookingRules from '../../hooks/useBookingRules.js'
import { PublicFooter, PublicHeader } from '../../layouts/PublicChrome.jsx'

const SERVICES = [
  ['/book-ride?vehicle=car', 'car', 'Ride', 'Around town'],
  ['/book-ride?vehicle=motorcycle', 'motorcycle', 'Okada', 'Quick trips'],
  ['/hire', 'hire', 'Hourly', 'Any town'],
  ['/travel', 'travel', 'Travel', 'Other cities'],
  ['/move-a-load', 'dyna', 'Move', 'Vans and trucks'],
  ['/send-package', 'package', 'Send', 'Packages'],
]

function ServiceIcon({ kind }) {
  if (kind === 'hire') return <Clock size={24} aria-hidden="true" />
  if (kind === 'travel') return <Bus size={24} aria-hidden="true" />
  if (kind === 'package') return <Package size={24} aria-hidden="true" />
  return <VehicleIcon type={kind} size={28} />
}

/** The services, hiding any vehicle switched off in the fare calculator. */
function Services() {
  const rules = useBookingRules()
  const off = Array.isArray(rules.vehicles_off) ? rules.vehicles_off : ['motorcycle']
  return (
    <nav className="hx-tiles" id="rides" aria-label="What you can book">
      {SERVICES.filter(([, kind]) => !off.includes(kind)).map(([to, kind, title, text]) => (
        <Link key={to} to={to} className="hx-tile">
          <span className="hx-tile-icon"><ServiceIcon kind={kind} /></span>
          <span className="hx-tile-title">{title}</span>
          <span className="hx-tile-sub">{text}</span>
        </Link>
      ))}
    </nav>
  )
}

const FEATURES = [
  ['fare', 'Fixed fares', 'See the price first.', 'Your fare is fixed before you book. No haggling at the roadside.',
    '/book-ride', 'Book a ride'],
  ['hire', 'Car hire', 'A car, by the hour.', 'A driver for 1 hour to a full day, to any town or village in Ekiti. They wait while you visit.',
    '/hire', 'Book by the hour'],
  ['driver', 'Live tracking', 'Know who’s coming.', 'See your driver’s name and plate, watch them on the map, and share your trip.',
    '/register', 'Create your account'],
  ['pay', 'Payments', 'No cash needed.', 'Pay to your own EkiMove account number or with Paystack. Confirmed in seconds.',
    '/register', 'Get started'],
]

export default function HomePage() {
  return (
    <div className="hx">
      <a className="skip-link" href="#main">Skip to content</a>
      <PublicHeader dark />

      <section className="hx-hero">
        <img className="hx-hero-photo" src="/images/ekimove-car-and-driver.jpg" alt="" />
        <div className="hx-hero-shade" aria-hidden="true" />
        <div className="container hx-hero-inner">
          <p className="hx-pill">Now live in Ekiti</p>
          <h1 className="hx-title">Where to today?</h1>
          <p className="hx-lead">Rides, car hire, travel and moving. Fixed fares, verified drivers, no cash.</p>
          <div className="hx-search">
            <Link className="hx-search-box" to="/book-ride">
              <Search size={22} aria-hidden="true" />
              <span>Where to?</span>
            </Link>
            <Link className="hx-search-later" to="/book-ride?when=later">
              <CalendarClock size={18} aria-hidden="true" /> Later
            </Link>
          </div>
          <Services />
        </div>
      </section>

      <main id="main">
        {FEATURES.map(([image, eyebrow, title, text, to, cta], n) => (
          <section key={image} id={n === 0 ? 'how-it-works' : undefined} className={`hx-feature${n % 2 ? ' hx-feature-alt' : ''}`}>
            <div className="container hx-feature-inner">
              <div className="hx-feature-copy">
                <p className="hx-eyebrow">{eyebrow}</p>
                <h2>{title}</h2>
                <p>{text}</p>
                <Link className="hx-link" to={to}>{cta} <ArrowRight size={18} aria-hidden="true" /></Link>
              </div>
              <div className="hx-stage">
                <div className="hx-phone">
                  <img src={`/images/screens/${image}.jpg`} alt={`EkiMove app: ${title}`} loading="lazy" />
                </div>
              </div>
            </div>
          </section>
        ))}

        <section className="hx-trust" id="safety">
          <div className="container">
            <p className="hx-eyebrow">Safety</p>
            <h2 className="hx-trust-title">Safe on every trip.</h2>
            <div className="hx-trust-grid">
              <div className="hx-trust-card"><span><BadgeCheck size={22} aria-hidden="true" /></span><div><h3>Verified drivers</h3><p>Every driver and car is checked before their first trip.</p></div></div>
              <div className="hx-trust-card"><span><Siren size={22} aria-hidden="true" /></span><div><h3>SOS on every trip</h3><p>One tap alerts the EkiMove team straight away.</p></div></div>
              <div className="hx-trust-card"><span><Wallet size={22} aria-hidden="true" /></span><div><h3>Payments confirmed</h3><p>Never by a screenshot. Refunds go back to you.</p></div></div>
            </div>
          </div>
        </section>

        <InstallAppCard className="hx-install" />

        <section className="hx-drive" id="drive">
          <div className="container hx-drive-inner">
            <div>
              <p className="hx-eyebrow">For drivers</p>
              <h2>Drive with EkiMove.</h2>
              <p>Earn on your own time with your car, bus, van or truck.</p>
              <ul className="hx-drive-facts">
                <li>Keep 90% of every fare</li>
                <li>Paid to your own bank account</li>
              </ul>
            </div>
            <Link className="btn btn-lg" to="/driver/apply">Apply to drive</Link>
          </div>
        </section>
      </main>

      <PublicFooter />
      <AtonaFloatingAssistant />
    </div>
  )
}
