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
  ['/hire', 'hire', 'By the hour', 'Any town in Ekiti'],
  ['/travel', 'travel', 'Travel', 'Seats to other cities'],
  ['/move-a-load', 'dyna', 'Move', 'Vans and trucks'],
  ['/send-package', 'package', 'Send', 'Same-day packages'],
]

function ServiceIcon({ kind }) {
  if (kind === 'hire') return <Clock size={30} aria-hidden="true" />
  if (kind === 'travel') return <Bus size={30} aria-hidden="true" />
  if (kind === 'package') return <Package size={30} aria-hidden="true" />
  return <VehicleIcon type={kind} size={34} />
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
  ['fare', 'See the price first.', 'Your fare is fixed before you book. No haggling at the roadside.',
    '/book-ride', 'Book a ride'],
  ['hire', 'A car, by the hour.', 'A driver for 1 hour to a full day, to any town or village in Ekiti. They wait while you visit.',
    '/hire', 'Book by the hour'],
  ['driver', 'Know who’s coming.', 'See your driver’s name and plate, watch them on the map, and share your trip.',
    '/register', 'Create your account'],
  ['pay', 'No cash needed.', 'Pay to your own EkiMove account number or with Paystack. Confirmed in seconds.',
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
        {FEATURES.map(([image, title, text, to, cta], n) => (
          <section key={image} id={n === 0 ? 'how-it-works' : undefined} className={`hx-feature${n % 2 ? ' hx-feature-alt' : ''}`}>
            <div className="container hx-feature-inner">
              <div className="hx-feature-copy">
                <h2>{title}</h2>
                <p>{text}</p>
                <Link className="hx-link" to={to}>{cta} <ArrowRight size={18} aria-hidden="true" /></Link>
              </div>
              <div className="hx-phone">
                <img src={`/images/screens/${image}.jpg`} alt={`EkiMove app: ${title}`} loading="lazy" />
              </div>
            </div>
          </section>
        ))}

        <section className="hx-trust" id="safety">
          <div className="container hx-trust-grid">
            <div><BadgeCheck size={28} aria-hidden="true" /><h3>Verified drivers</h3><p>Every driver and car is checked before their first trip.</p></div>
            <div><Siren size={28} aria-hidden="true" /><h3>SOS on every trip</h3><p>One tap alerts the EkiMove team straight away.</p></div>
            <div><Wallet size={28} aria-hidden="true" /><h3>Payments confirmed</h3><p>Never by a screenshot. Refunds go back to you.</p></div>
          </div>
        </section>

        <div className="container" style={{ paddingTop: 8, paddingBottom: 8 }}>
          <InstallAppCard />
        </div>

        <section className="hx-drive" id="drive">
          <div className="container hx-drive-inner">
            <div>
              <h2>Drive with EkiMove.</h2>
              <p>Earn on your own time with your car, bus, van or truck.</p>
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
