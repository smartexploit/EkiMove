import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowRight, CheckCircle2, Clock, Crosshair, MapPin, Wallet } from 'lucide-react'
import AppShell from '../../layouts/AppShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import VehicleIcon from '../../components/ui/VehicleIcon.jsx'
import { vehicleBlurb, vehicleLabel } from '../../utils/vehicles.js'
import useTripOptions from '../../hooks/useTripOptions.js'
import { apiRequest } from '../../services/authService.js'
import { formatNaira, isMotorcycle } from '../../utils/format.js'
import { TRIP_BOOKED_EVENT } from '../../utils/tripStage.js'
import PlacePicker from '../../components/booking/PlacePicker.jsx'
import DropPinSheet from '../../components/booking/DropPinSheet.jsx'
import { bookingStops, isPin, pinOf, pinValue } from '../../utils/stops.js'
import Select from '../../components/ui/Select.jsx'
import useBookingRules from '../../hooks/useBookingRules.js'
import WhenPicker from '../../components/booking/WhenPicker.jsx'
import { pickupLimits } from '../../utils/schedule.js'
import PromoField from '../../components/booking/PromoField.jsx'
import { SavedPlacesBar } from '../../components/booking/SavedPlaces.jsx'
import { getMyPromos, listSavedPlaces } from '../../services/promoService.js'
import { formatPickupTime, toApiTime } from '../../utils/schedule.js'

// Cars carry 4 passengers at most; motorcycle limits come from the admin rules.
const PASSENGER_COUNTS = [1, 2, 3, 4]

function idParam(value) {
  return value && /^\d+$/.test(value) ? value : ''
}

/** Prefill from a trip planned on the homepage (?area=&from=&to=&passengers=&vehicle=). */
function initialForm(searchParams) {
  const passengers = Number(searchParams.get('passengers'))
  const vehicle = (searchParams.get('vehicle') || '').slice(0, 32)
  const from = idParam(searchParams.get('from'))
  const to = idParam(searchParams.get('to'))

  return {
    service_area_id: idParam(searchParams.get('area')),
    origin_place_id: from,
    destination_place_id: to,
    origin_text: '',
    destination_text: '',
    vehicle_type: /^[a-z_]+$/i.test(vehicle) ? vehicle : '',
    // A vehicle chosen on the dashboard stays preferred while the route changes.
    preferred_vehicle: /^[a-z_]+$/i.test(vehicle) ? vehicle : '',
    passenger_count:
      Number.isInteger(passengers) && passengers >= 1 && passengers <= (isMotorcycle(vehicle) ? 2 : 4)
        ? String(passengers)
        : '1',
  }
}

