import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Download, Plus, Send } from 'lucide-react'
import AdminShell from '../../layouts/AdminShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import PlaceField from '../../components/travel/PlaceField.jsx'
import RequestChat from '../../components/travel/RequestChat.jsx'
import { apiRequest, downloadFile } from '../../services/authService.js'
import {
  adminCheckIn, adminDepartures, addAdminPrivateCar, createDeparture, getAdminPrivateCars, getAdminPrivateDrivers,
  getAdminPrivateRequests, getAdminPrivateRoutes, getManifest, setAdminPrivateDriver,
  getTravelOptions, saveAdminPrivateRoute, setAdminPrivateCar, setTravelOptions, getTravelReport, markTravelRefundPaid,
  messageTravellers, recordTravelPayment, setDepartureStatus, updateDeparture,
  getAdminHire, saveHireSettings, setHireDriver, assignHireDriver,
} from '../../services/travelService.js'
import { formatNaira } from '../../utils/format.js'
import { travelTime } from '../../utils/travel.js'

const naira = (value) => formatNaira(value, { decimals: 0 })
const SCHOOLS = ['Ado-Ekiti', 'EKSU', 'FUOYE', 'FUTIA']
const CITIES = ['Lagos', 'Ibadan', 'Akure', 'Osogbo', 'Abuja']
const EMPTY = {
  origin: 'Ado-Ekiti', pickup_spot: '', destination: '', drop_off: '', departs_at: '', seats_total: 4,
  price_per_seat: '', private_price: '', sell_seats: true, home_pickup_fee: '', home_pickup_per_km: '250', home_pickup_max_km: 40,
  drop_off_latitude: '', drop_off_longitude: '', home_dropoff_fee: '', home_dropoff_per_km: '250', home_dropoff_max_km: 30, allow_deposit: true, deposit_percent: 30, balance_due_hours: 0, refund_cutoff_hours: 24,
  operator_name: '', driver_id: '', vehicle_id: '', notes: '',
}

/** ISO (UTC) to the value a datetime-local input wants, in Nigerian time. */
function localInput(iso) {
  if (!iso) return ''
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso))
  const get = (type) => parts.find((p) => p.type === type)?.value
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

/** Route details from an earlier departure: everything except the driver, car and time. */
function routeFrom(dep) {
  const num = (v) => (v == null ? '' : Number(v))
  return {
    origin: dep.origin, pickup_spot: dep.pickup_spot, destination: dep.destination, drop_off: dep.drop_off || '',
    price_per_seat: num(dep.price_per_seat), private_price: num(dep.private_price), sell_seats: dep.sell_seats !== false,
    home_pickup_fee: num(dep.home_pickup_fee), home_pickup_per_km: num(dep.home_pickup_per_km),
    home_pickup_max_km: dep.home_pickup_max_km ?? 40,
    drop_off_latitude: dep.drop_off_latitude ?? '', drop_off_longitude: dep.drop_off_longitude ?? '',
    home_dropoff_fee: num(dep.home_dropoff_fee), home_dropoff_per_km: num(dep.home_dropoff_per_km),
    home_dropoff_max_km: dep.home_dropoff_max_km ?? 30,
    allow_deposit: dep.allow_deposit !== false, deposit_percent: dep.deposit_percent ?? 30,
    balance_due_hours: dep.balance_due_hours ?? 0, refund_cutoff_hours: dep.refund_cutoff_hours ?? 24, notes: dep.notes || '',
  }
}

/** One saved route per destination and drop-off point, from the newest departure that used it. */
function savedRoutes(rows) {
  const seen = new Map()
  for (const dep of [...rows].sort((a, b) => b.id - a.id)) {
    if (dep.private_route_id || dep.private_request_id) continue
    const key = `${dep.origin}|${dep.pickup_spot}|${dep.destination}|${dep.drop_off || ''}|${dep.kind}`
    if (!seen.has(key)) seen.set(key, dep)
  }
  return [...seen.values()].sort((a, b) => a.destination.localeCompare(b.destination))
}

