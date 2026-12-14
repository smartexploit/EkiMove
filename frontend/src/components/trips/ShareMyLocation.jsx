import { useEffect, useRef, useState } from 'react'
import { MapPin } from 'lucide-react'
import { apiRequest } from '../../services/authService.js'

const SEND_EVERY_MS = 10000

/** While the driver is coming, send the passenger's position so the driver can find them.
 * It stops on its own at pickup; the passenger can stop it at any time. */
export default function ShareMyLocation({ rideId }) {
  const supported = typeof navigator !== 'undefined' && Boolean(navigator.geolocation)
  const [state, setState] = useState(supported ? 'starting' : 'unavailable') // starting | on | off | denied | unavailable
  const latest = useRef(null)
  const lastSent = useRef(0)
  const paused = state === 'off' || state === 'denied' || state === 'unavailable'

  useEffect(() => {
    if (paused) return undefined
    let stopped = false

    async function send(force) {
      const position = latest.current
      if (!position || stopped || document.visibilityState !== 'visible') return
      if (!force && Date.now() - lastSent.current < SEND_EVERY_MS) return
      lastSent.current = Date.now()
      try {
        const result = await apiRequest(`/api/v1/rides/${rideId}/passenger-location`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracy_m: position.coords.accuracy ?? null,
          }),
        })
        if (!stopped) setState(result.sharing ? 'on' : 'off')
      } catch {
        // A missed update is fine; the next one follows in a few seconds.
      }
    }

    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        const first = latest.current === null
        latest.current = position
        send(first)
      },
      (error) => {
        if (!stopped) setState(error.code === 1 ? 'denied' : 'unavailable')
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    )
    const timer = window.setInterval(() => send(false), SEND_EVERY_MS)
    return () => {
      stopped = true
      navigator.geolocation.clearWatch(watchId)
      window.clearInterval(timer)
    }
  }, [rideId, paused])

  async function stop() {
    setState('off')
    try {
      await apiRequest(`/api/v1/rides/${rideId}/passenger-location`, { method: 'DELETE' })
    } catch {
      // The location is erased at pickup anyway.
    }
  }

  if (state === 'unavailable') return null
  return (
    <div className="share-location small" role="status">
      <MapPin size={16} aria-hidden="true" />
      <span style={{ flex: 1 }}>
        {state === 'on' && 'Your driver can see your location until pickup.'}
        {state === 'starting' && 'Sharing your location with your driver until pickup…'}
        {state === 'off' && 'Location sharing is off. Your driver will go to the pickup point.'}
        {state === 'denied' && 'Allow location in your browser settings so your driver can find you.'}
      </span>
      {(state === 'on' || state === 'starting') && (
        <button type="button" className="btn btn-sm" onClick={stop}>Stop sharing</button>
      )}
      {state === 'off' && (
        <button type="button" className="btn btn-sm" onClick={() => setState('starting')}>Share again</button>
      )}
    </div>
  )
}
