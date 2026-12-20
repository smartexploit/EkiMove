import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { goToInterswitch } from '../../utils/interswitch.js'
import { ArrowRight, BadgeCheck, Bus, Car, Clock, Home, LocateFixed, MapPin, Share2, ShieldCheck, Star, Ticket, Users } from 'lucide-react'
import AppShell from '../../layouts/AppShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import CopyButton from '../../components/ui/CopyButton.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import InstantTransfer from '../../components/payments/InstantTransfer.jsx'
import SOSButton from '../../components/SOSButton.jsx'
import LazyMap from '../../components/map/LazyMap.jsx'
import { whenVisible } from '../../utils/whenVisible.js'
import { getStoredUser } from '../../services/authService.js'
import {
  bookSeats, cancelTicket, changeTicketPickup, getDepartures, getMyTickets, shareBusTrip, stopSharingBusTrip,
  startTicketCard, verifyTicketCard,
} from '../../services/travelService.js'
import { formatNaira } from '../../utils/format.js'
import { travelTime } from '../../utils/travel.js'

const MAX_SEATS = 4

const naira = (value) => formatNaira(value, { decimals: 0 })

/** Why it's safe to pay ahead: shown before booking and on the booking form. */
function MoneyPromise({ company, departure }) {
  return (
    <div className="money-promise stack stack-sm" aria-label="How your money is protected">
      <p className="row small" style={{ gap: 6, margin: 0, fontWeight: 700 }}>
        <ShieldCheck size={17} aria-hidden="true" /> Your money is protected
      </p>
      <ul className="small">
        <li>EkiMove holds your payment. The driver is paid only after you arrive.</li>
        <li>
          Full refund if you cancel before {departure ? travelTime(departure.refund_cutoff_at) : 'the cut-off on your ticket'},
          and always if EkiMove cancels the trip.
        </li>
        <li>Your ticket and trip code are emailed to you as soon as you book.</li>
      </ul>
      {company?.name && (
        <p className="muted small" style={{ margin: 0 }}>
          {company.name}, registered with the CAC (RC {company.rc_number})
          {company.support_phone ? ` · Help: ${company.support_phone}` : ''}
        </p>
      )}
    </div>
  )
}

/** Address, landmark and an optional GPS pin for a home pickup in Ado-Ekiti. */
function HomePickupFields({ address, onAddress, pin, onPin }) {
  const [state, setState] = useState(pin ? 'pinned' : 'idle')
  function locate() {
    if (!navigator.geolocation) {
      setState('unavailable')
      return
    }
    setState('finding')
    navigator.geolocation.getCurrentPosition(
      (position) => {
        onPin({ latitude: position.coords.latitude, longitude: position.coords.longitude })
        setState('pinned')
      },
      () => setState('denied'),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 },
    )
  }
  return (
    <div className="stack stack-sm home-pickup">
      <label className="field">
        <span className="field-label">Pickup address and a landmark</span>
        <textarea className="input" rows={2} required minLength={8} maxLength={200} value={address}
          onChange={(event) => onAddress(event.target.value)}
          placeholder="e.g. 12 Ajilosun Street, blue gate opposite First Bank" />
      </label>
      <div className="row" style={{ alignItems: 'center' }}>
        <button type="button" className="btn btn-sm" onClick={locate} disabled={state === 'finding'}>
          <LocateFixed size={16} aria-hidden="true" /> {pin ? 'Pin my location again' : 'Use my current location'}
        </button>
        {pin && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { onPin(null); setState('idle') }}>Remove pin</button>
        )}
      </div>
      <p className="muted small" role="status">
        {state === 'finding' && 'Finding your location…'}
        {state === 'pinned' && pin && 'Location pinned. The driver gets directions straight to this spot.'}
        {state === 'idle' && !pin && 'Only if you are at the pickup address now. It helps the driver find you.'}
        {state === 'denied' && 'Location is off for EkiMove. Your address and landmark are enough; the driver will call you.'}
        {state === 'unavailable' && 'This phone can’t share its location. Your address and landmark are enough.'}
      </p>
    </div>
  )
}