function DepartureForm({ initial, drivers, onSaved, onCancel, templates = [] }) {
  const [form, setForm] = useState(() => (initial ? {
    ...EMPTY, ...initial, departs_at: localInput(initial.departs_at), drop_off: initial.drop_off || '',
    operator_name: initial.operator_name || '', notes: initial.notes || '', driver_id: initial.driver_id || '',
    vehicle_id: initial.vehicle_id || '', price_per_seat: Number(initial.price_per_seat),
    private_price: initial.private_price == null ? '' : Number(initial.private_price),
    sell_seats: initial.sell_seats !== false,
    home_pickup_fee: initial.home_pickup_fee == null ? '' : Number(initial.home_pickup_fee),
    home_pickup_per_km: initial.home_pickup_per_km == null ? '' : Number(initial.home_pickup_per_km),
    drop_off_latitude: initial.drop_off_latitude ?? '', drop_off_longitude: initial.drop_off_longitude ?? '',
    home_dropoff_fee: initial.home_dropoff_fee == null ? '' : Number(initial.home_dropoff_fee),
    home_dropoff_per_km: initial.home_dropoff_per_km == null ? '' : Number(initial.home_dropoff_per_km),
  } : EMPTY))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (key) => (event) => {
    const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value
    setForm((f) => ({ ...f, [key]: value, ...(key === 'driver_id' ? { vehicle_id: '' } : {}) }))
  }
  const driver = drivers.find((d) => String(d.driver_id) === String(form.driver_id))
  // Choosing a vehicle sells all its passenger seats by default (a car's 4, a bus's 18).
  const chooseVehicle = (event) => {
    const vehicle = (driver?.buses || []).find((v) => String(v.vehicle_id) === event.target.value)
    setForm((f) => ({
      ...f, vehicle_id: event.target.value,
      ...(vehicle ? { seats_total: vehicle.seats } : {}),
      ...(vehicle?.kind === 'bus' ? { private_price: '', home_pickup_fee: '', home_dropoff_fee: '' } : {}),
    }))
  }
  const chosen = (driver?.buses || []).find((v) => String(v.vehicle_id) === String(form.vehicle_id))
  const isBus = chosen?.kind === 'bus'
  const fullCar = Number(form.price_per_seat) * Number(form.seats_total)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const body = {
      ...form, seats_total: Number(form.seats_total), price_per_seat: String(form.price_per_seat),
      private_price: isBus || form.private_price === '' ? null : String(form.private_price),
      sell_seats: isBus || form.private_price === '' ? true : form.sell_seats,
      home_pickup_fee: isBus || form.private_price === '' || form.home_pickup_fee === '' ? null : String(form.home_pickup_fee),
      home_pickup_per_km: form.home_pickup_per_km === '' ? null : String(form.home_pickup_per_km),
      home_pickup_max_km: Number(form.home_pickup_max_km) || 40,
      drop_off_latitude: form.drop_off_latitude === '' ? null : Number(form.drop_off_latitude),
      drop_off_longitude: form.drop_off_longitude === '' ? null : Number(form.drop_off_longitude),
      home_dropoff_fee: isBus || form.private_price === '' || form.home_dropoff_fee === '' ? null : String(form.home_dropoff_fee),
      home_dropoff_per_km: form.home_dropoff_per_km === '' ? null : String(form.home_dropoff_per_km),
      home_dropoff_max_km: Number(form.home_dropoff_max_km) || 30,
      deposit_percent: Number(form.deposit_percent), balance_due_hours: Number(form.balance_due_hours),
      refund_cutoff_hours: Number(form.refund_cutoff_hours), drop_off: form.drop_off || null,
      operator_name: form.operator_name || null, notes: form.notes || null,
      driver_id: form.driver_id ? Number(form.driver_id) : null, vehicle_id: form.vehicle_id ? Number(form.vehicle_id) : null,
    }
    for (const key of ['id', 'seats_left', 'status']) delete body[key]
    const allowed = Object.keys(EMPTY)
    try {
      const clean = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)))
      const saved = initial ? await updateDeparture(initial.id, clean) : await createDeparture(clean)
      onSaved(saved)
    } catch (err) {
      setError(err.message || 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card stack" onSubmit={submit} aria-label={initial ? 'Edit departure' : 'New departure'}>
      <h2 className="section-title">{initial ? 'Edit departure' : 'New departure'}</h2>
      <Alert tone="error">{error}</Alert>
      {!initial && templates.length > 0 && (
        <label className="field template-pick">
          <span className="field-label">Fill from a saved route</span>
          <select className="select" defaultValue="" onChange={(event) => {
            const dep = templates.find((t) => String(t.id) === event.target.value)
            if (dep) setForm((f) => ({ ...f, ...routeFrom(dep) }))
          }}>
            <option value="">Choose a route to copy its prices, pickup and drop-off…</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.destination}{t.drop_off ? ` (${t.drop_off})` : ''} · {t.kind === 'bus' ? 'bus' : 'car'} · {naira(t.price_per_seat)} a seat
                {t.private_price ? ` · ${naira(t.private_price)} whole car` : ''}
              </option>
            ))}
          </select>
          <span className="field-hint">Then choose the driver, the car and the date and time. You can still change anything.</span>
        </label>
      )}
      <datalist id="travel-schools">{SCHOOLS.map((s) => <option key={s} value={s} />)}</datalist>
      <datalist id="travel-cities">{CITIES.map((s) => <option key={s} value={s} />)}</datalist>
      <div className="form-grid">
        <label className="field"><span className="field-label">From (town or school)</span>
          <input className="input" list="travel-schools" required minLength={2} maxLength={80} value={form.origin} onChange={set('origin')} /></label>
        <label className="field"><span className="field-label">Pickup spot</span>
          <input className="input" required minLength={3} maxLength={160} value={form.pickup_spot} onChange={set('pickup_spot')} /></label>
        <label className="field"><span className="field-label">To (city)</span>
          <input className="input" list="travel-cities" required minLength={2} maxLength={80} value={form.destination} onChange={set('destination')} /></label>
        <label className="field"><span className="field-label">Drop-off (optional)</span>
          <input className="input" maxLength={160} value={form.drop_off} onChange={set('drop_off')} placeholder="e.g. Ojota park" /></label>
        <label className="field"><span className="field-label">Leaves at (Nigerian time)</span>
          <input className="input" type="datetime-local" required value={form.departs_at} onChange={set('departs_at')} /></label>
        <label className="field"><span className="field-label">Price per seat (₦)</span>
          <input className="input" type="number" min="0" step="50" required value={form.price_per_seat} onChange={set('price_per_seat')} /></label>
        <label className="field"><span className="field-label">Driver (optional for now)</span>
          <select className="select" value={form.driver_id} onChange={set('driver_id')}>
            <option value="">Not chosen yet</option>
            {drivers.map((d) => <option key={d.driver_id} value={d.driver_id}>{d.name}</option>)}
          </select></label>
        <label className="field"><span className="field-label">Vehicle</span>
          <select className="select" value={form.vehicle_id} onChange={chooseVehicle} disabled={!driver}>
            <option value="">{driver ? 'Choose the vehicle' : 'Choose a driver first'}</option>
            {(driver?.buses || []).map((b) => (
              <option key={b.vehicle_id} value={b.vehicle_id}>
                {b.kind === 'bus' ? 'Bus' : 'Car'}{b.name ? `: ${b.name}` : ''} · {b.plate_number} ({b.seats} seats)
              </option>
            ))}
          </select></label>
        <label className="field"><span className="field-label">Seats for sale</span>
          <input className="input" type="number" min="1" max="80" required value={form.seats_total} onChange={set('seats_total')} /></label>
        {!isBus && (
          <label className="field"><span className="field-label">Whole-car price for a private trip (₦, optional)</span>
            <input className="input" type="number" min="0" step="50" value={form.private_price} onChange={set('private_price')}
              placeholder={fullCar > 0 ? String(fullCar) : 'Leave empty for seats only'} />
            <span className="field-hint">
              Lets one person book the whole car while no seats are sold.
              {fullCar > 0 ? ` All ${form.seats_total} seats come to ${naira(fullCar)}; a fair private price is about that.` : ''}
              {' '}Leave empty to sell seats only.
            </span></label>
        )}
        {!isBus && form.private_price !== '' && (
          <label className="check-row">
            <input type="checkbox" checked={form.sell_seats} onChange={(e) => setForm((f) => ({ ...f, sell_seats: e.target.checked }))} />
            <span>Also sell single seats (shared car). Untick to offer this car as a private trip only.</span>
          </label>
        )}
        {!isBus && form.private_price !== '' && (
          <label className="field"><span className="field-label">Home pickup fee in Ado-Ekiti (₦, optional)</span>
            <input className="input" type="number" min="0" step="50" value={form.home_pickup_fee} onChange={set('home_pickup_fee')}
              placeholder="1500" />
            <span className="field-hint">
              Private trips only. The driver collects the group at their address and keeps all of this fee for fuel.
              Leave empty if everyone meets at the pickup point.
            </span></label>
        )}
        {!isBus && form.private_price !== '' && form.home_pickup_fee !== '' && (
          <div className="form-grid-2">
            <label className="field"><span className="field-label">Outside Ado-Ekiti: extra per km (₦)</span>
              <input className="input" type="number" min="0" step="10" value={form.home_pickup_per_km} onChange={set('home_pickup_per_km')} placeholder="250" />
              <span className="field-hint">Empty = Ado-Ekiti only.</span></label>
            <label className="field"><span className="field-label">Furthest pickup (km by road)</span>
              <input className="input" type="number" min="15" max="150" value={form.home_pickup_max_km} onChange={set('home_pickup_max_km')} /></label>
          </div>
        )}
        {!isBus && form.private_price !== '' && (
          <div className="stack stack-sm dropoff-setup">
            <label className="field"><span className="field-label">Home drop-off fee at the destination (₦, optional)</span>
              <input className="input" type="number" min="0" step="50" value={form.home_dropoff_fee} onChange={set('home_dropoff_fee')}
                placeholder={form.destination === 'Lagos' ? '3000' : '2000'} />
              <span className="field-hint">
                Takes a private group on to their address. Covers the first 5 km from the drop-off point; the driver keeps it all.
                Leave empty for drop-off point only.
              </span></label>
            {form.home_dropoff_fee !== '' && (
              <>
                <div className="form-grid-2">
                  <label className="field"><span className="field-label">Extra per km after 5 km (₦)</span>
                    <input className="input" type="number" min="0" step="10" value={form.home_dropoff_per_km} onChange={set('home_dropoff_per_km')}
                      placeholder={form.destination === 'Lagos' ? '400' : '250'} /></label>
                  <label className="field"><span className="field-label">Furthest drop-off (km by road)</span>
                    <input className="input" type="number" min="5" max="150" value={form.home_dropoff_max_km} onChange={set('home_dropoff_max_km')} /></label>
                </div>
                <PlaceField label={`Pin the drop-off point${form.drop_off ? ` (${form.drop_off})` : ''}`} end="anywhere"
                  pin={form.drop_off_latitude !== '' ? { latitude: Number(form.drop_off_latitude), longitude: Number(form.drop_off_longitude) } : null}
                  onPin={(p) => setForm((f) => ({ ...f, drop_off_latitude: p ? p.latitude : '', drop_off_longitude: p ? p.longitude : '' }))}
                  center={form.drop_off_latitude !== '' ? { latitude: Number(form.drop_off_latitude), longitude: Number(form.drop_off_longitude) } : undefined}
                  hint={`Search "${form.drop_off || 'the drop-off point'}, ${form.destination || 'the city'}", then tap the exact spot. Home drop-offs are priced from here.`} />
              </>
            )}
          </div>
        )}
        <label className="field"><span className="field-label">Operator or company (optional)</span>
          <input className="input" maxLength={160} value={form.operator_name} onChange={set('operator_name')} /></label>
      </div>
      <label className="check-row">
        <input type="checkbox" checked={form.allow_deposit} onChange={set('allow_deposit')} />
        <span>Let travellers pay a deposit first</span>
      </label>
      <div className="form-grid">
        {form.allow_deposit && (
          <label className="field"><span className="field-label">Deposit (%)</span>
            <input className="input" type="number" min="10" max="100" value={form.deposit_percent} onChange={set('deposit_percent')} /></label>
        )}
        {form.allow_deposit && (
          <label className="field"><span className="field-label">Balance due (hours before leaving)</span>
            <input className="input" type="number" min="0" max="168" value={form.balance_due_hours} onChange={set('balance_due_hours')} />
            <span className="field-hint">0 = they pay the rest at the pickup point, before boarding.</span></label>
        )}
        <label className="field"><span className="field-label">Full refund if cancelled (hours before leaving)</span>
          <input className="input" type="number" min="0" max="336" value={form.refund_cutoff_hours} onChange={set('refund_cutoff_hours')} /></label>
      </div>
      <label className="field"><span className="field-label">Note for travellers (optional)</span>
        <textarea className="textarea" rows={2} maxLength={1000} value={form.notes} onChange={set('notes')}
          placeholder="e.g. One bag each. Arrive 30 minutes early." /></label>
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : initial ? 'Save changes' : 'Open for booking'}</button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

