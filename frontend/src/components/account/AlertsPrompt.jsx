import { useEffect, useState } from 'react'
import { BellRing, X } from 'lucide-react'
import { currentSubscription, needsHomeScreen, pushSupported, turnOnNotifications } from '../../utils/push.js'

const DISMISS_KEY = 'ekimove.alertsPromptHiddenUntil'
const HIDE_DAYS = 2

function hiddenNow() {
  try {
    return Number(localStorage.getItem(DISMISS_KEY) || 0) > Date.now()
  } catch {
    return false
  }
}

/**
 * Banner asking passengers and drivers to turn on phone notifications, so
 * calls ring and messages arrive even when EkiMove is closed.
 */
export default function AlertsPrompt({ role }) {
  const [state, setState] = useState('checking')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    Promise.resolve().then(async () => {
      if (hiddenNow()) return active && setState('hidden')
      if (!pushSupported()) return active && setState(needsHomeScreen() ? 'home-screen' : 'hidden')
      if (Notification.permission === 'denied') return active && setState('blocked')
      const subscription = await currentSubscription().catch(() => null)
      return active && setState(subscription && Notification.permission === 'granted' ? 'hidden' : 'off')
    })
    return () => {
      active = false
    }
  }, [])

  // The profile page has its own notifications section.
  if (state === 'checking' || state === 'hidden' || window.location.pathname.startsWith('/profile')) return null

  const hide = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now() + HIDE_DAYS * 86400000))
    } catch {
      /* fine */
    }
    setState('hidden')
  }
  const who = role === 'driver' ? 'passengers and trip offers' : 'your driver'
  const turnOn = async () => {
    setBusy(true)
    setError('')
    try {
      await turnOnNotifications()
      setState('hidden')
    } catch (err) {
      setError(err.message || 'Could not turn notifications on.')
      if (Notification.permission === 'denied') setState('blocked')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="alerts-prompt" aria-label="Phone notifications">
      <BellRing className="alerts-prompt-icon" size={18} aria-hidden="true" />
      <p className="alerts-prompt-text">
        {state === 'off' && <>Hear {who} even when EkiMove is closed.</>}
        {state === 'blocked' && <>Notifications are blocked. Allow them for ekimove.com.ng in your phone settings.</>}
        {state === 'home-screen' && <>To get notifications on iPhone: <strong>Share</strong> → <strong>Add to Home Screen</strong>, then open EkiMove from there.</>}
        {error && <span className="alerts-prompt-error" role="alert"> {error}</span>}
      </p>
      {state === 'off' && (
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={turnOn}>
          {busy ? 'Turning on…' : 'Turn on'}
        </button>
      )}
      <button type="button" className="alerts-prompt-close" aria-label="Not now" onClick={hide}>
        <X size={16} />
      </button>
    </section>
  )
}