function BookingForm({ departure, user, company, onBooked, onClose }) {
  const [seats, setSeats] = useState(1)
  const [trip, setTrip] = useState(departure.shared_available ? 'shared' : 'private')
  const [pickup, setPickup] = useState('spot')
  const [address, setAddress] = useState('')
  const [pin, setPin] = useState(null)
  const [email, setEmail] = useState(user?.email || '')
  const [names, setNames] = useState([user?.full_name || ''])
  const [option, setOption] = useState(departure.deposit_available ? 'deposit' : 'full')
  const [matric, setMatric] = useState('')
  const [kin, setKin] = useState('')
  const [share, setShare] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const isPrivate = trip === 'private'
  const homeOffered = isPrivate && departure.home_pickup_fee != null
  const isHome = homeOffered && pickup === 'home'
  const fee = isHome ? Number(departure.home_pickup_fee) : 0
  const total = (isPrivate ? Number(departure.private_price) : Number(departure.price_per_seat) * seats) + fee
  const deposit = (isPrivate ? Number(departure.private_deposit) : Number(departure.deposit_per_seat) * seats)
    + Math.round(fee * departure.deposit_percent) / 100
  const maxSeats = Math.min(MAX_SEATS, isPrivate ? departure.seats_total : departure.seats_left)

  function changeTrip(next) {
    setTrip(next)
    const limit = Math.min(MAX_SEATS, next === 'private' ? departure.seats_total : departure.seats_left)
    if (seats > limit) changeSeats(limit, limit)
  }

  function changeSeats(value, limit = maxSeats) {
    const next = Math.max(1, Math.min(limit, Number(value) || 1))
    setSeats(next)
    setNames((current) => Array.from({ length: next }, (_, i) => current[i] || ''))
  }

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const data = await bookSeats({
        departure_id: departure.id, seats, trip_type: trip, traveller_names: names.map((n) => n.trim()),
        payment_option: option, matric_number: matric.trim() || null, kin_phone: kin.trim() || null,
        share_with_school: share && Boolean(matric.trim()), email: email.trim(),
        pickup_mode: isHome ? 'home' : 'spot',
        ...(isHome ? {
          pickup_address: address.trim(), pickup_latitude: pin?.latitude ?? null, pickup_longitude: pin?.longitude ?? null,
        } : {}),
      })
      onBooked(data.booking)
    } catch (err) {
      setError(err.message || 'Could not book. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="stack travel-book" onSubmit={submit} aria-label={`Book seats to ${departure.destination}`}>
      <Alert tone="error">{error}</Alert>
      {departure.private_available && !departure.shared_available && (
        <p className="choice-only">
          <strong>Private car: {naira(departure.private_price)} for the whole car.</strong>{' '}
          Just you and your group, up to {Math.min(MAX_SEATS, departure.seats_total)} people. No one else is booked into the car.
        </p>
      )}
      {departure.private_available && departure.shared_available && (
        <fieldset className="choice-list">
          <legend className="choice-legend">How do you want to travel?</legend>
          <label className="choice">
            <input type="radio" name={`trip-${departure.id}`} checked={!isPrivate} onChange={() => changeTrip('shared')} />
            <span className="choice-body">
              <span className="choice-title">Shared car: {naira(departure.price_per_seat)} per seat</span>
              <span className="choice-sub">Pay only for your seats. Other booked passengers, each with a ticket, ride with you.</span>
            </span>
          </label>
          <label className="choice">
            <input type="radio" name={`trip-${departure.id}`} checked={isPrivate} onChange={() => changeTrip('private')} />
            <span className="choice-body">
              <span className="choice-title">Private car: {naira(departure.private_price)} for the whole car</span>
              <span className="choice-sub">
                Just you{departure.seats_total > 1 ? ` and your group, up to ${Math.min(MAX_SEATS, departure.seats_total)} people` : ''}.
                No one else is booked into the car.
              </span>
            </span>
          </label>
        </fieldset>
      )}
      {homeOffered && (
        <fieldset className="choice-list">
          <legend className="choice-legend">Where should the car pick you up?</legend>
          <label className="choice">
            <input type="radio" name={`pickup-${departure.id}`} checked={!isHome} onChange={() => setPickup('spot')} />
            <span className="choice-body">
              <span className="choice-title">At the pickup point: free</span>
              <span className="choice-sub">Meet the car at {departure.pickup_spot}.</span>
            </span>
          </label>
          <label className="choice">
            <input type="radio" name={`pickup-${departure.id}`} checked={isHome} onChange={() => setPickup('home')} />
            <span className="choice-body">
              <span className="choice-title">At my place in Ado-Ekiti: <span style={{ whiteSpace: 'nowrap' }}>+{naira(departure.home_pickup_fee)}</span></span>
              <span className="choice-sub">The driver comes to your door. You get a message when they’re on the way.</span>
            </span>
          </label>
        </fieldset>
      )}
      {isHome && <HomePickupFields address={address} onAddress={setAddress} pin={pin} onPin={setPin} />}
      <label className="field">
        <span className="field-label">{isPrivate ? 'How many people are travelling?' : 'Seats'}</span>
        <select className="select" value={seats} onChange={(event) => changeSeats(event.target.value)}>
          {Array.from({ length: maxSeats }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>{isPrivate ? `${n} ${n > 1 ? 'people' : 'person'}` : `${n} seat${n > 1 ? 's' : ''}`}</option>
          ))}
        </select>
      </label>
      {names.map((name, i) => (
        <label className="field" key={i}>
          <span className="field-label">{i === 0 ? 'Traveller’s full name' : `Traveller ${i + 1}’s full name`}</span>
          <input className="input" required minLength={2} maxLength={80} value={name}
            onChange={(event) => setNames((all) => all.map((n, j) => (j === i ? event.target.value : n)))} />
        </label>
      ))}
      <label className="field">
        <span className="field-label">Email for your ticket</span>
        <input className="input" type="email" required autoComplete="email" maxLength={254} value={email}
          onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
        <span className="field-hint">We email your ticket and trip code here, and again when your payment is confirmed.</span>
      </label>
      <div className="form-grid">
        <label className="field">
          <span className="field-label">Matric number (students only, optional)</span>
          <input className="input" maxLength={40} value={matric} onChange={(event) => setMatric(event.target.value)}
            placeholder="e.g. EKSU/2021/1234" autoCapitalize="characters" />
        </label>
        <label className="field">
          <span className="field-label">Parent or guardian’s phone (optional)</span>
          <input className="input" type="tel" maxLength={32} value={kin} onChange={(event) => setKin(event.target.value)}
            placeholder="In case we can’t reach you" />
        </label>
      </div>
      <fieldset className="choice-list">
        <legend className="choice-legend">How do you want to pay?</legend>
        <label className="choice">
          <input type="radio" name={`pay-${departure.id}`} checked={option === 'full'} onChange={() => setOption('full')} />
          <span className="choice-body">
            <span className="choice-title">Pay in full: {naira(total)}</span>
            <span className="choice-sub">Your ticket is ready as soon as it’s paid.</span>
          </span>
        </label>
        {departure.deposit_available && (
          <label className="choice">
            <input type="radio" name={`pay-${departure.id}`} checked={option === 'deposit'} onChange={() => setOption('deposit')} />
            <span className="choice-body">
              <span className="choice-title">Pay {departure.deposit_percent}% now: {naira(deposit)}</span>
              <span className="choice-sub">
                {new Date(departure.balance_due_at).getTime() >= new Date(departure.departs_at).getTime()
                  ? `Pay the other ${naira(total - deposit)} at the pickup point, before you board.`
                  : `Pay the other ${naira(total - deposit)} in the app by ${travelTime(departure.balance_due_at)}.`}
              </span>
            </span>
          </label>
        )}
      </fieldset>
      {matric.trim() && (
        <label className="check-row">
          <input type="checkbox" checked={share} onChange={(event) => setShare(event.target.checked)} />
          <span className="small">
            I agree that EkiMove may share my name, matric number and travel details with my school for
            students’ safety records.
          </span>
        </label>
      )}
      <MoneyPromise company={company} departure={departure} />
      <p className="muted small">
        We hold {isPrivate ? 'the car' : `your seat${seats > 1 ? 's' : ''}`} for 1 hour while you pay. After {travelTime(departure.refund_cutoff_at)}, payments
        can’t be refunded if you cancel.
      </p>
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Booking…' : isPrivate ? 'Book the whole car' : `Book ${seats} seat${seats > 1 ? 's' : ''}`}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
      </div>
    </form>
  )
}