function Stat({ label, value }) {
  return <div className="stat"><p className="stat-label">{label}</p><p className="stat-value">{value}</p></div>
}

const OPTION_LABELS = [
  ['shared', 'Shared car', 'Passengers pay per seat'],
  ['private', 'Private car', 'Whole car, with home pickup where offered'],
  ['bus', 'Bus', 'Book a seat'],
]

/** Switch each way to book on or off for passengers. Bookings already made are kept. */
function BookingOptions({ onChanged }) {
  const [options, setOptions] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    getTravelOptions().then((o) => active && setOptions(o)).catch((err) => active && setError(err.message || 'Could not load.'))
    return () => {
      active = false
    }
  }, [])
  async function toggle(key) {
    setBusy(key)
    setError('')
    try {
      setOptions(await setTravelOptions({ ...options, [key]: !options[key] }))
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not save.')
    } finally {
      setBusy('')
    }
  }
  return (
    <section className="card stack stack-sm">
      <h2 className="section-title">Ways to book</h2>
      <p className="muted small">Switch any of these off to stop new bookings of that kind straight away. Tickets already booked are not affected.</p>
      <Alert tone="error">{error}</Alert>
      <div className="option-switches">
        {OPTION_LABELS.map(([key, label, hint]) => (
          <label key={key} className="option-switch">
            <input type="checkbox" role="switch" disabled={!options || Boolean(busy)} checked={Boolean(options?.[key])} onChange={() => toggle(key)} />
            <span>
              <strong>{label}</strong> <span className={options?.[key] ? 'on' : 'off'}>{options ? (options[key] ? 'On' : 'Off') : ''}</span>
              <span className="muted small">{hint}</span>
            </span>
          </label>
        ))}
      </div>
    </section>
  )
}

