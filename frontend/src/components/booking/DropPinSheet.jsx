import { useEffect, useMemo, useRef, useState } from 'react'
import { Clock, Crosshair, MapPin, Search, X } from 'lucide-react'
import LazyMap from '../map/LazyMap.jsx'
import { apiRequest } from '../../services/authService.js'
import { indexPlaces, searchPlaces } from '../../utils/placeSearch.js'

const ADO = { latitude: 7.6233, longitude: 5.2214 }

let googleSetting = null
function googleSearchOn() {
  if (!googleSetting) {
    googleSetting = apiRequest('/api/v1/places/settings').then((d) => Boolean(d?.enabled)).catch(() => false)
  }
  return googleSetting
}

function metres(a, b) {
  const rad = Math.PI / 180
  const dLat = (b.latitude - a.latitude) * rad
  const dLng = (b.longitude - a.longitude) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(h))
}

/**
 * Full-screen map for choosing a spot, like other ride apps: search at the
 * top, a pin that stays in the middle while the map moves under it, and a
 * button to jump to where you are. The street name is filled in for you.
 * Choosing a listed place from the search uses it directly (`onPlace`), so
 * its set fares apply.
 */
export default function DropPinSheet({
  title, initial, allowHere = false, onCancel, onDone, question = 'How will the driver find you?',
  places = [], onPlace = null,
}) {
  const startView = useMemo(() => (initial
    ? { latitude: initial.latitude, longitude: initial.longitude, zoom: 17 }
    : { ...ADO, zoom: 14 }), [initial])
  const [view, setView] = useState(startView)
  const [spot, setSpot] = useState(initial ? { latitude: initial.latitude, longitude: initial.longitude } : null)
  // True once the person has chosen a spot: moved the map, searched, or used their location.
  const [jumped, setJumped] = useState(Boolean(initial))
  const [street, setStreet] = useState(initial?.label || '')
  const [streetFor, setStreetFor] = useState(initial ? `${initial.latitude},${initial.longitude}` : '')
  const [note, setNote] = useState('')
  const [locating, setLocating] = useState(false)
  const [error, setError] = useState('')
  const [accuracy, setAccuracy] = useState(null)
  const [recent, setRecent] = useState([])
  const [suggest, setSuggest] = useState(false)
  const [placeName, setPlaceName] = useState('')
  const [query, setQuery] = useState('')
  const [googleOn, setGoogleOn] = useState(false)
  const [found, setFound] = useState({ q: '', items: [] })
  const [resolving, setResolving] = useState('')
  const lastLookup = useRef(null)
  const lookup = useRef(0)
  const session = useRef(null)

  const index = useMemo(() => indexPlaces(places || []), [places])
  const term = query.trim()
  const listed = useMemo(() => (term.length >= 2 ? searchPlaces(index, term, 5) : []), [index, term])
  const streets = found.q === term ? found.items : []
  const moved = Boolean(spot && (jumped || metres(spot, startView) > 8))

  useEffect(() => {
    let active = true
    googleSearchOn().then((on) => active && setGoogleOn(on))
    apiRequest('/api/v1/points/recent')
      .then((data) => active && setRecent(data?.spots || []))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const onKey = (event) => event.key === 'Escape' && onCancel()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  // Streets and places from Google (when set up) or free map data, once typing pauses.
  useEffect(() => {
    if (term.length < 3) return undefined
    const timer = window.setTimeout(() => {
      const request = googleOn
        ? apiRequest(`/api/v1/places/search?q=${encodeURIComponent(term)}&session=${session.current
          || (session.current = `${Date.now()}${Math.random().toString(36).slice(2)}`.slice(0, 40))}`)
          .then((data) => (data?.suggestions || []).map((g) => ({ key: g.place_id, name: g.name, detail: g.detail, google: g.place_id })))
        : apiRequest(`/api/v1/points/search?q=${encodeURIComponent(term)}`)
          .then((data) => (data?.results || []).map((r) => ({ key: `${r.latitude},${r.longitude}`, ...r })))
      request.then((items) => setFound({ q: term, items })).catch(() => setFound({ q: term, items: [] }))
    }, googleOn ? 400 : 600)
    return () => window.clearTimeout(timer)
  }, [term, googleOn])

  // Name the street under the pin once the map stops (not on every small move).
  useEffect(() => {
    if (!spot || !moved) return undefined
    const key = `${spot.latitude.toFixed(5)},${spot.longitude.toFixed(5)}`
    if (lastLookup.current && metres(lastLookup.current, spot) < 25) return undefined
    const id = ++lookup.current
    const timer = window.setTimeout(() => {
      lastLookup.current = spot
      apiRequest(`/api/v1/points/describe?latitude=${spot.latitude}&longitude=${spot.longitude}`)
        .then((data) => {
          if (id === lookup.current) {
            setStreet(data?.label || '')
            setStreetFor(key)
          }
        })
        .catch(() => id === lookup.current && setStreetFor(key))
    }, 700)
    return () => window.clearTimeout(timer)
  }, [spot, moved])

  function goTo(point, zoom = 17) {
    setView({ latitude: point.latitude, longitude: point.longitude, zoom: zoom || undefined, at: Date.now() })
    setJumped(true)
  }

  function here() {
    if (!navigator.geolocation) {
      setError('This phone can’t share its location. Search or move the map instead.')
      return
    }
    setLocating(true)
    setError('')
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        goTo({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }, 18)
        setAccuracy(Math.round(pos.coords.accuracy))
        setLocating(false)
      },
      () => {
        setError('Couldn’t get your location. Allow location access for this site, or search instead.')
        setLocating(false)
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    )
  }

  // Opening the pickup map starts where you are, like other ride apps.
  const askedHere = useRef(false)
  useEffect(() => {
    if (allowHere && !initial && !askedHere.current) {
      askedHere.current = true
      here()
    }
  })

  async function chooseStreet(item) {
    setError('')
    if (item.google) {
      setResolving(item.key)
      try {
        const spotFound = await apiRequest('/api/v1/places/resolve', {
          method: 'POST', body: JSON.stringify({ place_id: item.google, session: session.current }),
        })
        session.current = null
        goTo(spotFound)
        lastLookup.current = spotFound
      } catch (err) {
        setError(err.message || 'Couldn’t find that address. Move the map to the spot instead.')
        setResolving('')
        return
      }
      setResolving('')
    } else {
      goTo(item)
      lastLookup.current = item
    }
    // The name they picked, not the reverse lookup of the spot.
    setStreet(item.name)
    setQuery('')
  }

  const label = (() => {
    const n = note.trim()
    const s = street.trim()
    if (n && s) return `${n}, ${s}`.slice(0, 120)
    return (n || s || 'Pinned spot').slice(0, 120)
  })()
  const naming = spot && moved && streetFor !== `${spot.latitude.toFixed(5)},${spot.longitude.toFixed(5)}` && !street
  const ready = Boolean(spot && moved)
  const searching = term.length >= 2
  const mapHeight = Math.max(260, Math.round(window.innerHeight - 360))

  return (
    <div className="pin-sheet" role="dialog" aria-modal="true" aria-label={title}>
      <header className="pin-sheet-head">
        <h2>{title}</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onCancel}><X size={20} /></button>
      </header>

      <div className="pin-search">
        <div className="place-input">
          <Search size={18} aria-hidden="true" className="place-input-icon" />
          <input className="input" type="search" enterKeyHint="search" autoComplete="off" maxLength={60}
            placeholder="Search a street, area or landmark" value={query} aria-label="Search for a place"
            onChange={(event) => setQuery(event.target.value)} />
        </div>
        {searching && (
          <ul className="place-list pin-results" role="listbox" aria-label="Places found">
            {listed.map(({ place }) => (
              <li key={`p-${place.id}`} role="option" aria-selected={false} className="place-option"
                onClick={() => (onPlace ? onPlace(String(place.id)) : null)}>
                <MapPin size={16} aria-hidden="true" />
                <span>
                  <span className="place-name">{place.name}</span>
                  <span className="place-meta">{[place.address_text, place.zone, 'Set fare'].filter(Boolean).join(' · ')}</span>
                </span>
              </li>
            ))}
            {streets.map((item) => (
              <li key={item.key} role="option" aria-selected={false} className="place-option place-google"
                onClick={() => chooseStreet(item)}>
                <MapPin size={16} aria-hidden="true" />
                <span>
                  <span className="place-name">{item.name}</span>
                  <span className="place-meta">{resolving === item.key ? 'Finding it on the map…' : item.detail}</span>
                </span>
              </li>
            ))}
            {listed.length === 0 && streets.length === 0 && (
              <li className="place-empty" role="presentation">
                {term.length < 3 ? 'Keep typing…' : `Nothing found for “${term}” yet. Try a nearby landmark, or move the map to the spot.`}
              </li>
            )}
            {streets.length > 0 && (
              <li className="place-attribution" role="presentation">
                {googleOn ? 'Address results: Google Maps' : 'Street results: © OpenStreetMap contributors'}
              </li>
            )}
          </ul>
        )}
      </div>

      <div className="pin-map-wrap">
        <LazyMap height={mapHeight} label="Move the map to put the pin on the spot" view={view}
          onCenter={(c) => setSpot({ latitude: c.lat, longitude: c.lng })}
          onPick={(p) => goTo({ latitude: p.lat, longitude: p.lng }, null)} />
        <span className="pin-center" aria-hidden="true"><MapPin size={38} strokeWidth={2.4} /></span>
        <button type="button" className="pin-locate" onClick={here} disabled={locating}
          aria-label="Go to where I am">
          <Crosshair size={20} aria-hidden="true" />
        </button>
        {!moved && <p className="pin-hint">Move the map so the pin is on the spot, or search above.</p>}
      </div>

      <div className="pin-sheet-form">
        <p className="pin-address">
          <MapPin size={18} aria-hidden="true" />
          <span>{!moved ? 'No spot chosen yet' : naming ? 'Finding the street…' : street || 'Pinned spot'}
            {accuracy != null && accuracy > 60 && <span className="muted small"> · your location is accurate to about {accuracy} m, so check the pin</span>}
          </span>
        </p>
        {recent.length > 0 && !moved && (
          <div className="recent-spots" aria-label="Your recent spots">
            <Clock size={14} aria-hidden="true" />
            {recent.map((item) => (
              <button key={`${item.latitude},${item.longitude}`} type="button" className="chip"
                onClick={() => {
                  goTo(item, 18)
                  setStreet(item.label)
                  lastLookup.current = item
                }}>
                {item.label}
              </button>
            ))}
          </div>
        )}
        <label className="field">
          <span className="field-label">{question} (optional)</span>
          <input className="input" value={note} maxLength={80}
            placeholder="e.g. Blue gate opposite Mercy Pharmacy" onChange={(event) => setNote(event.target.value)} />
        </label>
        {ready && (
          <label className="check-row small">
            <input type="checkbox" checked={suggest} onChange={(event) => setSuggest(event.target.checked)} />
            <span>Suggest this spot for EkiMove’s list</span>
          </label>
        )}
        {suggest && (
          <label className="field">
            <span className="field-label">What do people call this place?</span>
            <input className="input" maxLength={120} value={placeName} placeholder="e.g. Mercy Pharmacy, Okesa"
              onChange={(event) => setPlaceName(event.target.value)} />
            <span className="field-hint">Public places only, like shops, schools or junctions. Never your home.</span>
          </label>
        )}
        {error && <p className="field-hint field-hint-error" role="alert">{error}</p>}
        <button type="button" className="btn btn-primary btn-block btn-lg" disabled={!ready || (suggest && placeName.trim().length < 3)}
          onClick={() => {
            if (suggest && placeName.trim().length >= 3) {
              apiRequest('/api/v1/places/suggestions', {
                method: 'POST',
                body: JSON.stringify({ name: placeName.trim(), latitude: spot.latitude, longitude: spot.longitude,
                  accuracy_m: accuracy }),
              }).catch(() => {})
            }
            onDone({ ...spot, label: label.length >= 3 ? label : 'Pinned spot' })
          }}>
          {ready ? 'Use this spot' : 'Move the map to the spot'}
        </button>
      </div>
    </div>
  )
}
