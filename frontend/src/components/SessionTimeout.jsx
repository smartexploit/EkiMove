import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Clock } from 'lucide-react'
import { refreshSession } from '../services/accountService.js'
import {
  getAccessToken, idleMinutes, lastActiveAt, logoutPassenger, markActive, signInPath, tokenAgeSeconds, tokenSecondsLeft,
} from '../services/authService.js'

const WARN_MS = 60 * 1000
// Renew the sign-in at most this often while the person is using the app, so it always
// lasts the full idle time from their last tap, even if they then switch to another app.
const RENEW_AFTER_SECONDS = 2 * 60
const SAVE_ACTIVITY_MS = 10 * 1000
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'scroll', 'touchstart']

/**
 * Signs people out of the app (including the installed PWA) after a period
 * of inactivity (60 minutes for passengers and drivers, 15 for staff), with a
 * one-minute warning. While they're active, their session is quietly renewed,
 * so switching to another app for a while doesn't sign them out.
 */
export default function SessionTimeout() {
  const navigate = useNavigate()
  const lastActivity = useRef(0)
  const refreshing = useRef(false)
  const [secondsLeft, setSecondsLeft] = useState(null)

  const signOut = useCallback(() => {
    if (!getAccessToken()) return  // already signed out (e.g. by another tab)
    // A remembered phone locks (password or PIN to continue); otherwise sign out.
    const path = signInPath()
    const minutes = idleMinutes()
    logoutPassenger()
    navigate(`${path}?reason=timeout&after=${minutes}`, { replace: true, state: { from: window.location.pathname } })
  }, [navigate])

  const renew = useCallback(() => {
    if (refreshing.current || tokenAgeSeconds() < RENEW_AFTER_SECONDS || tokenSecondsLeft() === 0) return
    refreshing.current = true
    refreshSession().catch(() => {}).finally(() => { refreshing.current = false })
  }, [])

  const stayActive = useCallback(() => {
    lastActivity.current = Date.now()
    markActive(lastActivity.current)
    setSecondsLeft(null)
    renew()
  }, [renew])

  useEffect(() => {
    // Carry on from the last tap, even if the phone closed the app in between.
    lastActivity.current = lastActiveAt() || Date.now()
    const idleMs = () => idleMinutes() * 60 * 1000
    const onActivity = () => {
      const now = Date.now()
      // While the warning is showing, only the button keeps the session.
      if (now - lastActivity.current >= idleMs() - WARN_MS) return
      if (now - lastActivity.current > SAVE_ACTIVITY_MS) markActive(now)
      lastActivity.current = now
      renew()
    }
    ACTIVITY_EVENTS.forEach((name) => window.addEventListener(name, onActivity, { passive: true }))

    const tick = () => {
      const limit = idleMs()
      const idle = Date.now() - lastActivity.current
      if (idle >= limit || tokenSecondsLeft() === 0) {
        signOut()
        return
      }
      setSecondsLeft(idle >= limit - WARN_MS ? Math.ceil((limit - idle) / 1000) : null)
    }

    // Phones pause timers in the background: check as soon as the app returns.
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick()
      else markActive(lastActivity.current)
    }
    document.addEventListener('visibilitychange', onVisible)
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => {
      ACTIVITY_EVENTS.forEach((name) => window.removeEventListener(name, onActivity))
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [signOut, renew])

  if (secondsLeft == null) return null

  return (
    <div className="session-warning" role="alertdialog" aria-modal="true" aria-labelledby="session-title"
      aria-describedby="session-text">
      <div className="session-card">
        <span className="instant-icon" aria-hidden="true"><Clock size={20} /></span>
        <h2 id="session-title" className="section-title">Still there?</h2>
        <p id="session-text" className="muted">
          For your safety, you'll be signed out in {secondsLeft} second{secondsLeft === 1 ? '' : 's'}.
        </p>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={stayActive} autoFocus>
            Stay signed in
          </button>
          <button type="button" className="btn" onClick={signOut}>Sign out</button>
        </div>
      </div>
    </div>
  )
}