function DriverPreview({ driver }) {
  if (!driver) return <p className="muted small">The driver and vehicle are confirmed before departure.</p>
  const Icon = driver.vehicle_kind === 'bus' ? Bus : Car
  return (
    <div className="driver-preview row small" style={{ gap: 8 }}>
      <Icon size={18} aria-hidden="true" />
      <span>
        <strong>{driver.vehicle_name || (driver.vehicle_kind === 'bus' ? 'Bus' : 'Car')}</strong>
        {driver.vehicle_seats ? ` · ${driver.vehicle_seats} seats` : ''}
        {driver.first_name ? <> · Driver {driver.first_name} <BadgeCheck size={14} aria-label="verified" style={{ verticalAlign: '-2px' }} /></> : null}
        {driver.rating ? <> · <Star size={13} aria-hidden="true" style={{ verticalAlign: '-1px' }} /> {driver.rating.toFixed(1)} ({driver.ratings})</> : ' · New driver'}
      </span>
    </div>
  )
}

function DepartureCard({ departure, user, company, open, onOpen, onBooked }) {
  return (
    <article className="card stack travel-card">
      <div className="row row-between" style={{ alignItems: 'flex-start', flexWrap: 'nowrap', gap: 12 }}>
        <div className="stack stack-sm" style={{ minWidth: 0 }}>
          <h3 className="travel-route">
            {departure.origin} <ArrowRight size={18} aria-label="to" /> {departure.destination}
          </h3>
          <p className="travel-when"><Clock size={16} aria-hidden="true" /> {travelTime(departure.departs_at)}</p>
        </div>
        <div className="travel-price">
          {departure.sell_seats ? (
            <>
              <span className="money">{naira(departure.price_per_seat)}</span>
              <span className="muted small">per seat</span>
              {departure.private_available && (
                <span className="muted small">or {naira(departure.private_price)} whole car</span>
              )}
            </>
          ) : (
            <>
              <span className="money">{naira(departure.private_price)}</span>
              <span className="muted small">whole car</span>
            </>
          )}
        </div>
      </div>
      <dl className="travel-facts">
        <div><dt><MapPin size={15} aria-hidden="true" /> Pickup</dt><dd>{departure.pickup_spot}</dd></div>
        {departure.drop_off && <div><dt><MapPin size={15} aria-hidden="true" /> Drop-off</dt><dd>{departure.drop_off}</dd></div>}
        {departure.sell_seats ? (
          <div><dt><Users size={15} aria-hidden="true" /> Seats left</dt><dd>{departure.seats_left} of {departure.seats_total}</dd></div>
        ) : (
          <div><dt><Car size={15} aria-hidden="true" /> Private car</dt><dd>Up to {departure.seats_total} people</dd></div>
        )}
      </dl>
      <DriverPreview driver={departure.driver} />
      {departure.notes && <p className="muted small">{departure.notes}</p>}
      {open ? (
        <BookingForm departure={departure} user={user} company={company} onBooked={onBooked} onClose={() => onOpen(null)} />
      ) : (
        <div>
          <button type="button" className="btn btn-primary" onClick={() => onOpen(departure.id)}
            disabled={!departure.bookable}>
            {!departure.bookable ? 'Full'
              : departure.shared_available && departure.private_available ? 'Book a seat or the car'
                : departure.private_available ? 'Book the whole car' : 'Book a seat'}
          </button>
        </div>
      )}
    </article>
  )
}