function DepartureCard({ dep, onOpen, onEdit, onChanged }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  async function change(status) {
    setBusy(status)
    setError('')
    try {
      onChanged(await setDepartureStatus(dep.id, status))
    } catch (err) {
      setError(err.message || 'Could not update.')
    } finally {
      setBusy('')
      setConfirm(false)
    }
  }
  return (
    <article className="card stack">
      <div className="row row-between" style={{ alignItems: 'flex-start', gap: 12 }}>
        <div className="stack stack-sm">
          <div><StatusBadge kind="departure" status={dep.status} /></div>
          <h3 className="travel-route">{dep.origin} <ArrowRight size={18} aria-label="to" /> {dep.destination}</h3>
          <p className="muted small">{travelTime(dep.departs_at, true)} · {dep.pickup_spot}</p>
          <p className="muted small">
            {dep.driver_name ? `${dep.driver_name}${dep.plate_number ? ` · ${dep.plate_number}` : ''}` : 'No driver yet'}
            {dep.operator_name ? ` · ${dep.operator_name}` : ''} · {naira(dep.price_per_seat)} a seat
            {dep.private_price ? ` · ${naira(dep.private_price)} whole car` : ''}
            {dep.home_pickup_fee ? ` · home pickup ${naira(dep.home_pickup_fee)}` : ''}
            {dep.home_dropoff_fee ? ` · home drop-off ${naira(dep.home_dropoff_fee)}` : ''}
          </p>
        </div>
      </div>
      <div className="stat-grid travel-stats">
        <Stat label="Seats booked" value={`${dep.seats_confirmed} / ${dep.seats_total}`} />
        <Stat label="Fully paid" value={dep.seats_fully_paid} />
        <Stat label="Waiting to pay" value={dep.seats_held} />
        <Stat label="Boarded" value={dep.seats_checked_in} />
        <Stat label="Collected" value={naira(dep.money_collected)} />
        <Stat label="Balances owed" value={naira(dep.balance_outstanding)} />
      </div>
      {dep.linked?.length > 0 && (
        <p className="small linked-car">
          {dep.car_taken
            ? `This car is booked for another trip (${dep.linked.filter((l) => l.booked).map((l) => `${l.destination}, ${travelTime(l.departs_at)}`).join('; ')}), so passengers can’t see this one.`
            : `The same car is also offered to ${dep.linked.map((l) => `${l.destination} (${travelTime(l.departs_at)})`).join(', ')}. The first booking takes the car and closes the others.`}
        </p>
      )}
      {dep.private_request_id
        ? <p className="small muted">Private trip agreed in the app chat between the passenger and the driver.</p>
        : dep.private_route_id
        ? <p className="small muted">Private hire booked by a passenger for their own time.</p>
        : dep.hire_hours
        ? <p className="small muted">Car by the hour: {dep.hire_hours} hour{dep.hire_hours === 1 ? '' : 's'}. {HIRE_STATUS[dep.hire_status] || ''}</p>
        : dep.shared_route_id
        ? (dep.driver_id
          ? <p className="small muted">Shared trip passengers booked for this day.</p>
          : <Alert tone="warning">Shared trip passengers booked for this day. Choose the car and driver with Edit. If you change the time, passengers are told.</Alert>)
        : !dep.sell_seats && <p className="small muted">Private trip only: single seats aren’t sold on this car.</p>}
      {dep.paused && <Alert tone="warning">Hidden from passengers: the way this trip is booked is switched off above.</Alert>}
      {Number(dep.refunds_due) > 0 && <Alert tone="warning">Refunds to send: {naira(dep.refunds_due)}</Alert>}
      <Alert tone="error">{error}</Alert>
      <div className="row">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpen(dep.id)}>Passenger list</button>
        {['open', 'closed'].includes(dep.status) && <button type="button" className="btn btn-sm" onClick={() => onEdit(dep)}>Edit</button>}
        {dep.status === 'open' && <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => change('closed')}>Stop bookings</button>}
        {dep.status === 'closed' && <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => change('open')}>Reopen bookings</button>}
        {['open', 'closed'].includes(dep.status) && <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => change('departed')}>Vehicle has left</button>}
        {dep.status === 'departed' && <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => change('completed')}>Arrived</button>}
        {['open', 'closed'].includes(dep.status) && (confirm ? (
          <button type="button" className="btn btn-danger btn-sm" disabled={Boolean(busy)} onClick={() => change('cancelled')}>
            Yes, cancel and refund everyone
          </button>
        ) : (
          <button type="button" className="btn btn-danger-outline btn-sm" onClick={() => setConfirm(true)}>Cancel trip</button>
        ))}
      </div>
    </article>
  )
}

function BookingRow({ row, onChanged }) {
  const [mode, setMode] = useState('')
  const [amount, setAmount] = useState(row.balance)
  const [method, setMethod] = useState('cash')
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(action) {
    setBusy(true)
    setError('')
    try {
      await action()
      setMode('')
      onChanged()
    } catch (err) {
      setError(err.message || 'Could not save.')
    } finally {
      setBusy(false)
    }
  }
  const owes = ['awaiting_payment', 'reserved', 'expired'].includes(row.status) && Number(row.balance) > 0
  return (
    <article className="card stack stack-sm manifest-row">
      <div className="row row-between" style={{ gap: 8 }}>
        <strong className="ticket-mini">{row.ticket_code}</strong>
        <div className="row" style={{ gap: 6 }}>
          {row.checked_in && <span className="badge badge-green">Boarded</span>}
          <StatusBadge kind="ticket" status={row.status} />
        </div>
      </div>
      <p><strong>{row.traveller_names.join(', ')}</strong> · {row.trip_type === 'private' ? `Private car (${row.seats} ${row.seats > 1 ? 'people' : 'person'})` : `${row.seats} seat${row.seats > 1 ? 's' : ''}`}</p>
      <p className="muted small">
        Booked by {row.booked_by} · {row.phone || 'no phone'}{row.matric_number ? ` · ${row.matric_number}` : ''}
        {row.kin_phone ? ` · Guardian ${row.kin_phone}` : ''}{row.share_with_school ? ' · Agreed to share with school' : ''}
      </p>
      {row.pickup_mode === 'home' && (
        <p className="small">
          Home pickup ({naira(row.pickup_fee)}): {row.pickup_address}
          {row.pickup_map_url && <> · <a href={row.pickup_map_url} target="_blank" rel="noreferrer">Map</a></>}
          {row.driver_on_way_at ? ' · Driver on the way' : ''}
        </p>
      )}
      {row.dropoff_mode === 'home' && (
        <p className="small">
          Home drop-off ({naira(row.dropoff_fee)}): {row.dropoff_address}
          {row.dropoff_map_url && <> · <a href={row.dropoff_map_url} target="_blank" rel="noreferrer">Map</a></>}
        </p>
      )}
      <p className="small">
        Paid {naira(row.amount_paid)} of {naira(row.amount_total)}
        {Number(row.balance) > 0 && ['reserved', 'awaiting_payment'].includes(row.status) ? ` · Balance ${naira(row.balance)}` : ''}
        {row.refund_status ? ` · Refund ${naira(row.refund_amount)} ${row.refund_status === 'paid' ? 'sent' : 'to send'}` : ''}
      </p>
      <Alert tone="error">{error}</Alert>
      {mode === 'pay' && (
        <div className="form-grid">
          <label className="field"><span className="field-label">Amount (₦)</span>
            <input className="input" type="number" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
          <label className="field"><span className="field-label">How</span>
            <select className="select" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option>
            </select></label>
          <label className="field"><span className="field-label">Reference (optional)</span>
            <input className="input" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} /></label>
        </div>
      )}
      {mode === 'refund' && (
        <label className="field"><span className="field-label">Transfer reference</span>
          <input className="input" minLength={3} maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} /></label>
      )}
      <div className="row">
        {owes && mode !== 'pay' && <button type="button" className="btn btn-sm" onClick={() => setMode('pay')}>Record payment</button>}
        {mode === 'pay' && (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy}
            onClick={() => run(() => recordTravelPayment(row.booking_id, { amount: String(amount), method, reference: reference || null }))}>
            Save payment
          </button>
        )}
        {row.refund_status === 'due' && mode !== 'refund' && <button type="button" className="btn btn-sm" onClick={() => setMode('refund')}>Refund sent</button>}
        {mode === 'refund' && (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || reference.trim().length < 3}
            onClick={() => run(() => markTravelRefundPaid(row.booking_id, reference.trim()))}>Save refund</button>
        )}
        {mode && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMode('')}>Close</button>}
      </div>
    </article>
  )
}