export default function BookRidePage() {
  const [searchParams] = useSearchParams()
  const [form, setForm] = useState(() => initialForm(searchParams))
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [ride, setRide] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  // The home page's "Later" button opens this with ?when=later.
  const [pickupTime, setPickupTime] = useState(() => (searchParams.get('when') === 'later' ? pickupLimits().suggested : null))
  const [pickupNote, setPickupNote] = useState('')
  const [promo, setPromo] = useState(null)
  const [saved, setSaved] = useState([])
  const [dropping, setDropping] = useState(null)
  const [pinsEnabled, setPinsEnabled] = useState(false)
  const [giftCodes, setGiftCodes] = useState([])
  const [locating, setLocating] = useState(false)

  useEffect(() => {
    let active = true
    apiRequest('/api/v1/points/settings')
      .then((data) => active && setPinsEnabled(Boolean(data?.enabled)))
      .catch(() => {})
    Promise.resolve()
      .then(() => listSavedPlaces())
      .then((list) => active && Array.isArray(list) && setSaved(list))
      .catch(() => {})
    Promise.resolve()
      .then(() => getMyPromos())
      .then((data) => active && Array.isArray(data?.codes) && setGiftCodes(data.codes))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  const trip = useTripOptions({
    areaId: form.service_area_id,
    originId: form.origin_place_id,
    destinationId: form.destination_place_id,
    passengerCount: form.passenger_count,
  })
  const {
    areas,
    places,
    fareOptions,
    loadingAreas,
    loadingPlaces,
    loadingFares: loadingFareOptions,
  } = trip
  const areaId = trip.effectiveAreaId
  const areaName = areas.find((area) => String(area.id) === areaId)?.name
  const loadError = trip.areasError || trip.placesError || trip.faresError

  const samePlace =
    form.origin_place_id && form.origin_place_id === form.destination_place_id
  const rules = useBookingRules()
  const motorcycleMax = rules.max_passengers?.motorcycle ?? 1
  // The dashboard choice (?vehicle=) applies whenever that vehicle has a fare.
  const vehicleType =
    form.vehicle_type ||
    (fareOptions.some((option) => option.vehicle_type === form.preferred_vehicle)
      ? form.preferred_vehicle
      : '')
  const selectedFare = fareOptions.find(
    (option) => option.vehicle_type === vehicleType,
  )
  const discount = promo && selectedFare ? Number(promo.discount) : 0
  const toPay = selectedFare ? Number(selectedFare.quoted_fare) - discount : null
  const motorcycleSelected = isMotorcycle(vehicleType)
  const passengerChoices = motorcycleSelected
    ? PASSENGER_COUNTS.filter((count) => count <= motorcycleMax)
    : PASSENGER_COUNTS

  /** Fill the form with a trip Atọ́nà quoted (real place IDs from the API). */
  function applyAtonaBooking(draft) {
    setForm((current) => ({
      ...current,
      service_area_id: draft.service_area_id ? String(draft.service_area_id) : current.service_area_id,
      origin_place_id: draft.origin_place_id ? String(draft.origin_place_id) : '',
      destination_place_id: draft.destination_place_id ? String(draft.destination_place_id) : '',
      origin_text: draft.origin_name || '',
      destination_text: draft.destination_name || '',
      passenger_count: String(
        Math.min(Number(draft.passenger_count) || 1, isMotorcycle(draft.vehicle_type) ? 2 : 4),
      ),
      vehicle_type: draft.vehicle_type || '',
    }))
    setError('')
    setMessage('Atọ́nà filled in your trip. Check the details and choose your ride.')
    setRide(null)
  }

  function updateField(event) {
    const { name, value } = event.target

    setForm((current) => {
      const next = { ...current, [name]: value }

      if (name === 'service_area_id') {
        next.origin_place_id = ''
        next.destination_place_id = ''
        next.origin_text = ''
        next.destination_text = ''
        next.vehicle_type = ''
      }

      if (name === 'origin_place_id') {
        next.origin_text =
          pinOf(value)?.label || places.find((place) => String(place.id) === value)?.name || ''
        next.vehicle_type = ''
      }

      if (name === 'destination_place_id') {
        next.destination_text =
          pinOf(value)?.label || places.find((place) => String(place.id) === value)?.name || ''
        next.vehicle_type = ''
      }

      if (name === 'passenger_count') {
        // Keep the choice if that vehicle can still take this many people.
        if (isMotorcycle(current.vehicle_type) && Number(value) > motorcycleMax) {
          next.vehicle_type = ''
        }
      }

      if (name === 'vehicle_type') {
        next.preferred_vehicle = value
        if (isMotorcycle(value) && Number(next.passenger_count) > motorcycleMax) {
          next.passenger_count = '1'
        }
      }

      return next
    })

    setError('')
    setMessage('')
    setRide(null)
  }

  /** Use a spot for the pickup or destination. Right next to a listed place
   * (about 150 m), the listed place is used so its fixed fares apply;
   * otherwise it's a pin priced by distance. */
  async function chooseSpot(field, point, { fromGps = false } = {}) {
    const near = await apiRequest(`/api/v1/points/nearby?latitude=${point.latitude}&longitude=${point.longitude}`)
      .catch(() => null)
    const place = near?.place
    if (!place && !pinsEnabled) {
      setError(fromGps
        ? 'There’s no listed place right where you are. Search for the nearest landmark or junction instead.'
        : 'Choose a place from the list.')
      return
    }
    let label = point.label
    if (!place && !label) {
      try {
        label = (await apiRequest(`/api/v1/points/describe?latitude=${point.latitude}&longitude=${point.longitude}`))?.label
      } catch {
        label = ''
      }
    }
    const value = place ? String(place.id) : pinValue({ ...point, label: label && label.length >= 3 ? label : 'Where I am' })
    const newArea = place?.service_area_id || near?.service_area_id
    setForm((current) => {
      const next = { ...current, [field]: value, vehicle_type: '' }
      const other = field === 'origin_place_id' ? 'destination_place_id' : 'origin_place_id'
      if (newArea && String(newArea) !== String(areaId)) {
        next.service_area_id = String(newArea)
        // A listed place belongs to one area; a pin works anywhere EkiMove serves.
        if (next[other] && !isPin(next[other])) {
          next[other] = ''
          next[other === 'origin_place_id' ? 'origin_text' : 'destination_text'] = ''
        }
      }
      const text = field === 'origin_place_id' ? 'origin_text' : 'destination_text'
      next[text] = place ? place.name : label || 'Where I am'
      return next
    })
    if (field === 'origin_place_id' && point.label && place && !pickupNote.trim()) {
      setPickupNote(point.label.slice(0, 200))
    }
    setRide(null)
    setError('')
    setMessage(place
      ? `${field === 'origin_place_id' ? 'Pickup' : 'Destination'}: ${place.name}, the listed place ${place.meters <= 30 ? 'right there' : `${place.meters} m away`}, so its set fare applies.`
      : fromGps ? 'Pickup set to where you are. Add a landmark below so your driver finds you.' : '')
  }

  function locateMe() {
    if (!navigator.geolocation) {
      setError('This phone can’t share its location. Search for your pickup instead.')
      return
    }
    setLocating(true)
    setError('')
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        await chooseSpot('origin_place_id', { latitude: pos.coords.latitude, longitude: pos.coords.longitude },
          { fromGps: true })
        setLocating(false)
      },
      () => {
        setError('Couldn’t get your location. Allow location access for this site, or search for your pickup.')
        setLocating(false)
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    )
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setMessage('')
    setRide(null)

    if (!areaId || !form.origin_place_id || !form.destination_place_id) {
      setError('Choose a pickup place and a destination.')
      return
    }

    if (samePlace) {
      setError('Choose different pickup and destination places.')
      return
    }

    if (!selectedFare) {
      setError('Choose a vehicle with a fare for this exact route.')
      return
    }

    setSubmitting(true)

    try {
      const result = await apiRequest('/api/v1/ride-requests', {
        method: 'POST',
        body: JSON.stringify({
          ...bookingStops(form.origin_place_id, form.destination_place_id),
          vehicle_type: vehicleType,
          passenger_count: Number(form.passenger_count),
          ...(pickupTime ? { scheduled_for: toApiTime(pickupTime) } : {}),
          ...(promo ? { promo_code: promo.code } : {}),
          ...(pickupNote.trim() ? { pickup_note: pickupNote.trim() } : {}),
        }),
      })

      setRide(result)
      window.dispatchEvent(new Event(TRIP_BOOKED_EVENT))
    } catch (err) {
      setError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  if (ride) {
    const originPlace = places.find(
      (place) => String(place.id) === String(ride.origin_place_id),
    )
    const destinationPlace = places.find(
      (place) => String(place.id) === String(ride.destination_place_id),
    )

    return (
      <AppShell title={ride.scheduled_for ? 'Ride booked' : 'Request sent'}
        description={ride.scheduled_for
          ? `We'll find your driver shortly before ${formatPickupTime(ride.scheduled_for)}.`
          : "We're finding a verified driver for you."}>
        <section className="card card-lg stack" aria-live="polite" style={{ maxWidth: 640 }}>
          <div className="row row-between">
            <div className="row" style={{ gap: 10 }}>
              <CheckCircle2 size={28} color="#2E8B63" aria-hidden="true" />
              <h2 className="card-title">Request #{ride.id}</h2>
            </div>
            <StatusBadge status={ride.status || 'requested'} />
          </div>

          <div className="route">
            <div className="route-rail" aria-hidden="true">
              <span className="route-dot" />
              <span className="route-line" />
              <span className="route-end" />
            </div>
            <div>
              <p className="route-label">Pickup</p>
              <p className="route-value">
                {originPlace?.name || ride.origin_text || form.origin_text || 'Selected pickup'}
              </p>
            </div>
            <div>
              <p className="route-label">Destination</p>
              <p className="route-value">
                {destinationPlace?.name || ride.destination_text || form.destination_text || 'Selected destination'}
              </p>
            </div>
          </div>

          <dl className="kv">
            <div><dt>Vehicle</dt><dd>{vehicleLabel(ride.vehicle_type)}</dd></div>
            <div><dt>Passengers</dt><dd>{ride.passenger_count}</dd></div>
            <div><dt>Quoted fare</dt><dd>{formatNaira(ride.quoted_fare)}</dd></div>
            {Number(ride.discount_amount) > 0 && (
              <>
                <div><dt>Promo discount</dt><dd>−{formatNaira(ride.discount_amount)}</dd></div>
                <div><dt>You pay</dt><dd>{formatNaira(ride.amount_to_pay)}</dd></div>
              </>
            )}
            {ride.scheduled_for && <div><dt>Pickup</dt><dd>{formatPickupTime(ride.scheduled_for)}</dd></div>}
          </dl>

          <Alert tone="warning">
            Your ride isn't confirmed yet, and nothing has been paid. You'll pay
            in the app with Paystack (card, bank transfer or USSD) once a driver is assigned.
          </Alert>

          <div className="row">
            <Link className="btn btn-primary" to="/my-rides">
              Follow this ride
            </Link>
            <Link className="btn" to="/dashboard">
              Back to home
            </Link>
          </div>
        </section>
      </AppShell>
    )
  }

  return (
    <AppShell
      className="has-bottom-bar"
      onApplyBooking={applyAtonaBooking}
      title="Book a ride"
      description="Where are you going? You’ll see the price before you book."
      actions={
        areaName && areas.length === 1 ? (
          <span className="badge badge-green">
            <MapPin size={14} aria-hidden="true" /> {areaName}
          </span>
        ) : null
      }
    >
      {loadingAreas ? (
        <div className="loading-block" role="status">
          <span className="spinner" aria-hidden="true" /> Loading service areas…
        </div>
      ) : (
        <form className="passenger-booking-form two-col" onSubmit={handleSubmit}>
          <div className="stack">
            <Alert tone="error">{error || loadError}</Alert>
            {trip.faresError && (
              <p className="small">
                <Link to="/hire">Message a driver or book a car by the hour</Link> for places we can’t price yet.
              </p>
            )}
            <Alert tone="success">{message}</Alert>

            {areas.length === 0 && (
              <Alert tone="warning">
                Booking isn't open in any service area yet. Please check back soon.
              </Alert>
            )}

            {areas.length > 1 && (
              <label className="field">
                <span className="field-label">Service area</span>
                <Select
                  name="service_area_id"
                  value={form.service_area_id}
                  onChange={updateField}
                  required
                >
                  <option value="">Choose service area</option>
                  {areas.map((area) => (
                    <option key={area.id} value={String(area.id)}>
                      {area.name}
                    </option>
                  ))}
                </Select>
              </label>
            )}

            <div className="card route">
              <div className="route-rail" aria-hidden="true">
                <span className="route-dot" />
                <span className="route-line" />
                <span className="route-end" />
              </div>
              <PlacePicker label="Pickup" name="origin_place_id" value={form.origin_place_id} places={places}
                onChange={(id) => updateField({ target: { name: 'origin_place_id', value: id } })}
                disabled={!areaId || loadingPlaces} loading={loadingPlaces} required
                hint={form.origin_text && !form.origin_place_id ? `You said: “${form.origin_text}”` : undefined}
                onDropPin={pinsEnabled ? (current) => setDropping({ field: 'origin_place_id', current }) : null} />
              <PlacePicker label="Destination" name="destination_place_id" value={form.destination_place_id}
                places={places}
                onChange={(id) => updateField({ target: { name: 'destination_place_id', value: id } })}
                disabled={!areaId || loadingPlaces} loading={loadingPlaces} required
                hint={form.destination_text && !form.destination_place_id ? `You said: “${form.destination_text}”` : undefined}
                onDropPin={pinsEnabled ? (current) => setDropping({ field: 'destination_place_id', current }) : null} />
            </div>

            <button type="button" className="btn btn-sm use-here" onClick={locateMe}
              disabled={locating || loadingAreas}>
              <Crosshair size={16} aria-hidden="true" />
              {locating ? 'Finding you…' : 'Use where I am as pickup'}
            </button>

            <SavedPlacesBar saved={saved} places={places} originId={form.origin_place_id}
              destinationId={form.destination_place_id}
              onPick={(name, id) => updateField({ target: { name, value: id } })}
              onSaved={(item) => setSaved((list) => [...list.filter((x) => x.id !== item.id), item])} />

            {samePlace && (
              <Alert tone="warning">Pickup and destination need to be different places.</Alert>
            )}

            <WhenPicker value={pickupTime} onChange={setPickupTime} leadMinutes={rules.schedule_lead_minutes || 20} />

            <label className="field" htmlFor="pickup-note">
              <span className="field-label">How will your driver find you? (optional)</span>
              <input id="pickup-note" className="input" maxLength={200} value={pickupNote}
                onChange={(event) => setPickupNote(event.target.value)}
                placeholder="e.g. Beside the blue gate, opposite the filling station" />
              <span className="field-hint">A landmark, gate colour or what you&rsquo;re wearing. You can change it until pickup.</span>
            </label>

            <label className="field">
              <span className="field-label">Passengers</span>
              <Select
                name="passenger_count"
                value={form.passenger_count}
                onChange={updateField}
                aria-describedby={motorcycleSelected ? 'passenger-hint' : undefined}
              >
                {passengerChoices.map((count) => (
                  <option key={count} value={String(count)}>
                    {count} {count === 1 ? 'passenger' : 'passengers'}
                  </option>
                ))}
              </Select>
              {motorcycleSelected && (
                <span className="field-hint" id="passenger-hint">
                  {motorcycleMax >= 2
                    ? `A motorcycle carries 1 passenger. A second passenger costs ${formatNaira(rules.motorcycle_second_passenger_fee, { decimals: 0 })} extra on most routes.`
                    : 'A motorcycle carries one passenger. Choose a car for more people.'}
                </span>
              )}
              {!motorcycleSelected && (
                <span className="field-hint">A car carries up to 4 passengers.</span>
              )}
            </label>
          </div>

          <div className="stack">
            <fieldset className="choice-list" disabled={!trip.routeSelected}>
              <legend className="choice-legend">
                {loadingFareOptions ? 'Checking fares…' : 'Choose a ride'}
              </legend>

              {!trip.routeSelected && (
                <p className="card muted small">
                  Pick your pickup and destination to see the vehicles and fares
                  for that route.
                </p>
              )}

              {trip.routeSelected && !loadingFareOptions && fareOptions.length === 0 && (
                <p className="card muted small" role="status">
                  {pinsEnabled
                    ? 'We couldn’t price this trip. '
                    : 'No fare is set for this exact route and passenger count yet. '}
                  <Link to="/hire">Message a driver or book a car by the hour</Link> instead.
                </p>
              )}

              {fareOptions.map((option) => (
                <label className="choice" key={option.fare_id || option.vehicle_type}>
                  <input
                    type="radio"
                    name="vehicle_type"
                    value={option.vehicle_type}
                    checked={vehicleType === option.vehicle_type}
                    onChange={updateField}
                  />
                  <span className={`choice-icon ${isMotorcycle(option.vehicle_type) ? '' : 'choice-icon-warm'}`}>
                    <VehicleIcon type={option.vehicle_type} />
                  </span>
                  <span className="choice-body">
                    <span className="choice-title">{vehicleLabel(option.vehicle_type)}</span>
                    <span className="choice-sub">
                      {vehicleBlurb(option.vehicle_type)}
                      {option.distance_km != null && ` · about ${option.distance_km} km`}
                    </span>
                  </span>
                  <span className="choice-price">{formatNaira(option.quoted_fare, { decimals: 0 })}</span>
                </label>
              ))}
            </fieldset>

            <PromoField fare={selectedFare ? selectedFare.quoted_fare : null} applied={promo} onChange={setPromo}
              suggestions={giftCodes} />

            <p className="row muted small" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
              <Wallet size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
              You'll pay in the app with Paystack (card, bank transfer or USSD) after a
              driver is assigned. Cash isn't accepted.
            </p>

            <div className="bottom-bar">
              <div className="fare-total">
                <span className="muted small" style={{ fontWeight: 700 }}>Your fare</span>
                {discount > 0 && <span className="fare-was">{formatNaira(selectedFare.quoted_fare)}</span>}
                <span className="money">{toPay !== null ? formatNaira(toPay) : '—'}</span>
              </div>
              <button
                className="btn btn-accent btn-lg"
                type="submit"
                disabled={
                  submitting ||
                  loadingPlaces ||
                  loadingFareOptions ||
                  !trip.routeSelected ||
                  !selectedFare
                }
              >
                {submitting
                  ? 'Sending request…'
                  : selectedFare
                    ? `${pickupTime ? 'Book' : 'Request'} ${vehicleLabel(selectedFare.vehicle_type).toLowerCase()}`
                    : pickupTime ? 'Book ride' : 'Request ride'}
              </button>
            </div>
          </div>
        </form>
      )}
      <Link to="/hire" className="card row row-between travel-promo" style={{ marginTop: 16 }}>
        <span className="row" style={{ gap: 12, flexWrap: 'nowrap' }}>
          <span className="instant-icon" aria-hidden="true"><Clock size={20} /></span>
          <span className="stack stack-sm">
            <strong>Need a car for a few hours, or going somewhere not listed?</strong>
            <span className="muted small">Book a car and driver by the hour, or message a trusted driver about any place in Ekiti.</span>
          </span>
        </span>
        <ArrowRight size={20} aria-hidden="true" />
      </Link>
      {dropping && (
        <DropPinSheet
          title={dropping.field === 'origin_place_id' ? 'Where should we pick you up?' : 'Where are you going?'}
          question={dropping.field === 'origin_place_id' ? 'How will the driver find you?' : 'Anything to help find it?'}
          initial={dropping.current} allowHere={dropping.field === 'origin_place_id'}
          places={places}
          onPlace={(id) => {
            const field = dropping.field
            setDropping(null)
            updateField({ target: { name: field, value: id } })
          }}
          onCancel={() => setDropping(null)}
          onDone={(point) => {
            const field = dropping.field
            setDropping(null)
            chooseSpot(field, point)
          }} />
      )}
    </AppShell>
  )
}