/** Pay what's due through Interswitch checkout (card, and transfer or USSD where Interswitch offers them). */
function CardPay({ ticket, onPaid }) {
  const [email, setEmail] = useState(() => getStoredUser()?.email || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function pay(event) {
    event.preventDefault()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter your email address. Interswitch sends your receipt there.')
      return
    }
    setError('')
    setBusy(true)
    try {
      const result = await startTicketCard(ticket.id, email.trim())
      if (!result.checkout) {
        setBusy(false)
        onPaid()
        return
      }
      goToInterswitch(result.checkout, {
        returnPath: `/travel?ticket=${ticket.id}`,
        itemName: `EkiMove travel ticket ${ticket.ticket_code}`,
        customerName: getStoredUser()?.full_name || '',
        customerId: ticket.ticket_code,
      })
    } catch (err) {
      setError(err.message || 'Could not open the card payment page.')
      setBusy(false)
    }
  }

  return (
    <form className="card card-outline stack stack-sm" onSubmit={pay} aria-label="Pay by card">
      <p className="small">
        Pay <strong className="money">{naira(ticket.due_now)}</strong> on Interswitch’s secure page. Your ticket
        updates as soon as the payment goes through.
      </p>
      <label className="field" htmlFor={`card-email-${ticket.id}`}>
        <span className="field-label">Email for your receipt</span>
        <input id={`card-email-${ticket.id}`} className="input" type="email" autoComplete="email" value={email}
          onChange={(event) => setEmail(event.target.value)} required />
      </label>
      <Alert tone="error">{error}</Alert>
      <div>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? 'Opening Interswitch…' : `Pay ${naira(ticket.due_now)}`}
        </button>
      </div>
    </form>
  )
}