function Manifest({ id, onBack }) {
  const [data, setData] = useState(null)
  const [code, setCode] = useState('')
  const [message, setMessage] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const load = useCallback(() => getManifest(id).then(setData).catch((err) => setError(err.message || 'Could not load.')), [id])
  useEffect(() => {
    let active = true
    getManifest(id).then((d) => active && setData(d)).catch((err) => active && setError(err.message || 'Could not load.'))
    return () => {
      active = false
    }
  }, [id])

  async function checkIn(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    try {
      const row = await adminCheckIn(id, code)
      setNotice(`Boarded: ${row.traveller_names.join(', ')}`)
      setCode('')
      load()
    } catch (err) {
      setError(err.message || 'Could not check in.')
    }
  }
  async function send(event) {
    event.preventDefault()
    setError('')
    try {
      const result = await messageTravellers(id, message)
      setNotice(`Message sent to ${result.sent_to} traveller${result.sent_to === 1 ? '' : 's'}.`)
      setMessage('')
    } catch (err) {
      setError(err.message || 'Could not send.')
    }
  }

  const dep = data?.departure
  const shown = (data?.bookings || []).filter((b) => b.status !== 'expired')
  return (
    <div className="stack">
      <div><button type="button" className="btn btn-ghost btn-sm" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /> All departures</button></div>
      {dep && (
        <div className="card stack stack-sm">
          <h2 className="travel-route">{dep.origin} <ArrowRight size={18} aria-label="to" /> {dep.destination}</h2>
          <p className="muted small">{travelTime(dep.departs_at, true)} · {dep.seats_confirmed} of {dep.seats_total} seats booked · {dep.seats_checked_in} boarded</p>
        </div>
      )}
      <Alert tone="error">{error}</Alert>
      <Alert tone="success">{notice}</Alert>
      <form className="card row" onSubmit={checkIn} style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: '1 1 200px' }}><span className="field-label">Board a student: ticket code</span>
          <input className="input" required minLength={4} maxLength={20} value={code} autoCapitalize="characters"
            onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="EKT…" /></label>
        <button type="submit" className="btn btn-primary">Check in</button>
      </form>
      <form className="card row" onSubmit={send} style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: '1 1 260px' }}><span className="field-label">Message everyone on this trip</span>
          <input className="input" required minLength={3} maxLength={300} value={message} onChange={(e) => setMessage(e.target.value)}
            placeholder="e.g. The car is at the pickup point now." /></label>
        <button type="submit" className="btn"><Send size={16} aria-hidden="true" /> Send</button>
      </form>
      {data && shown.length === 0 && <div className="card empty"><p className="muted">No bookings yet.</p></div>}
      {shown.map((row) => <BookingRow key={row.booking_id} row={row} onChanged={load} />)}
    </div>
  )
}

