import { useMemo, useState } from 'react'
import { LocateFixed, Search } from 'lucide-react'
import LazyMap from '../map/LazyMap.jsx'
import { apiRequest } from '../../services/authService.js'

/**
 * An address with a landmark and a map pin, for a home pickup or home drop-off.
 * Search the address, tap the map, or (for a pickup) use this phone's location.
 * `end` is "pickup", "dropoff" or "anywhere" (staff pinning a drop-off point).
 */
export default function PlaceField({
  label, placeholder, address, onAddress, pin, onPin, center, departureId = null, routeId = null, end = 'pickup', allowHere = false,
  hint = null,
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState(null)
  const [state, setState] = useState('')
  const markers = useMemo(() => (pin
    ? [{ id: 'pin', latitude: pin.latitude, longitude: pin.longitude, kind: end === 'pickup' ? 'pickup' : 'destination', title: 'Your pin' }]
    : []), [pin, end])

  async function search() {
    const q = query.trim() || (address || '').trim()
    if (q.length < 3) {
      setState('Type a street, area or landmark to search.')
      return
    }
    setState('Searching…')
    setResults(null)
    try {
      const params = new URLSearchParams({ q, end })
      if (departureId) params.set('departure_id', departureId)
      if (routeId) params.set('route_id', routeId)
      const data = await apiRequest(`/api/v1/travel/places?${params}`)
      setResults(data.results || [])
      setState(data.results?.length ? '' : 'Nothing found. Tap the map where it is instead.')
    } catch (err) {
      setState(err.message || 'Search isn’t working right now. Tap the map instead.')
    }
  }

  function locate() {
    if (!navigator.geolocation) {
      setState('This phone can’t share its location. Search or tap the map instead.')
      return
    }
    setState('Finding your location…')
    let placed = false
    const place = (position) => {
      placed = true
      onPin({ latitude: position.coords.latitude, longitude: position.coords.longitude })
      setState('')
    }
    // A quick fix first (often instant), then a sharper GPS reading replaces it when it comes.
    navigator.geolocation.getCurrentPosition(place, () => {}, { enableHighAccuracy: false, timeout: 8000, maximumAge: 120000 })
    navigator.geolocation.getCurrentPosition(place, () => {
      if (!placed) setState('Location is off for EkiMove. Turn it on, or search or tap the map instead.')
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 })
  }

  return (
    <div className="stack stack-sm place-field">
      {onAddress ? (
        <label className="field">
          <span className="field-label">{label} <span className="muted">(optional)</span></span>
          <textarea className="input" rows={2} maxLength={200} value={address}
            onChange={(event) => onAddress(event.target.value)} placeholder={placeholder} />
          <span className="field-hint">The pin is enough. You can also chat or call your driver in the app.</span>
        </label>
      ) : label && <span className="field-label">{label}</span>}
      <div className="place-search">
        <input className="input" type="search" value={query} onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); search() } }}
          placeholder="Search the street or area" aria-label="Search the street or area" />
        <button type="button" className="btn btn-sm" onClick={search}><Search size={16} aria-hidden="true" /> Find</button>
      </div>
      {results?.length > 0 && (
        <ul className="place-results">
          {results.map((r) => (
            <li key={`${r.latitude},${r.longitude}`}>
              <button type="button" onClick={() => { onPin({ latitude: r.latitude, longitude: r.longitude }); setResults(null) }}>
                {r.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      <LazyMap markers={markers} height={220} center={center} label="Tap the map to put your pin"
        follow onPick={(point) => onPin({ latitude: point.lat, longitude: point.lng })} />
      <div className="row" style={{ alignItems: 'center' }}>
        {allowHere && (
          <button type="button" className="btn btn-sm" onClick={locate}>
            <LocateFixed size={16} aria-hidden="true" /> Use my current location
          </button>
        )}
        {pin && <span className="small pinned">Pinned. Drag the map and tap to move it.</span>}
      </div>
      <p className="muted small" role="status">{state || (!pin ? (hint || 'Tap the map at the exact spot, or search for it.') : '')}</p>
    </div>
  )
}