function PayPanel({ ticket, payment, onPaid }) {
  const [method, setMethod] = useState('transfer')
  if (!payment.card) return <TransferPay ticket={ticket} payment={payment} onPaid={onPaid} />
  return (
    <div className="stack stack-sm">
      <div className="segmented segmented-block" role="tablist" aria-label="How to pay">
        {[['transfer', 'Bank transfer'], ['card', 'Card']].map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={method === key}
            className={method === key ? 'is-active' : ''} onClick={() => setMethod(key)}>{label}</button>
        ))}
      </div>
      {method === 'card'
        ? <CardPay ticket={ticket} onPaid={onPaid} />
        : <TransferPay ticket={ticket} payment={payment} onPaid={onPaid} />}
    </div>
  )
}

function TransferPay({ ticket, payment, onPaid }) {
  const [useBank, setUseBank] = useState(!payment.instant)
  const checkPaid = useCallback(
    () => getMyTickets().then((data) => {
      const now = data.bookings.find((b) => b.id === ticket.id)
      return Boolean(now && now.amount_paid !== ticket.amount_paid)
    }),
    [ticket.id, ticket.amount_paid],
  )
  if (!useBank) {
    return (
      <InstantTransfer amount={ticket.due_now} checkPaid={checkPaid} onPaid={onPaid}
        paidText="Payment received. Your ticket is updated." onUnavailable={() => setUseBank(true)} />
    )
  }
  if (!payment.bank) {
    return <Alert tone="warning">Online payment isn’t available right now. Please contact EkiMove support to pay.</Alert>
  }
  return (
    <dl className="card card-outline rows bank-details" aria-label="Pay by bank transfer">
      <div><dt>Bank</dt><dd>{payment.bank.bank_name}</dd></div>
      <div>
        <dt>Account number</dt>
        <dd className="row" style={{ justifyContent: 'flex-end', gap: 10 }}>
          <span style={{ fontSize: 20 }}>{payment.bank.account_number}</span>
          <CopyButton value={payment.bank.account_number} label="account number" />
        </dd>
      </div>
      <div><dt>Account name</dt><dd>{payment.bank.account_name}</dd></div>
      <div><dt>Amount</dt><dd className="money">{naira(ticket.due_now)}</dd></div>
      <div><dt>Narration</dt><dd>{ticket.ticket_code}</dd></div>
      <p className="muted small" style={{ gridColumn: '1 / -1' }}>
        Write your ticket code as the narration. The EkiMove team confirms it, and your ticket updates.
      </p>
    </dl>
  )
}

function minutesAgo(iso) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  return minutes < 1 ? 'just now' : `${minutes} min ago`
}