function Report() {
  const [origin, setOrigin] = useState('EKSU')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const query = () => new URLSearchParams({ origin, ...(from ? { date_from: from } : {}), ...(to ? { date_to: to } : {}) }).toString()

  async function run(event) {
    event?.preventDefault()
    setError('')
    try {
      setReport(await getTravelReport(query()))
    } catch (err) {
      setError(err.message || 'Could not load the report.')
    }
  }
  return (
    <div className="stack">
      <form className="card stack" onSubmit={run}>
        <div className="form-grid">
          <label className="field"><span className="field-label">School</span>
            <input className="input" list="travel-schools-r" value={origin} onChange={(e) => setOrigin(e.target.value)} /></label>
          <label className="field"><span className="field-label">From date</span>
            <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field"><span className="field-label">To date</span>
            <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <datalist id="travel-schools-r">{SCHOOLS.map((s) => <option key={s} value={s} />)}</datalist>
        <div className="row">
          <button type="submit" className="btn btn-primary">Show report</button>
          <button type="button" className="btn" onClick={() => downloadFile(`/api/v1/admin/travel/report.csv?${query()}`, 'ekimove-travel.csv').catch((err) => setError(err.message))}>
            <Download size={16} aria-hidden="true" /> Names list for the school (CSV)
          </button>
        </div>
        <p className="muted small">The names list only includes students who agreed to share their details with their school. Everyone else is counted, not named.</p>
      </form>
      <Alert tone="error">{error}</Alert>
      {report && (
        <>
          <div className="stat-grid">
            <Stat label="Students travelling" value={report.travellers} />
            <Stat label="Boarded" value={report.boarded} />
            <Stat label="Departures" value={report.departures} />
            <Stat label="Agreed to be named" value={report.named_travellers} />
          </div>
          <div className="card stack">
            <h3 className="section-title">By destination</h3>
            {report.by_destination.length === 0 ? <p className="muted">No travellers in this period.</p> : (
              <dl className="rows">
                {report.by_destination.map((r) => <div key={r.destination}><dt>{r.destination}</dt><dd>{r.travellers} travellers · {r.departures} departure{r.departures === 1 ? '' : 's'}</dd></div>)}
              </dl>
            )}
          </div>
          {report.by_day.length > 0 && (
            <div className="card stack">
              <h3 className="section-title">By day</h3>
              <dl className="rows">
                {report.by_day.map((r) => <div key={r.date}><dt>{new Date(`${r.date}T12:00:00`).toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short' })}</dt><dd>{r.travellers} students</dd></div>)}
              </dl>
            </div>
          )}
        </>
      )}
    </div>
  )
}

const ROUTE_EMPTY = {
  origin: 'Ado-Ekiti', pickup_spot: 'Fajuyi Park', destination: '', drop_off: '', price: '', seat_price: '', shared_time: '07:00',
  deposit_percent: 30,
  balance_due_hours: 0, refund_cutoff_hours: 24, home_pickup_fee: '1500', home_pickup_per_km: '250', home_pickup_max_km: 40,
  drop_off_latitude: '', drop_off_longitude: '', home_dropoff_fee: '', home_dropoff_per_km: '250', home_dropoff_max_km: 30,
  notes: '', is_active: true,
}

function RouteForm({ initial, onSaved, onCancel }) {
  const [form, setForm] = useState(() => {
    if (!initial) return ROUTE_EMPTY
    const out = { ...ROUTE_EMPTY }
    for (const k of Object.keys(ROUTE_EMPTY)) out[k] = initial[k] ?? (typeof ROUTE_EMPTY[k] === 'boolean' ? ROUTE_EMPTY[k] : '')
    return out
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (key) => (event) => {
    const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value
    setForm((f) => ({ ...f, [key]: value }))
  }
  const money = (v) => (v === '' || v == null ? null : String(v))
  const pin = form.drop_off_latitude !== '' && form.drop_off_latitude != null
    ? { latitude: Number(form.drop_off_latitude), longitude: Number(form.drop_off_longitude) } : null
  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      onSaved(await saveAdminPrivateRoute(initial?.id, {
        ...form, price: String(form.price), drop_off: form.drop_off || null, notes: form.notes || null,
        seat_price: money(form.seat_price), shared_time: form.shared_time || '07:00',
        deposit_percent: Number(form.deposit_percent), balance_due_hours: Number(form.balance_due_hours),
        refund_cutoff_hours: Number(form.refund_cutoff_hours),
        home_pickup_fee: money(form.home_pickup_fee), home_pickup_per_km: money(form.home_pickup_per_km),
        home_pickup_max_km: Number(form.home_pickup_max_km) || 40,
        home_dropoff_fee: money(form.home_dropoff_fee), home_dropoff_per_km: money(form.home_dropoff_per_km),
        home_dropoff_max_km: Number(form.home_dropoff_max_km) || 30,
        drop_off_latitude: pin ? pin.latitude : null, drop_off_longitude: pin ? pin.longitude : null,
      }))
    } catch (err) {
      setError(err.message || 'Could not save.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="card stack" onSubmit={submit}>
      <h2 className="section-title">{initial ? 'Edit route' : 'New route'}</h2>
      <datalist id="private-cities">{CITIES.map((c) => <option key={c} value={c} />)}</datalist>
      <Alert tone="error">{error}</Alert>
      <div className="form-grid-2">
        <label className="field"><span className="field-label">From</span>
          <input className="input" required value={form.origin} onChange={set('origin')} /></label>
        <label className="field"><span className="field-label">Pickup point</span>
          <input className="input" required value={form.pickup_spot} onChange={set('pickup_spot')} /></label>
        <label className="field"><span className="field-label">To</span>
          <input className="input" required list="private-cities" value={form.destination} onChange={set('destination')} placeholder="e.g. Lagos" /></label>
        <label className="field"><span className="field-label">Drop-off point</span>
          <input className="input" value={form.drop_off} onChange={set('drop_off')} placeholder="e.g. Ojota" /></label>
      </div>
      <label className="field"><span className="field-label">Whole-car price (₦)</span>
        <input className="input" type="number" min="0" step="500" required value={form.price} onChange={set('price')} placeholder="66000" />
        <span className="field-hint">The same price for any car in the pool. Up to 4 passengers.</span></label>
      <div className="form-grid-2">
        <label className="field"><span className="field-label">Shared seat price (₦)</span>
          <input className="input" type="number" min="0" step="50" value={form.seat_price} onChange={set('seat_price')}
            placeholder="Empty = private cars only" />
          <span className="field-hint">Passengers can book a seat on any day. Their trip shows under Departures for you to give it a car.</span></label>
        <label className="field"><span className="field-label">Usual shared departure time</span>
          <input className="input" type="time" step="900" value={form.shared_time} onChange={set('shared_time')} />
          <span className="field-hint">You can change a day’s time later. Passengers are told.</span></label>
      </div>
      <div className="form-grid-2">
        <label className="field"><span className="field-label">Home pickup fee in Ado-Ekiti (₦)</span>
          <input className="input" type="number" min="0" step="50" value={form.home_pickup_fee} onChange={set('home_pickup_fee')} placeholder="Empty = pickup point only" /></label>
        <label className="field"><span className="field-label">Outside Ado-Ekiti, per km (₦)</span>
          <input className="input" type="number" min="0" step="10" value={form.home_pickup_per_km} onChange={set('home_pickup_per_km')} /></label>
        <label className="field"><span className="field-label">Home drop-off fee (₦)</span>
          <input className="input" type="number" min="0" step="50" value={form.home_dropoff_fee} onChange={set('home_dropoff_fee')}
            placeholder={form.destination === 'Lagos' ? '3000' : '2000'} /></label>
        <label className="field"><span className="field-label">Drop-off per km after 5 km (₦)</span>
          <input className="input" type="number" min="0" step="10" value={form.home_dropoff_per_km} onChange={set('home_dropoff_per_km')}
            placeholder={form.destination === 'Lagos' ? '400' : '250'} /></label>
      </div>
      {form.home_dropoff_fee !== '' && form.home_dropoff_fee != null && (
        <PlaceField label={`Pin the drop-off point${form.drop_off ? ` (${form.drop_off})` : ''}`} end="anywhere" pin={pin}
          onPin={(p) => setForm((f) => ({ ...f, drop_off_latitude: p ? p.latitude : '', drop_off_longitude: p ? p.longitude : '' }))}
          center={pin || undefined}
          hint={`Search "${form.drop_off || 'the drop-off point'}, ${form.destination || 'the city'}", then tap the exact spot.`} />
      )}
      <div className="form-grid-2">
        <label className="field"><span className="field-label">Deposit (%)</span>
          <input className="input" type="number" min="0" max="100" value={form.deposit_percent} onChange={set('deposit_percent')} /></label>
        <label className="field"><span className="field-label">Free cancellation until (hours before)</span>
          <input className="input" type="number" min="0" max="336" value={form.refund_cutoff_hours} onChange={set('refund_cutoff_hours')} /></label>
      </div>
      <label className="field"><span className="field-label">Note for travellers (optional)</span>
        <input className="input" maxLength={500} value={form.notes} onChange={set('notes')} /></label>
      <label className="check-row"><input type="checkbox" checked={form.is_active} onChange={set('is_active')} /> <span>Open for booking</span></label>
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save route'}</button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

/** Drivers private passengers can message for any date, time or place, and the recent conversations. */
function MessageableDrivers() {
  const [drivers, setDrivers] = useState(null)
  const [requests, setRequests] = useState([])
  const [openId, setOpenId] = useState(null)
  const [error, setError] = useState('')
  const load = useCallback(() => Promise.all([getAdminPrivateDrivers(), getAdminPrivateRequests()])
    .then(([d, r]) => { setDrivers(d); setRequests(r) }).catch((err) => setError(err.message || 'Could not load.')), [])
  useEffect(() => {
    let live = true
    Promise.all([getAdminPrivateDrivers(), getAdminPrivateRequests()])
      .then(([d, r]) => { if (live) { setDrivers(d); setRequests(r) } })
      .catch((err) => live && setError(err.message || 'Could not load.'))
    return () => {
      live = false
    }
  }, [])
  async function toggle(d) {
    setError('')
    try {
      await setAdminPrivateDriver(d.driver_id, !d.listed)
      load()
    } catch (err) {
      setError(err.message || 'Could not save.')
    }
  }
  return (
    <section className="card stack">
      <h2 className="section-title">Drivers passengers can message</h2>
      <p className="muted small">Tick the drivers you trust with private trips. Passengers see their first name, rating and car, and can message them for any date, time or destination while they aren’t on a trip. The driver sends an offer; the passenger books and pays in the app.</p>
      <Alert tone="error">{error}</Alert>
      {drivers?.length === 0 && <p className="muted small">No approved drivers with an approved car yet.</p>}
      {(drivers || []).map((d) => (
        <label key={d.driver_id} className="check-row private-row">
          <input type="checkbox" checked={d.listed} onChange={() => toggle(d)} />
          <span><strong>{d.name}</strong> · {d.vehicle_name} · {d.plate_number}{d.on_trip ? ' · on a trip now' : ''}
            <span className="muted small"> · {d.phone}</span></span>
        </label>
      ))}
      {requests.length > 0 && (
        <>
          <h3 className="section-title">Recent requests</h3>
          {requests.slice(0, 15).map((r) => (
            <div key={r.id} className="private-row stack stack-sm">
              <button type="button" className="link-button" onClick={() => setOpenId(openId === r.id ? null : r.id)}>
                {r.passenger.first_name} → {r.driver.first_name}: {r.destination} · {r.status}{r.offer ? ` · ${naira(r.offer.price)}` : ''}
              </button>
              {openId === r.id && <RequestChat request={r} canSend={false} onSend={() => {}} />}
            </div>
          ))}
        </>
      )}
    </section>
  )
}

/** Private car hire: routes with one whole-car price each, and the pool of cars the app gives hires to. */
function PrivateCars({ drivers }) {
  const [routes, setRoutes] = useState(null)
  const [cars, setCars] = useState(null)
  const [editing, setEditing] = useState(null)
  const [pick, setPick] = useState('')
  const [error, setError] = useState('')
  const load = useCallback(() => Promise.all([getAdminPrivateRoutes(), getAdminPrivateCars()])
    .then(([r, c]) => { setRoutes(r); setCars(c) })
    .catch((err) => setError(err.message || 'Could not load.')), [])
  useEffect(() => {
    let live = true
    Promise.all([getAdminPrivateRoutes(), getAdminPrivateCars()])
      .then(([r, c]) => { if (live) { setRoutes(r); setCars(c) } })
      .catch((err) => live && setError(err.message || 'Could not load.'))
    return () => {
      live = false
    }
  }, [])
  const inPool = new Set((cars || []).filter((c) => c.is_active).map((c) => c.vehicle_id))
  const choices = drivers.flatMap((d) => d.buses.filter((v) => v.kind !== 'bus' && !inPool.has(v.vehicle_id))
    .map((v) => ({ id: v.vehicle_id, label: `${d.name} · ${v.name || 'Car'} · ${v.plate_number}` })))
  async function act(fn) {
    setError('')
    try {
      await fn()
      await load()
    } catch (err) {
      setError(err.message || 'Could not save.')
    }
  }
  if (editing) {
    return <RouteForm initial={editing === 'new' ? null : editing} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />
  }
  return (
    <div className="stack">
      <p className="muted">Private car: passengers choose a route, a day and a time (at least 6 hours ahead). The app gives the trip to a car in the pool that is free then, taking turns fairly.</p>
      <p className="muted">Shared seats: passengers choose a route and any day. Everyone going that day shares one trip (a second one starts when it’s full). Both show under Departures, where you can see the passengers and change the car or time.</p>
      <Alert tone="error">{error}</Alert>
      <section className="card stack">
        <div className="row row-between"><h2 className="section-title">Routes and prices</h2>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true" /> New route</button></div>
        {routes?.length === 0 && <p className="muted small">No routes yet. Add Akure, Ibadan and Lagos with their whole-car prices.</p>}
        {(routes || []).map((r) => (
          <div key={r.id} className="row row-between private-row">
            <div>
              <strong>{r.origin} → {r.destination}</strong> · {naira(r.price)} whole car
              {r.seat_price != null ? ` · ${naira(r.seat_price)} a seat, any day (about ${r.shared_time})` : ''}
              <p className="muted small">
                {r.home_pickup_fee ? `Home pickup ${naira(r.home_pickup_fee)}` : 'Pickup point only'}
                {r.home_dropoff_fee ? ` · home drop-off ${naira(r.home_dropoff_fee)}` : ' · drop-off point only'}
                {r.is_active ? '' : ' · Off'}
              </p>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setEditing(r)}>Edit</button>
          </div>
        ))}
      </section>
      <MessageableDrivers />
      <section className="card stack">
        <h2 className="section-title">Cars in the pool</h2>
        {cars?.length === 0 && <p className="muted small">No cars yet. Add the approved cars whose drivers will take private trips.</p>}
        {(cars || []).map((c) => (
          <div key={c.id} className="row row-between private-row">
            <div>
              <strong>{c.vehicle} · {c.plate_number}</strong> <span className={c.is_active ? 'on' : 'off'}>{c.is_active ? 'In the pool' : 'Out of the pool'}</span>
              <p className="muted small">{c.driver_name} · {c.driver_phone}</p>
              {c.hires.length > 0 && (
                <p className="small">Booked: {c.hires.map((h) => `${h.destination}, ${travelTime(h.departs_at)}`).join('; ')}</p>
              )}
            </div>
            <button type="button" className="btn btn-sm" onClick={() => act(() => setAdminPrivateCar(c.id, !c.is_active))}>
              {c.is_active ? 'Take out' : 'Put back'}
            </button>
          </div>
        ))}
        <div className="place-search">
          <select className="select" value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Car to add">
            <option value="">Add an approved car…</option>
            {choices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
          <button type="button" className="btn btn-sm" disabled={!pick} onClick={() => act(async () => { await addAdminPrivateCar(Number(pick)); setPick('') })}>Add</button>
        </div>
      </section>
    </div>
  )
}

const HIRE_STATUS = {
  searching: 'Finding a driver', offered: 'Waiting for a driver to answer', accepted: 'Driver confirmed',
  no_driver: 'No driver could take it (refund due)', cancelled: 'Cancelled', done: 'Finished',
}

/** Car by the hour: the price rules, which drivers get hires, and the latest hires. */
/** Pick the driver for a hire yourself (they don't need to be ticked for hires). */
function AssignHire({ hire, drivers, onDone }) {
  const [driverId, setDriverId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function assign() {
    setBusy(true)
    setError('')
    try {
      await assignHireDriver(hire.departure_id, Number(driverId))
      onDone()
    } catch (err) {
      setError(err.message || 'Could not assign the driver.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="stack stack-sm">
      <div className="row">
        <select className="select" value={driverId} onChange={(e) => setDriverId(e.target.value)} aria-label="Assign a driver">
          <option value="">Assign a driver…</option>
          {drivers.map((d) => <option key={d.driver_id} value={d.driver_id}>{d.name} · {d.car}</option>)}
        </select>
        <button type="button" className="btn btn-sm btn-primary" disabled={!driverId || busy} onClick={assign}>Assign</button>
      </div>
      <Alert tone="error">{error}</Alert>
    </div>
  )
}

function HourlyHire() {
  const [data, setData] = useState(null)
  const [form, setForm] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const load = useCallback(() => getAdminHire().then((d) => { setData(d); setForm((f) => f || d.settings) })
    .catch((err) => setError(err.message || 'Could not load car hire.')), [])
  useEffect(() => { load() }, [load])
  const set = (key, number = true) => (e) => setForm((f) => ({ ...f, [key]: number ? Number(e.target.value) : e.target.checked }))
  async function save(event) {
    event.preventDefault()
    setBusy(true); setError(''); setNotice('')
    try {
      const saved = await saveHireSettings(form)
      setForm(saved); setNotice('Saved.')
    } catch (err) {
      setError(err.message || 'Could not save. Only a super admin can change car hire prices.')
    } finally {
      setBusy(false)
    }
  }
  async function toggle(d) {
    try {
      await setHireDriver(d.driver_id, !d.listed)
      load()
    } catch (err) {
      setError(err.message || 'Could not update the driver.')
    }
  }
  if (!data || !form) return <Alert tone="error">{error}</Alert>
  const listed = data.drivers.filter((d) => d.listed).length
  return (
    <div className="stack">
      <Alert tone="error">{error}</Alert>
      <Alert tone="success">{notice}</Alert>
      <form className="card stack" onSubmit={save}>
        <h2 className="section-title">Prices and rules</h2>
        <label className="choice"><input type="checkbox" checked={form.enabled} onChange={set('enabled', false)} />
          <span>Passengers can book a car by the hour</span></label>
        <div className="form-grid-2">
          <label className="field"><span className="field-label">Hourly rate (₦)</span>
            <input className="input" type="number" min="500" step="500" value={form.hourly_rate} onChange={set('hourly_rate')} />
            <span className="field-hint">For a pickup in Ado-Ekiti.</span></label>
          <label className="field"><span className="field-label">Full day (10 hours) costs</span>
            <input className="input" type="number" min="4" max="10" value={form.full_day_charged_hours} onChange={set('full_day_charged_hours')} />
            <span className="field-hint">hours of the hourly rate.</span></label>
          <label className="field"><span className="field-label">Pickup outside Ado-Ekiti (₦ per km)</span>
            <input className="input" type="number" min="0" step="50" value={form.outside_per_km} onChange={set('outside_per_km')} />
            <span className="field-hint">For each road km beyond the town. Covers the drive there and back.</span></label>
          <label className="field"><span className="field-label">Driving included (km per hour)</span>
            <input className="input" type="number" min="1" value={form.km_per_hour} onChange={set('km_per_hour')} />
            <span className="field-hint">Shown to passengers as part of the price.</span></label>
          <label className="field"><span className="field-label">Minutes a driver has to answer</span>
            <input className="input" type="number" min="5" max="120" value={form.accept_minutes} onChange={set('accept_minutes')} /></label>
          <label className="field"><span className="field-label">Book at least (hours ahead)</span>
            <input className="input" type="number" min="1" max="48" value={form.min_notice_hours} onChange={set('min_notice_hours')} /></label>
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </form>

      <section className="card stack">
        <h2 className="section-title">Drivers who get hires ({listed})</h2>
        <p className="muted small">Each hire goes to one ticked driver at a time, taking turns fairly. They can accept or decline. Only drivers with an approved car are shown.</p>
        {data.drivers.length === 0 && <p className="muted">No approved drivers with a car yet.</p>}
        {data.drivers.map((d) => (
          <label key={d.driver_id} className="choice">
            <input type="checkbox" checked={d.listed} onChange={() => toggle(d)} />
            <span><strong>{d.name}</strong> · {d.car}</span>
          </label>
        ))}
      </section>

      <section className="stack">
        <h2 className="section-title">Latest hires</h2>
        {data.hires.length === 0 && <p className="muted">No hires yet.</p>}
        {data.hires.map((h) => (
          <article key={h.departure_id} className="card stack stack-sm">
            <p className="list-item-title">{h.hours} hours · {travelTime(h.starts_at)}</p>
            <p className="small">{HIRE_STATUS[h.status] || h.status}{h.driver ? ` · ${h.driver}` : ''}{h.offered_to ? ` · Offered to ${h.offered_to}` : ''}</p>
            {['searching', 'offered'].includes(h.status) && <AssignHire hire={h} drivers={data.drivers} onDone={load} />}
            <p className="muted small">The passenger pays with Paystack once a driver is assigned. Passengers, payment and check-in are under Departures, like any trip.</p>
          </article>
        ))}
      </section>
    </div>
  )
}

export default function AdminTravelPage() {
  const [tab, setTab] = useState('departures')
  const [list, setList] = useState({ loaded: false, rows: [] })
  const [drivers, setDrivers] = useState([])
  const [editing, setEditing] = useState(null) // null | 'new' | departure
  const [openId, setOpenId] = useState(null)
  const [showPast, setShowPast] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(() => adminDepartures(showPast)
    .then((rows) => setList({ loaded: true, rows }))
    .catch((err) => setError(err.message || 'Could not load departures.')), [showPast])

  useEffect(() => {
    let active = true
    adminDepartures(showPast)
      .then((rows) => active && setList({ loaded: true, rows }))
      .catch((err) => active && setError(err.message || 'Could not load departures.'))
    return () => {
      active = false
    }
  }, [showPast])

  useEffect(() => {
    let active = true
    apiRequest('/api/v1/admin/travel/drivers').then((rows) => active && setDrivers(rows)).catch(() => {})
    return () => {
      active = false
    }
  }, [])

  return (
    <AdminShell title="Travel"
      description="Trips out of Ekiti by car or bus: departures, seat bookings, payments, boarding and reports.">
      <div className="stack">
        <div className="filter-pills" role="group" aria-label="Travel desk">
          <button type="button" className="pill" aria-pressed={tab === 'departures'} onClick={() => { setTab('departures'); setOpenId(null) }}>Departures</button>
          <button type="button" className="pill" aria-pressed={tab === 'private'} onClick={() => { setTab('private'); setOpenId(null) }}>Routes and cars</button>
          <button type="button" className="pill" aria-pressed={tab === 'hire'} onClick={() => { setTab('hire'); setOpenId(null) }}>Car by the hour</button>
          <button type="button" className="pill" aria-pressed={tab === 'report'} onClick={() => setTab('report')}>School report</button>
        </div>
        <Alert tone="error">{error}</Alert>
        {tab === 'report' && <Report />}
        {tab === 'hire' && <HourlyHire />}
        {tab === 'private' && <PrivateCars drivers={drivers} />}
        {tab === 'departures' && openId && <Manifest id={openId} onBack={() => { setOpenId(null); load() }} />}
        {tab === 'departures' && !openId && (
          <>
            {!editing && <BookingOptions onChanged={load} />}
            {editing ? (
              <DepartureForm initial={editing === 'new' ? null : editing} drivers={drivers} templates={savedRoutes(list.rows)}
                onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />
            ) : (
              <div className="row row-between">
                <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}><Plus size={18} aria-hidden="true" /> New departure</button>
                <label className="check-row small"><input type="checkbox" checked={showPast} onChange={(e) => setShowPast(e.target.checked)} /> Show past trips</label>
              </div>
            )}
            {list.loaded && list.rows.length === 0 && !editing && (
              <div className="card empty"><p className="muted">No departures yet. Add the first one: route, time, driver, vehicle and price per seat.</p></div>
            )}
            {!editing && list.rows.map((dep) => (
              <DepartureCard key={dep.id} dep={dep} onOpen={setOpenId} onEdit={setEditing}
                onChanged={() => load()} />
            ))}
          </>
        )}
      </div>
    </AdminShell>
  )
}
