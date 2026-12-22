import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { ICON_CLASS, escapeHtml } from './mapPins.js'

function icon(kind, label) {
  return L.divIcon({
    className: '',
    html: `<span class="${ICON_CLASS[kind] || 'map-pin'}">${label ? `<span>${label}</span>` : ''}</span>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
  })
}

const onCenterMode = (view) => Boolean(view)

/**
 * A Leaflet map with markers ({ id, latitude, longitude, kind, label, popup })
 * and an optional trail (array of [lat, lng]). Fits everything in view the
 * first time, then keeps the view unless `follow` is set.
 */
export default function LeafletMap({ config, markers = [], trail = [], height = 280, follow = false, label = 'Map', onPick = null,
  view = null, onCenter = null }) {
  const box = useRef(null)
  const map = useRef(null)
  const layer = useRef(null)
  const fitted = useRef(false)
  const pickRef = useRef(onPick)
  const centerRef = useRef(onCenter)
  const firstView = useRef(view)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    pickRef.current = onPick
    centerRef.current = onCenter
  }, [onPick, onCenter])

  useEffect(() => {
    if (!box.current || map.current) return undefined
    const start = firstView.current
    map.current = L.map(box.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: Boolean(onCenterMode(start)) })
      .setView(start ? [start.latitude, start.longitude] : [config.center.latitude, config.center.longitude],
        start?.zoom || 13)
    // {r}: sharper map images on phone screens (Geoapify serves @2x).
    const url = config.tile_url.includes('geoapify.com') && !config.tile_url.includes('{r}')
      ? config.tile_url.replace('{y}.png', '{y}{r}.png') : config.tile_url
    L.tileLayer(url, { attribution: config.attribution, maxZoom: 20 }).addTo(map.current)
    layer.current = L.layerGroup().addTo(map.current)
    // Tap the map to choose a point (used for place pins in the console).
    map.current.on('click', (event) => pickRef.current?.(event.latlng))
    // Pin-in-the-middle mode: the spot is wherever the map is centred.
    map.current.on('moveend', () => {
      const c = map.current?.getCenter()
      if (c) centerRef.current?.({ lat: c.lat, lng: c.lng })
    })
    map.current.whenReady(() => {
      setReady(true)
      const c = map.current?.getCenter()
      if (c) centerRef.current?.({ lat: c.lat, lng: c.lng })
    })
    return () => {
      map.current?.remove()
      map.current = null
    }
  }, [config])

  useEffect(() => {
    if (!ready || !layer.current) return
    layer.current.clearLayers()
    const points = []
    if (trail.length > 1) {
      L.polyline(trail, { color: '#0E4D3B', weight: 4, opacity: 0.8 }).addTo(layer.current)
      points.push(...trail)
    }
    markers
      .filter((m) => Number.isFinite(m.latitude) && Number.isFinite(m.longitude))
      .forEach((m) => {
        const marker = L.marker([m.latitude, m.longitude], { icon: icon(m.kind, m.label), title: m.title || '' })
        if (m.popup) marker.bindPopup(escapeHtml(m.popup).replaceAll('\n', '<br>'))
        marker.addTo(layer.current)
        points.push([m.latitude, m.longitude])
      })
    if (points.length && (follow || !fitted.current)) {
      if (points.length === 1) map.current.setView(points[0], 15)
      else map.current.fitBounds(L.latLngBounds(points), { padding: [36, 36], maxZoom: 16 })
      fitted.current = true
    }
  }, [ready, markers, trail, follow])

  // Move the map when asked (a search result, "my location").
  useEffect(() => {
    if (!ready || !map.current || !view || view === firstView.current) return
    map.current.setView([view.latitude, view.longitude], view.zoom || map.current.getZoom())
  }, [ready, view])

  return <div ref={box} className="live-map" style={{ height }} role="img" aria-label={label} />
}