/** On the travel day: where the vehicle is, a link for family, and SOS. */
function LiveTrip({ ticket, onChanged }) {
  const dep = ticket.departure
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const link = ticket.share_path ? `${window.location.origin}${ticket.share_path}` : ''
  const markers = useMemo(() => (ticket.bus_location ? [{
    id: 'bus', kind: 'driver', latitude: ticket.bus_location.latitude, longitude: ticket.bus_location.longitude,
    label: 'YOU', popup: `Your ride${ticket.bus?.plate_number ? ` · ${ticket.bus.plate_number}` : ''}`,
  }] : []), [ticket.bus_location, ticket.bus])

  async function share() {
    setBusy(true)
    setError('')
    try {
      const { path } = await shareBusTrip(ticket.id)
      const url = `${window.location.origin}${path}`
      const text = `Follow my EkiMove trip from ${dep.origin} to ${dep.destination}:`
      if (navigator.share) {
        await navigator.share({ title: 'My EkiMove trip', text, url }).catch(() => {})
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(`${text} ${url}`)
        setCopied('Link copied. Paste it in WhatsApp or a text to your family.')
      }
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not create the link.')
    } finally {
      setBusy(false)
    }
  }
  async function stop() {
    setBusy(true)
    try {
      await stopSharingBusTrip(ticket.id)
      setCopied('')
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  const ended = ['completed', 'cancelled'].includes(dep.status)
  return (
    <div className="stack stack-sm live-trip">
      {ticket.bus?.plate_number && (
        <p className="small row" style={{ gap: 6 }}>
          <Car size={15} aria-hidden="true" /> {ticket.bus.vehicle_name || 'Your vehicle'} <span className="plate plate-light">{ticket.bus.plate_number}</span>
          {ticket.bus.driver_name ? ` · Driver ${ticket.bus.driver_name}` : ''}
        </p>
      )}
      {ticket.driver_on_way_at && ['open', 'closed'].includes(dep.status) && (
        <>
          <p className="instant-status">
            Your driver is on the way to your address. Have your ticket code ready.
            {ticket.bus_location ? ` Location updated ${minutesAgo(ticket.bus_location.updated_at)}.` : ' Waiting for the car’s location.'}
          </p>
          {markers.length > 0 && <LazyMap markers={markers} height={240} label="Where your car is" />}
        </>
      )}
      {dep.status === 'departed' && (
        <>
          <p className="instant-status">
            On the road since {ticket.departed_at ? travelTime(ticket.departed_at) : 'departure'}.
            {ticket.bus_location ? ` Location updated ${minutesAgo(ticket.bus_location.updated_at)}.` : ' Waiting for the vehicle’s location.'}
          </p>
          {markers.length > 0 && <LazyMap markers={markers} height={240} label="Where your vehicle is" />}
        </>
      )}
      {dep.status === 'completed' && <p className="instant-status is-paid">You’ve arrived. Welcome home!</p>}
      <Alert tone="error">{error}</Alert>
      <Alert tone="success">{copied}</Alert>
      {!ended && (
        <div className="row">
          <button type="button" className="btn btn-sm" onClick={share} disabled={busy}>
            <Share2 size={16} aria-hidden="true" /> {link ? 'Share again' : 'Share trip with family'}
          </button>
          {link && <button type="button" className="btn btn-ghost btn-sm" onClick={stop} disabled={busy}>Stop sharing</button>}
          {ticket.sos_available && (
            <SOSButton sosPath={`/api/v1/travel/bookings/${ticket.id}/sos`} withLocation
              subject={`your trip to ${dep.destination}`} />
          )}
        </div>
      )}
      {link && !ended && <p className="muted small">Trip sharing is on: anyone with your link can follow your trip until you arrive.</p>}
    </div>
  )
}

function ChangePickup({ ticket, onChanged }) {
  const [open, setOpen] = useState(false)
  const [address, setAddress] = useState(ticket.pickup_address || '')
  const [pin, setPin] = useState(ticket.pickup_latitude != null
    ? { latitude: ticket.pickup_latitude, longitude: ticket.pickup_longitude } : null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await changeTicketPickup(ticket.id, {
        pickup_address: address.trim(), pickup_latitude: pin?.latitude ?? null, pickup_longitude: pin?.longitude ?? null,
      })
      setOpen(false)
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not change the address.')
    } finally {
      setBusy(false)
    }
  }
  if (!open) {
    return <div><button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>Change pickup address</button></div>
  }
  return (
    <form className="stack stack-sm" onSubmit={save}>
      <Alert tone="error">{error}</Alert>
      <HomePickupFields address={address} onAddress={setAddress} pin={pin} onPin={setPin} />
      <div className="row">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Save address'}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <p className="muted small">You can change it until 2 hours before departure.</p>
    </form>
  )
}

function TicketCard({ ticket, payment, onChanged }) {
  const dep = ticket.departure
  const [paying, setPaying] = useState(ticket.status === 'awaiting_payment')
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const owes = Number(ticket.due_now) > 0 && ['awaiting_payment', 'reserved'].includes(ticket.status)
  const live = ['awaiting_payment', 'reserved', 'paid'].includes(ticket.status)

  async function cancel() {
    setBusy(true)
    setError('')
    try {
      await cancelTicket(ticket.id)
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not cancel.')
    } finally {
      setBusy(false)
      setConfirmCancel(false)
    }
  }

  return (
    <article className={`card stack ticket ${live ? '' : 'is-dim'}`}>
      <div className="ticket-head">
        <div className="stack stack-sm" style={{ minWidth: 0 }}>
          <div><StatusBadge kind="ticket" status={ticket.status} /></div>
          <h3 className="travel-route">
            {dep.origin} <ArrowRight size={18} aria-label="to" /> {dep.destination}
          </h3>
          <p className="travel-when"><Clock size={16} aria-hidden="true" /> {travelTime(dep.departs_at)}</p>
        </div>
        <div className="ticket-code" aria-label="Ticket code">
          <span className="muted small">Ticket</span>
          <strong>{ticket.ticket_code}</strong>
        </div>
      </div>
      <dl className="travel-facts">
        {ticket.pickup_mode === 'home' ? (
          <div><dt><Home size={15} aria-hidden="true" /> Home pickup</dt><dd>{ticket.pickup_address}</dd></div>
        ) : (
          <div><dt><MapPin size={15} aria-hidden="true" /> Pickup</dt><dd>{dep.pickup_spot}</dd></div>
        )}
        <div><dt><Users size={15} aria-hidden="true" /> {ticket.seats > 1 ? 'Travellers' : 'Traveller'}</dt><dd>{ticket.traveller_names.join(', ')}</dd></div>
        {ticket.trip_type === 'private' && (
          <div><dt><Car size={15} aria-hidden="true" /> Trip</dt><dd>Private car, just your group</dd></div>
        )}
        <div><dt>Paid</dt><dd>{naira(ticket.amount_paid)} of {naira(ticket.amount_total)}</dd></div>
        {ticket.status === 'reserved' && (
          <div><dt>Balance</dt><dd>{naira(ticket.balance)} by {travelTime(dep.balance_due_at)}</dd></div>
        )}
        {ticket.refund_status && (
          <div><dt>Refund</dt><dd>{naira(ticket.refund_amount)} {ticket.refund_status === 'paid' ? 'sent' : 'on its way'}</dd></div>
        )}
      </dl>
      {ticket.status === 'paid' && (
        <p className="instant-status is-paid">
          {ticket.checked_in ? 'You’ve boarded. Safe journey!' : 'Show this ticket code to your driver when you board. Keep it private.'}
        </p>
      )}
      {ticket.can_change_pickup && <ChangePickup ticket={ticket} onChanged={onChanged} />}
      {['reserved', 'paid'].includes(ticket.status) && <LiveTrip ticket={ticket} onChanged={onChanged} />}
      {ticket.ticket_email && (
        <p className="muted small">Ticket emailed to {ticket.ticket_email}.</p>
      )}
      {ticket.status === 'awaiting_payment' && ticket.hold_expires_at && (
        <Alert tone="warning">Pay {naira(ticket.due_now)} by {travelTime(ticket.hold_expires_at)} to keep your seat.</Alert>
      )}
      <Alert tone="error">{error}</Alert>
      {owes && (paying ? (
        <PayPanel ticket={ticket} payment={payment} onPaid={onChanged} />
      ) : (
        <div>
          <button type="button" className="btn btn-primary" onClick={() => setPaying(true)}>
            Pay {naira(ticket.due_now)}
          </button>
        </div>
      ))}
      {ticket.can_cancel && (
        confirmCancel ? (
          <div className="row">
            <button type="button" className="btn btn-danger" onClick={cancel} disabled={busy}>
              {Number(ticket.refund_if_cancelled) > 0
                ? `Yes, cancel (refund ${naira(ticket.refund_if_cancelled)})`
                : Number(ticket.amount_paid) > 0 ? 'Yes, cancel (no refund)' : 'Yes, cancel'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirmCancel(false)}>Keep my seat</button>
          </div>
        ) : (
          <div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmCancel(true)}>Cancel booking</button>
          </div>
        )
      )}
    </article>
  )
}

