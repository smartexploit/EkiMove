import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { goToInterswitch } from '../../utils/interswitch.js'
import { ArrowRight, BadgeCheck, Bus, Car, Clock, Download, Home, MapPin, Share2, ShieldCheck, Star, Ticket, Users, X } from 'lucide-react'
import AppShell from '../../layouts/AppShell.jsx'
import PlaceField from '../../components/travel/PlaceField.jsx'
import RequestChat from '../../components/travel/RequestChat.jsx'
import Alert from '../../components/ui/Alert.jsx'
import CopyButton from '../../components/ui/CopyButton.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import InstantTransfer from '../../components/payments/InstantTransfer.jsx'
import PayTabs from '../../components/payments/PayTabs.jsx'
import SOSButton from '../../components/SOSButton.jsx'
import LazyMap from '../../components/map/LazyMap.jsx'
import { whenVisible } from '../../utils/whenVisible.js'
import { downloadFile, getStoredUser } from '../../services/authService.js'
import {
  acceptRequestOffer, bookPrivateCar, bookSeats, bookSharedSeats, checkSharedDay, cancelPrivateRequest, cancelTicket, changeTicketPickup, checkPrivateCar,
  createPrivateRequest, getDepartures, getMessageDrivers, getMyPrivateRequests, getPrivateRoutes, getRequestOffer, postQuote,
  sendRequestMessage, getMyTickets, shareBusTrip, stopSharingBusTrip,
  startTicketCard, verifyTicketCard, startPaystackPayment,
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

const ADO_EKITI = { latitude: 7.6233, longitude: 5.2214 }

/** Price of the private trip with home pickup and drop-off, worked out by EkiMove from the pins. */
function useDoorQuote(departure, active, body) {
  const [quote, setQuote] = useState({ data: null, error: '' })
  const key = JSON.stringify(body)
  useEffect(() => {
    if (!active) return undefined
    let live = true
    const timer = window.setTimeout(() => {
      postQuote({ ...(typeof departure.id === 'number' ? { departure_id: departure.id } : {}), ...JSON.parse(key) })
        .then((data) => live && setQuote({ data, error: '' }))
        .catch((err) => live && setQuote({ data: null, error: err.message || 'Could not work out the price.' }))
    }, 350)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [departure.id, active, key])
  return active ? quote : { data: null, error: '' }
}

function BookingForm({ departure, user, company, onBooked, onClose, hire = null }) {
  const [seats, setSeats] = useState(1)
  const [trip, setTrip] = useState(departure.shared_available ? 'shared' : 'private')
  const [pickup, setPickup] = useState('spot')
  const [address, setAddress] = useState('')
  const [pin, setPin] = useState(null)
  const [dropoff, setDropoff] = useState('spot')
  const [awayAddress, setAwayAddress] = useState('')
  const [awayPin, setAwayPin] = useState(null)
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
  const awayOffered = isPrivate && departure.home_dropoff_fee != null
  const isAway = awayOffered && dropoff === 'home'
  const needsQuote = isHome || isAway
  const pinsReady = (!isHome || Boolean(pin)) && (!isAway || Boolean(awayPin))
  const quote = useDoorQuote(departure, needsQuote && pinsReady, {
    ...(hire ? { route_id: hire.route_id, departs_at: hire.departs_at } : {}),
    trip_type: 'private', seats, pickup_mode: isHome ? 'home' : 'spot', dropoff_mode: isAway ? 'home' : 'spot',
    pickup_latitude: pin?.latitude ?? null, pickup_longitude: pin?.longitude ?? null,
    dropoff_latitude: awayPin?.latitude ?? null, dropoff_longitude: awayPin?.longitude ?? null,
  })
  const priced = !needsQuote || Boolean(quote.data)
  const total = quote.data ? Number(quote.data.total)
    : (isPrivate ? Number(departure.private_price) : Number(departure.price_per_seat) * seats)
  const deposit = quote.data ? Number(quote.data.deposit)
    : (isPrivate ? Number(departure.private_deposit) : Number(departure.deposit_per_seat) * seats)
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
      const fields = {
        seats, traveller_names: names.map((n) => n.trim()),
        payment_option: option, matric_number: matric.trim() || null, kin_phone: kin.trim() || null,
        share_with_school: share && Boolean(matric.trim()), email: email.trim(),
        pickup_mode: isHome ? 'home' : 'spot',
        ...(isHome ? {
          pickup_address: address.trim(), pickup_latitude: pin?.latitude ?? null, pickup_longitude: pin?.longitude ?? null,
        } : {}),
        dropoff_mode: isAway ? 'home' : 'spot',
        ...(isAway ? {
          dropoff_address: awayAddress.trim(), dropoff_latitude: awayPin?.latitude ?? null,
          dropoff_longitude: awayPin?.longitude ?? null,
        } : {}),
      }
      let data
      if (hire?.request_id) {
        const { seats: s1, traveller_names: tn, payment_option: po, matric_number: mn, kin_phone: kp,
          share_with_school: sw, email: em } = fields
        data = await acceptRequestOffer(hire.request_id, {
          seats: s1, traveller_names: tn, payment_option: po, matric_number: mn, kin_phone: kp, share_with_school: sw, email: em,
        })
      } else if (hire?.date) {
        const seatFields = { ...fields }
        delete seatFields.pickup_mode
        delete seatFields.dropoff_mode
        data = await bookSharedSeats({ route_id: hire.route_id, date: hire.date, ...seatFields })
      } else if (hire) {
        data = await bookPrivateCar({ route_id: hire.route_id, departs_at: hire.departs_at, ...fields })
      } else {
        data = await bookSeats({ departure_id: departure.id, trip_type: trip, ...fields })
      }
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
              <span className="choice-title">From my address: <span style={{ whiteSpace: 'nowrap' }}>from +{naira(departure.home_pickup_fee)}</span></span>
              <span className="choice-sub">
                {naira(departure.home_pickup_fee)} in Ado-Ekiti.
                {departure.home_pickup_per_km
                  ? ` Outside Ado-Ekiti, plus ${naira(departure.home_pickup_per_km)} per km (up to about ${departure.home_pickup_max_km} km).`
                  : ' Ado-Ekiti only.'}
                {' '}The driver comes to your door and messages you when they’re on the way.
              </span>
            </span>
          </label>
        </fieldset>
      )}
      {isHome && (
        <PlaceField label="Address or landmark" placeholder="e.g. 12 Ajilosun Street, blue gate opposite First Bank"
          address={address} onAddress={setAddress} pin={pin} onPin={setPin} center={ADO_EKITI} end="pickup" allowHere
          departureId={departure.id} />
      )}
      {awayOffered && (
        <fieldset className="choice-list">
          <legend className="choice-legend">Where should the car drop you?</legend>
          <label className="choice">
            <input type="radio" name={`dropoff-${departure.id}`} checked={!isAway} onChange={() => setDropoff('spot')} />
            <span className="choice-body">
              <span className="choice-title">At the drop-off point: free</span>
              <span className="choice-sub">{departure.drop_off || departure.destination}.</span>
            </span>
          </label>
          <label className="choice">
            <input type="radio" name={`dropoff-${departure.id}`} checked={isAway} onChange={() => setDropoff('home')} />
            <span className="choice-body">
              <span className="choice-title">At my address in {departure.destination}: <span style={{ whiteSpace: 'nowrap' }}>from +{naira(departure.home_dropoff_fee)}</span></span>
              <span className="choice-sub">
                {naira(departure.home_dropoff_fee)} near {departure.drop_off || departure.destination}
                {departure.home_dropoff_per_km ? `, plus ${naira(departure.home_dropoff_per_km)} per km after 5 km` : ''},
                up to about {departure.home_dropoff_max_km} km.
              </span>
            </span>
          </label>
        </fieldset>
      )}
      {isAway && (
        <PlaceField label={`Drop-off address or landmark in ${departure.destination}`}
          placeholder="e.g. 5 Allen Avenue, Ikeja, beside the bank" address={awayAddress} onAddress={setAwayAddress}
          pin={awayPin} onPin={setAwayPin} end="dropoff" departureId={hire ? null : departure.id} routeId={hire?.route_id}
          center={{ latitude: departure.drop_off_latitude, longitude: departure.drop_off_longitude }} />
      )}
      {needsQuote && (
        <div className="door-quote" role="status">
          {!pinsReady && <p className="muted small">Pin {isHome && !pin ? 'your pickup' : 'your drop-off'} on the map to see the price.</p>}
          {pinsReady && quote.error && <Alert tone="error">{quote.error}</Alert>}
          {quote.data && (
            <dl className="quote-lines">
              <div><dt>Private car</dt><dd>{naira(quote.data.base)}</dd></div>
              {isHome && <div><dt>Home pickup{quote.data.pickup_extra_km ? ` (+${Math.round(quote.data.pickup_extra_km)} km)` : ''}</dt><dd>{naira(quote.data.pickup_fee)}</dd></div>}
              {isAway && <div><dt>Home drop-off{quote.data.dropoff_extra_km ? ` (+${Math.round(quote.data.dropoff_extra_km)} km)` : ''}</dt><dd>{naira(quote.data.dropoff_fee)}</dd></div>}
              <div className="quote-total"><dt>Total</dt><dd>{naira(quote.data.total)}</dd></div>
            </dl>
          )}
        </div>
      )}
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
        <button type="submit" className="btn btn-primary" disabled={busy || !priced}>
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

/** Paystack's own checkout page: card, bank transfer or USSD. The ticket updates when Paystack confirms. */
function PaystackPay({ ticket }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function pay() {
    setBusy(true)
    setError('')
    try {
      const result = await startPaystackPayment(ticket.id)
      if (result.authorization_url) window.location.assign(result.authorization_url)
      else window.location.reload()
    } catch (err) {
      setError(err.message || 'Could not open Paystack.')
      setBusy(false)
    }
  }
  return (
    <div className="card card-outline stack stack-sm">
      <p className="small">Pay <strong className="money">{naira(ticket.due_now)}</strong> securely with Paystack:
        card, bank transfer or USSD. Your ticket updates as soon as the payment goes through.</p>
      <Alert tone="error">{error}</Alert>
      <div>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={pay}>
          {busy ? 'Opening Paystack…' : `Pay ${naira(ticket.due_now)} with Paystack`}
        </button>
      </div>
    </div>
  )
}

function PayPanel({ ticket, payment, onPaid }) {
  const [method, setMethod] = useState('transfer')
  if (payment.paystack && payment.instant) {
    return (
      <PayTabs paystack={<PaystackPay ticket={ticket} />}
        account={(off) => <AccountPay ticket={ticket} onPaid={onPaid} onUnavailable={off} />} />
    )
  }
  if (payment.paystack) return <PaystackPay ticket={ticket} />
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

function AccountPay({ ticket, onPaid, onUnavailable }) {
  const checkPaid = useCallback(
    () => getMyTickets().then((data) => {
      const now = data.bookings.find((b) => b.id === ticket.id)
      return Boolean(now && now.amount_paid !== ticket.amount_paid)
    }),
    [ticket.id, ticket.amount_paid],
  )
  return (
    <InstantTransfer amount={ticket.due_now} checkPaid={checkPaid} onPaid={onPaid}
      paidText="Payment received. Your ticket is updated." onUnavailable={onUnavailable} />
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
      <PlaceField label="Address or landmark" placeholder="e.g. 12 Ajilosun Street, blue gate opposite First Bank"
        address={address} onAddress={setAddress} pin={pin} onPin={setPin} center={ADO_EKITI} end="pickup" allowHere />
      <div className="row">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Save address'}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <p className="muted small">You can change it until 2 hours before departure, if the price stays the same.</p>
    </form>
  )
}

export function TicketCard({ ticket, payment, onChanged }) {
  const dep = ticket.departure
  const [paying, setPaying] = useState(ticket.status === 'awaiting_payment')
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A car hire is paid once its driver has accepted; until then there's nothing to pay.
  const waitingForDriver = Boolean(dep.hire_hours) && dep.hire_status !== 'accepted'
  const owes = !waitingForDriver && Number(ticket.due_now) > 0 && ['awaiting_payment', 'reserved'].includes(ticket.status)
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
          <div>{dep.hire_hours
            ? <StatusBadge kind="hire" status={waitingForDriver && ticket.status === 'awaiting_payment' ? 'finding' : ticket.status} />
            : <StatusBadge kind="ticket" status={ticket.status} />}</div>
          <h3 className="travel-route">
            {dep.hire_hours ? `Car by the hour · ${dep.hire_hours} hours`
              : <>{dep.origin} <ArrowRight size={18} aria-label="to" /> {dep.destination}</>}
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
        {ticket.dropoff_mode === 'home' && (
          <div><dt><Home size={15} aria-hidden="true" /> Home drop-off</dt><dd>{ticket.dropoff_address}</dd></div>
        )}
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
      {ticket.status === 'awaiting_payment' && ticket.hold_expires_at && !waitingForDriver && (
        <Alert tone="warning">Pay {naira(ticket.due_now)} by {travelTime(ticket.hold_expires_at)}
          {dep.hire_hours ? ' to keep your driver.' : ' to keep your seat.'}</Alert>
      )}
      {waitingForDriver && ['awaiting_payment'].includes(ticket.status) && (
        <p className="muted small">You’ll pay {naira(ticket.due_now)} with Paystack once a driver accepts. Nothing is charged before then.</p>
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
      {!['cancelled', 'expired'].includes(ticket.status) && (
        <div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => downloadFile(
            `/api/v1/travel/bookings/${ticket.id}/ticket.pdf`, `EkiMove-ticket-${ticket.ticket_code}.pdf`,
          ).catch((err) => setError(err.message || 'Could not download the ticket.'))}>
            <Download size={16} aria-hidden="true" /> Download ticket (PDF)
          </button>
        </div>
      )}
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

/** Hours from now, in Nigerian time, as the value of a datetime-local input (times are always Nigerian time). */
function localMin(hours) {
  // Rounded up to the next quarter hour: a 15-minute time box counts its steps from this value,
  // so an odd minute here would make ordinary times like 10:00 invalid.
  const quarter = 15 * 60 * 1000
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(Math.ceil((Date.now() + hours * 3600 * 1000 + quarter) / quarter) * quarter))
  const get = (type) => parts.find((p) => p.type === type)?.value
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

/** A private car at the passenger's own day and time; EkiMove gives the trip to a free car. */
function PrivateHire({ user, company, onBooked }) {
  const [data, setData] = useState(null)
  const [routeId, setRouteId] = useState(null)
  const [when, setWhen] = useState('')
  const [check, setCheck] = useState({ state: 'idle', departure: null, error: '' })
  useEffect(() => {
    let live = true
    getPrivateRoutes().then((d) => live && setData(d)).catch(() => {})
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (!routeId || !when) return undefined
    let live = true
    const timer = window.setTimeout(() => {
      setCheck({ state: 'checking', departure: null, error: '' })
      checkPrivateCar(routeId, when)
        .then((res) => live && setCheck({ state: res.available ? 'free' : 'busy', departure: res.departure, error: '' }))
        .catch((err) => live && setCheck({ state: 'error', departure: null, error: err.message || 'Could not check.' }))
    }, 300)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [routeId, when])
  if (!data?.enabled) return null
  const route = data.routes.find((r) => r.id === routeId)
  const minNotice = data.min_notice_hours || 6
  return (
    <section className="stack private-hire" aria-labelledby="hire-title">
      <h2 id="hire-title" className="section-title title-with-icon"><Car size={20} aria-hidden="true" /> Book a private car</h2>
      <p className="muted">The whole car for you and your group, on the day and time you choose. Book at least {minNotice} hours ahead.</p>
      <div className="hire-routes" role="group" aria-label="Where are you going?">
        {data.routes.map((r) => (
          <button key={r.id} type="button" className="hire-route" aria-pressed={routeId === r.id} onClick={() => setRouteId(r.id)}>
            <span className="muted small">From {r.origin} to</span>
            <span className="hire-dest">{r.destination}</span>
            <span className="money">{naira(r.price)}</span>
            <span className="muted small">whole car</span>
          </button>
        ))}
      </div>
      {route && (
        <label className="field">
          <span className="field-label">When do you want to leave? (Nigerian time)</span>
          <input className="input" type="datetime-local" min={localMin(minNotice)} step={900} value={when}
            onChange={(event) => setWhen(event.target.value)} />
        </label>
      )}
      {route && when && (
        <div role="status">
          {check.state === 'checking' && <p className="muted small">Checking for a free car…</p>}
          {check.state === 'busy' && <Alert tone="warning">No private car is free at that time. Try another time, or call EkiMove.</Alert>}
          {check.state === 'error' && <Alert tone="error">{check.error}</Alert>}
        </div>
      )}
      {route && when && check.state === 'free' && check.departure && (
        <article className="card stack">
          <p className="small"><strong>{route.origin} to {route.destination}</strong> · {travelTime(check.departure.departs_at)} · a verified EkiMove driver and car</p>
          <BookingForm key={`${routeId}-${when}`} departure={check.departure} user={user} company={company}
            hire={{ route_id: routeId, departs_at: when }}
            onClose={() => setWhen('')} onBooked={() => { setWhen(''); setRouteId(null); onBooked() }} />
        </article>
      )}
    </section>
  )
}

/** Time of day in Nigerian time, e.g. "8:30 AM". */
function clockTime(hhmm) {
  const [h, m] = (hhmm || '07:00').split(':').map(Number)
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** Shared seats on any day the passenger picks: they join (or start) that day's shared trip. */
function SharedAnyDay({ data, user, company, onBooked }) {
  const [routeId, setRouteId] = useState(null)
  const [day, setDay] = useState('')
  const [check, setCheck] = useState({ state: 'idle', departure: null, joining: false, error: '' })
  useEffect(() => {
    if (!routeId || !day) return undefined
    let live = true
    const timer = window.setTimeout(() => {
      setCheck({ state: 'checking', departure: null, joining: false, error: '' })
      checkSharedDay(routeId, day)
        .then((res) => live && setCheck({ state: res.available ? 'open' : 'full', departure: res.departure,
          joining: res.joining, error: '' }))
        .catch((err) => live && setCheck({ state: 'error', departure: null, joining: false, error: err.message || 'Could not check.' }))
    }, 300)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [routeId, day])
  const routes = (data?.routes || []).filter((r) => r.seat_price != null)
  if (!data?.shared_enabled || routes.length === 0) return null
  const route = routes.find((r) => r.id === routeId)
  return (
    <section className="stack private-hire" aria-labelledby="shared-day-title">
      <h2 id="shared-day-title" className="section-title title-with-icon"><Users size={20} aria-hidden="true" /> Book a shared seat on any day</h2>
      <p className="muted">Pay only for your seat. Choose where you’re going and the day you want to travel.</p>
      <div className="hire-routes" role="group" aria-label="Where are you going?">
        {routes.map((r) => (
          <button key={r.id} type="button" className="hire-route" aria-pressed={routeId === r.id} onClick={() => setRouteId(r.id)}>
            <span className="muted small">From {r.origin} to</span>
            <span className="hire-dest">{r.destination}</span>
            <span className="money">{naira(r.seat_price)}</span>
            <span className="muted small">per seat</span>
          </button>
        ))}
      </div>
      {route && (
        <label className="field">
          <span className="field-label">Which day do you want to travel?</span>
          <input className="input" type="date" min={localMin(0).slice(0, 10)} value={day}
            onChange={(event) => setDay(event.target.value)} />
          <span className="field-hint">Leaves about {clockTime(route.shared_time)} from {route.pickup_spot}.</span>
        </label>
      )}
      {route && day && (
        <div role="status">
          {check.state === 'checking' && <p className="muted small">Checking seats…</p>}
          {check.state === 'full' && <Alert tone="warning">Seats for that day aren’t available. Try another day, or call EkiMove.</Alert>}
          {check.state === 'error' && <Alert tone="error">{check.error}</Alert>}
        </div>
      )}
      {route && day && check.state === 'open' && check.departure && (
        <article className="card stack">
          <p className="small"><strong>{route.origin} to {route.destination}</strong> · {travelTime(check.departure.departs_at)}
            {' '}· {check.departure.seats_left} seat{check.departure.seats_left === 1 ? '' : 's'} left</p>
          <p className="muted small">
            {check.joining ? 'You’ll join other passengers already booked for this day. ' : ''}
            EkiMove confirms your verified driver and car before the trip. If the time has to change, we’ll tell you
            straight away, and you can cancel for a refund if it doesn’t suit you.
          </p>
          <BookingForm key={`${routeId}-${day}-${check.departure.id}`} departure={check.departure} user={user} company={company}
            hire={{ route_id: routeId, date: day }}
            onClose={() => setDay('')} onBooked={() => { setDay(''); setRouteId(null); onBooked() }} />
        </article>
      )}
    </section>
  )
}

function SharedDayLoader(props) {
  const [data, setData] = useState(null)
  useEffect(() => {
    let live = true
    getPrivateRoutes().then((d) => live && setData(d)).catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return <SharedAnyDay data={data} {...props} />
}

const STATUS_LABEL = { open: 'Waiting for the driver', offered: 'Offer received', booked: 'Booked', declined: 'Declined', cancelled: 'Cancelled' }

function RequestCard({ request, user, company, onChanged }) {
  const [open, setOpen] = useState(request.status === 'offered')
  const [offer, setOffer] = useState(null)
  const [error, setError] = useState('')
  const live = ['open', 'offered'].includes(request.status)
  async function accept() {
    setError('')
    try {
      const res = await getRequestOffer(request.id)
      if (!res.available) {
        setError('The driver has been booked for another trip at that time. Ask them for a new time.')
        return
      }
      setOffer(res.departure)
    } catch (err) {
      setError(err.message || 'Could not open the offer.')
    }
  }
  return (
    <article className="card stack stack-sm">
      <div className="row row-between">
        <div>
          <strong>{request.origin} to {request.destination}</strong>
          <p className="muted small">{request.driver.first_name} · {request.driver.vehicle_name} · asked for {travelTime(request.wanted_at)}</p>
        </div>
        <span className={`status-chip ${request.status}`}>{STATUS_LABEL[request.status]}</span>
      </div>
      {request.offer && request.status === 'offered' && !offer && (
        <div className="offer-box">
          <p><strong>Offer: {naira(request.offer.price)} for the whole car</strong></p>
          <p className="small">{travelTime(request.offer.departs_at)}{request.offer.pickup ? ` · Pickup: ${request.offer.pickup}` : ''}</p>
          <div className="row">
            <button type="button" className="btn btn-primary btn-sm" onClick={accept}>Accept and book</button>
          </div>
        </div>
      )}
      <Alert tone="error">{error}</Alert>
      {offer && (
        <BookingForm departure={offer} user={user} company={company} hire={{ request_id: request.id }}
          onClose={() => setOffer(null)} onBooked={() => { setOffer(null); onChanged(true) }} />
      )}
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide messages' : `Messages (${request.messages.length})`}
      </button>
      {open && (
        <RequestChat request={request} canSend={live}
          onSend={async (body) => { await sendRequestMessage(request.id, body); onChanged() }} />
      )}
      {live && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={async () => { await cancelPrivateRequest(request.id); onChanged() }}>
          Cancel request
        </button>
      )}
    </article>
  )
}

/** Drivers EkiMove lists for private trips: message one for any date, time or destination. */
const SHOW_DRIVERS = 4
/** "emmanuel" -> "Emmanuel", as drivers sometimes type their names in lower case. */
const nameCase = (name) => (name || '').replace(/\b\p{L}/gu, (c) => c.toUpperCase())

/** Message one of EkiMove's trusted drivers about a trip that isn't listed: a travel trip (kind "travel")
 * or a car ride anywhere in Ekiti (kind "ride"). */
export function MessageDriver({ user, company, onBooked, kind = 'travel' }) {
  const ride = kind === 'ride'
  const [drivers, setDrivers] = useState(null)
  const [requests, setRequests] = useState([])
  const [asking, setAsking] = useState(null)
  const [showAll, setShowAll] = useState(false)
  const [form, setForm] = useState({ origin: '', destination: '', when: '', seats: 1, message: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const refresh = useCallback(() => Promise.all([getMessageDrivers(), getMyPrivateRequests()])
    .then(([d, r]) => { setDrivers(d); setRequests(r) }).catch(() => {}), [])
  useEffect(() => {
    let live = true
    Promise.all([getMessageDrivers(), getMyPrivateRequests()])
      .then(([d, r]) => { if (live) { setDrivers(d); setRequests(r) } }).catch(() => {})
    return () => {
      live = false
    }
  }, [])
  // The request form opens as a full-screen panel, so it's never hidden below the driver list.
  useEffect(() => {
    if (!asking) return undefined
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (event) => { if (event.key === 'Escape') setAsking(null) }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = before
      window.removeEventListener('keydown', onKey)
    }
  }, [asking])
  const waiting = requests.some((r) => ['open', 'offered'].includes(r.status))
  useEffect(() => {
    if (!waiting) return undefined
    const timer = window.setInterval(whenVisible(refresh), 10000)
    return () => window.clearInterval(timer)
  }, [waiting, refresh])
  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await createPrivateRequest({
        driver_id: asking.driver_id, destination: form.destination.trim(), wanted_at: form.when,
        seats: Number(form.seats), message: form.message.trim(), kind,
        ...(ride ? { origin: form.origin.trim() || 'Ado-Ekiti' } : {}),
      })
      setAsking(null)
      setForm({ origin: '', destination: '', when: '', seats: 1, message: '' })
      refresh()
    } catch (err) {
      setError(err.message || 'Could not send your request.')
    } finally {
      setBusy(false)
    }
  }
  if (!drivers?.enabled && requests.length === 0) return null
  const shownRequests = requests.filter((r) => r.status !== 'cancelled' && (r.kind || 'travel') === kind).slice(0, 6)
  return (
    <section className="stack" aria-labelledby="msg-title">
      <h2 id="msg-title" className="section-title title-with-icon"><Users size={20} aria-hidden="true" />
        {ride ? ' Going somewhere not listed? Message a driver' : ' Message a driver'}</h2>
      <p className="muted">{ride
        ? 'Anywhere in Ekiti, any day and time. Tell one of EkiMove’s trusted drivers where you’re going. When you agree a price in the chat, the driver sends an offer and you book and pay in the app.'
        : 'Need another day, time or place? Message one of EkiMove’s trusted drivers. When you agree, the driver sends an offer and you book and pay in the app.'}</p>
      {shownRequests.map((r) => (
        <RequestCard key={r.id} request={r} user={user} company={company}
          onChanged={(booked) => { refresh(); if (booked) onBooked() }} />
      ))}
      {drivers?.enabled && (
        <div className="driver-list">
          {(showAll ? drivers.drivers : drivers.drivers.slice(0, SHOW_DRIVERS)).map((d) => (
            <div key={d.driver_id} className="card driver-pick">
              <div>
                <strong>{nameCase(d.first_name)}</strong>
                {d.rating ? <span className="muted small"> · <Star size={13} aria-hidden="true" /> {Number(d.rating).toFixed(1)}</span> : <span className="muted small"> · New driver</span>}
                <p className="muted small">{d.vehicle_name} · up to {Math.min(4, d.seats)} passengers</p>
              </div>
              {d.available
                ? <button type="button" className="btn btn-sm" onClick={() => { setAsking(d); setError('') }}>Message</button>
                : <span className="muted small">On a trip</span>}
            </div>
          ))}
          {drivers.drivers.length > SHOW_DRIVERS && (
            <button type="button" className="btn btn-block" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Show fewer drivers' : `Show all ${drivers.drivers.length} drivers`}
            </button>
          )}
        </div>
      )}
      {asking && (
        <div className="pin-sheet" role="dialog" aria-modal="true" aria-labelledby="ask-driver-title">
        <header className="pin-sheet-head">
          <h2 id="ask-driver-title">Message {nameCase(asking.first_name)}{ride ? ' for a car ride' : ''}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => setAsking(null)}><X size={20} /></button>
        </header>
        <form className="stack ask-driver-form" onSubmit={submit}>
          <p className="muted small">{asking.vehicle_name} · up to {Math.min(4, asking.seats)} passengers.
            {' '}Tell {nameCase(asking.first_name)} where and when. You’ll chat here in the app, and when you agree, they send you an offer to book and pay.</p>
          <Alert tone="error">{error}</Alert>
          {ride && (
            <label className="field"><span className="field-label">Where from?</span>
              <input className="input" required minLength={2} maxLength={80} value={form.origin}
                onChange={(e) => setForm((f) => ({ ...f, origin: e.target.value }))} placeholder="e.g. Ajilosun, Ado-Ekiti" />
            </label>
          )}
          <label className="field"><span className="field-label">Where to?</span>
            <input className="input" required minLength={2} maxLength={120} value={form.destination} list="msg-cities"
              onChange={(e) => setForm((f) => ({ ...f, destination: e.target.value }))}
              placeholder={ride ? 'e.g. Ikere-Ekiti, Ikole, Oye, EKSU' : 'e.g. Osogbo, Ilorin, Abuja'} />
            <datalist id="msg-cities">{(ride
              ? ['Ikere-Ekiti', 'Ijero-Ekiti', 'Ikole-Ekiti', 'Oye-Ekiti', 'Ise-Ekiti', 'Efon-Alaaye', 'Aramoko-Ekiti', 'Emure-Ekiti', 'Iyin-Ekiti', 'Igede-Ekiti', 'Ido-Ekiti', 'Omuo-Ekiti']
              : ['Akure', 'Ibadan', 'Lagos', 'Osogbo', 'Ilorin', 'Abuja', 'Ikere-Ekiti', 'Ijero-Ekiti']).map((c) => <option key={c} value={c} />)}</datalist>
          </label>
          <label className="field"><span className="field-label">When do you want to leave? (Nigerian time)</span>
            <input className="input" type="datetime-local" required min={localMin(1)} step={900} value={form.when}
              onChange={(e) => setForm((f) => ({ ...f, when: e.target.value }))} /></label>
          <label className="field"><span className="field-label">How many people?</span>
            <select className="select" value={form.seats} onChange={(e) => setForm((f) => ({ ...f, seats: e.target.value }))}>
              {[1, 2, 3, 4].filter((n) => n <= asking.seats).map((n) => <option key={n} value={n}>{n}</option>)}
            </select></label>
          <label className="field"><span className="field-label">Message (optional)</span>
            <textarea className="input" rows={2} maxLength={600} value={form.message}
              onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))} placeholder="Where you are, luggage, anything the driver should know" /></label>
          <div className="row">
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setAsking(null)}>Cancel</button>
          </div>
        </form>
        </div>
      )}
    </section>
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

  // Back from checkout (Interswitch: ?ticket=…&txnref=…, Paystack: ?paid=…): check the payment now.
  const returnedTicket = searchParams.get('txnref') ? Number(searchParams.get('ticket'))
    : Number(searchParams.get('paid')) || 0
  useEffect(() => {
    if (!returnedTicket) return undefined
    let active = true
    verifyTicketCard(returnedTicket)
      .then((result) => {
        if (!active) return
        setNotice(Number(result.credited) > 0 ? 'Payment received. Your ticket is updated.'
          : 'We haven’t received the payment yet. If you paid, it will show here within a few minutes.')
        load()
      })
      .catch(() => active && setNotice('We couldn’t check the payment just now. If you paid, it will show here soon.'))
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
  // Car-by-the-hour bookings live on the hire page and My rides, not here.
  const seats = tickets.list.filter((t) => !t.departure?.hire_hours)
  const current = seats.filter((t) => ['awaiting_payment', 'reserved', 'paid'].includes(t.status))
  const past = seats.filter((t) => !['awaiting_payment', 'reserved', 'paid'].includes(t.status)).slice(0, 5)

  return (
    <AppShell title="Travel"
      description="Book a seat or the whole car to other cities, with a verified EkiMove driver. Your ticket comes by email.">
      <div className="stack stack-lg">
        <Alert tone="error">{error}</Alert>
        <Alert tone="info">{notice}</Alert>

        {current.length > 0 && (
          <section className="stack" aria-labelledby="tickets-title">
            <h2 id="tickets-title" className="section-title title-with-icon"><Ticket size={20} aria-hidden="true" /> Your tickets</h2>
            {current.map((t) => <TicketCard key={t.id} ticket={t} payment={tickets.payment} onChanged={load} />)}
          </section>
        )}

        <SharedDayLoader user={user} company={departures.company}
          onBooked={() => { load(); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />

        <PrivateHire user={user} company={departures.company} onBooked={() => { load(); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />

        <MessageDriver user={user} company={departures.company} onBooked={() => { load(); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />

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
              <p className="muted">No trips are open for booking yet. Check back soon for new dates.</p>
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