export default function TravelPage() {
  const [departures, setDepartures] = useState({ loaded: false, list: [], destinations: [], company: null })
  const [tickets, setTickets] = useState({ list: [], payment: { instant: false, bank: null } })
  const [destination, setDestination] = useState('')
  const [openId, setOpenId] = useState(null)
  const [error, setError] = useState('')
  const [user] = useState(() => getStoredUser())
  const [notice, setNotice] = useState('')
  const [searchParams] = useSearchParams()

  const load = useCallback(() => Promise.all([getDepartures(), getMyTickets()])
    .then(([deps, mine]) => {
      setDepartures({ loaded: true, list: deps.departures, destinations: deps.destinations, company: deps.company })
      setTickets({ list: mine.bookings, payment: mine.payment })
    })
    .catch((err) => setError(err.message || 'Could not load the trips.')), [])

  useEffect(() => {
    let active = true
    Promise.all([getDepartures(), getMyTickets()])
      .then(([deps, mine]) => {
        if (!active) return
        setDepartures({ loaded: true, list: deps.departures, destinations: deps.destinations, company: deps.company })
        setTickets({ list: mine.bookings, payment: mine.payment })
      })
      .catch((err) => active && setError(err.message || 'Could not load the trips.'))
    return () => {
      active = false
    }
  }, [])

  // Back from Interswitch checkout (?ticket=…&txnref=…): check the payment now.
  const returnedTicket = searchParams.get('txnref') ? Number(searchParams.get('ticket')) : 0
  useEffect(() => {
    if (!returnedTicket) return undefined
    let active = true
    verifyTicketCard(returnedTicket)
      .then((result) => {
        if (!active) return
        setNotice(Number(result.credited) > 0 ? 'Payment received. Your ticket is updated.'
          : 'We haven’t received the card payment yet. If you paid, it will show here within a few minutes.')
        load()
      })
      .catch(() => active && setNotice('We couldn’t check the card payment just now. If you paid, it will show here soon.'))
    return () => {
      active = false
    }
  }, [returnedTicket, load])

  // While a trip is on the road (or about to leave), keep the ticket fresh.
  const live = tickets.list.some((t) => t.sos_available || t.departure.status === 'departed')
  useEffect(() => {
    if (!live) return undefined
    const timer = window.setInterval(whenVisible(load), 20000)
    return () => window.clearInterval(timer)
  }, [live, load])

  const shown = departures.list.filter((d) => !destination || d.destination === destination)
  const current = tickets.list.filter((t) => ['awaiting_payment', 'reserved', 'paid'].includes(t.status))
  const past = tickets.list.filter((t) => !['awaiting_payment', 'reserved', 'paid'].includes(t.status)).slice(0, 5)

  return (
    <AppShell title="Holiday travel"
      description="Book a seat home for the holidays with a verified EkiMove driver. Pay in full or a deposit, and get your ticket by email.">
      <div className="stack stack-lg">
        <Alert tone="error">{error}</Alert>
        <Alert tone="info">{notice}</Alert>

        {current.length > 0 && (
          <section className="stack" aria-labelledby="tickets-title">
            <h2 id="tickets-title" className="section-title title-with-icon"><Ticket size={20} aria-hidden="true" /> Your tickets</h2>
            {current.map((t) => <TicketCard key={t.id} ticket={t} payment={tickets.payment} onChanged={load} />)}
          </section>
        )}

        <section className="stack" aria-labelledby="buses-title">
          <h2 id="buses-title" className="section-title title-with-icon"><Car size={20} aria-hidden="true" /> Upcoming trips</h2>
          {departures.destinations.length > 1 && (
            <div className="filter-pills" role="group" aria-label="Choose where you’re going">
              <button type="button" className="pill" aria-pressed={!destination} onClick={() => setDestination('')}>All</button>
              {departures.destinations.map((d) => (
                <button key={d} type="button" className="pill" aria-pressed={destination === d} onClick={() => setDestination(d)}>{d}</button>
              ))}
            </div>
          )}
          {departures.loaded && shown.length === 0 && (
            <div className="card empty">
              <span className="empty-icon"><Car size={28} aria-hidden="true" /></span>
              <p className="muted">No trips are open for booking yet. Check back soon: new dates are added for the holidays.</p>
            </div>
          )}
          {shown.map((d) => (
            <DepartureCard key={d.id} departure={d} user={user} company={departures.company} open={openId === d.id} onOpen={setOpenId}
              onBooked={() => {
                setOpenId(null)
                load()
                window.scrollTo({ top: 0, behavior: 'smooth' })
              }} />
          ))}
          {shown.length > 0 && <MoneyPromise company={departures.company} />}
        </section>

        {past.length > 0 && (
          <section className="stack" aria-labelledby="past-title">
            <h2 id="past-title" className="section-title">Earlier bookings</h2>
            {past.map((t) => <TicketCard key={t.id} ticket={t} payment={tickets.payment} onChanged={load} />)}
          </section>
        )}
      </div>
    </AppShell>
  )
}
