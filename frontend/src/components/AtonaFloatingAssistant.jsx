import { useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import {
  ArrowRight, BellRing, Bus, Car, Clock, Headset, HelpCircle, MapPin, Route, RotateCcw, Send, Sparkles, ThumbsDown,
  ThumbsUp, Wallet, X,
} from 'lucide-react'
import { LogoMark } from './brand/Logo.jsx'
import FormattedText from './atona/FormattedText.jsx'
import useAtonaStatus from '../hooks/useAtonaStatus.js'
import useLauncherPosition from '../hooks/useLauncherPosition.js'
import { apiRequest, getAccessToken, getStoredUser } from '../services/authService.js'
import { firstName, formatNaira } from '../utils/format.js'
import { OPEN_ATONA_EVENT } from '../utils/atona.js'
import { vehicleLabel } from '../utils/vehicles.js'
import './AtonaFloatingAssistant.css'

const MAX_HISTORY = 12

// Phones get a full-screen chat and an on-screen keyboard.
const isPhoneLayout = () => window.matchMedia?.('(max-width: 600px)').matches
const isTouch = () => window.matchMedia?.('(pointer: coarse)').matches

function viewerProfile() {
  const signedIn = Boolean(getAccessToken())
  const user = signedIn ? getStoredUser() : null
  return { signedIn, role: user?.role || (signedIn ? 'passenger' : 'guest'), name: firstName(user?.full_name) }
}

function welcomeFor({ signedIn, role, name }) {
  const hello = name ? `Hello ${name}! ` : 'Hello! '
  if (!signedIn) {
    return `${hello}I'm Atọ́nà, EkiMove's guide. Ask me about fares, places we cover, how payment works or driving with us, in English or Pidgin.`
  }
  if (role === 'driver') {
    return `${hello}I'm Atọ́nà. I can check why offers aren't coming, your earnings and payouts, or your trips.`
  }
  return `${hello}I'm Atọ́nà. I can check a fare, find your driver, sort out a payment or get the team to help. Wetin you need?`
}

function suggestionsFor({ signedIn, role }) {
  if (!signedIn) {
    return [[HelpCircle, 'How does EkiMove work?'], [Clock, 'Hire a car by the hour'],
      [Bus, 'Trips to Lagos or Ibadan?'], [Car, 'How can I drive with EkiMove?']]
  }
  if (role === 'driver') {
    return [[BellRing, 'Why am I not getting rides?'], [Wallet, 'My earnings and payouts'], [Route, 'Show my trips']]
  }
  return [[MapPin, "Where's my driver?"], [Wallet, 'I paid but it says unpaid'],
    [Clock, 'Hire a car for 3 hours'], [Headset, 'Talk to a person']]
}

function introFor({ signedIn, role }) {
  if (!signedIn) return 'Ask me about fares, places we cover, payments or driving with us, in English or Pidgin.'
  if (role === 'driver') return 'I can check why offers aren’t coming, your earnings and payouts, or your trips.'
  return 'I can check a fare, find your driver, sort out a payment or get the team to help. Wetin you need?'
}

function Feedback({ token }) {
  const [sent, setSent] = useState(null)
  if (!token) return null
  async function rate(helpful) {
    setSent(helpful)
    try {
      await apiRequest('/api/v1/atona/feedback', { method: 'POST', body: JSON.stringify({ token, helpful }) })
    } catch {
      // Rating is a nice-to-have; ignore failures.
    }
  }
  if (sent !== null) return <p className="atona-feedback-done">{sent ? 'Thanks!' : 'Thanks, we’ll use this to improve.'}</p>
  return (
    <div className="atona-feedback" role="group" aria-label="Was this helpful?">
      <button type="button" onClick={() => rate(true)} aria-label="Helpful"><ThumbsUp size={15} aria-hidden="true" /></button>
      <button type="button" onClick={() => rate(false)} aria-label="Not helpful"><ThumbsDown size={15} aria-hidden="true" /></button>
    </div>
  )
}

function TripCard({ draft, onUse }) {
  const chosen = draft.fares.find((fare) => fare.vehicle_type === draft.vehicle_type)

  return (
    <div className="atona-trip">
      <p className="atona-trip-title">Trip ready</p>
      <p className="atona-trip-route">
        {draft.origin_name} → {draft.destination_name}
      </p>
      <ul className="atona-trip-fares">
        {draft.fares.map((fare) => (
          <li key={fare.vehicle_type} className={fare === chosen ? 'is-chosen' : ''}>
            <span>{vehicleLabel(fare.vehicle_type)}</span>
            <strong>{formatNaira(fare.fare_naira, { decimals: 0 })}</strong>
          </li>
        ))}
      </ul>
      <p className="atona-trip-note">
        {draft.passenger_count} {draft.passenger_count === 1 ? 'passenger' : 'passengers'} ·
        nothing is booked until you confirm.
      </p>
      <button type="button" className="atona-btn atona-btn-primary" onClick={() => onUse(draft)}>
        Continue to booking <ArrowRight size={16} aria-hidden="true" />
      </button>
    </div>
  )
}

/**
 * Atọ́nà chat for everyone. Account answers (rides, driver status) ask
 * guests to sign in. A quoted trip can be opened straight into booking:
 * `onApplyBooking` fills the current booking form; otherwise it navigates
 * to Book a ride with the trip prefilled.
 */
export default function AtonaFloatingAssistant({ onApplyBooking }) {
  const available = useAtonaStatus()
  const navigate = useNavigate()
  const location = useLocation()
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState('')
  const [messages, setMessages] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lastFailed, setLastFailed] = useState('')
  const launcherRef = useRef(null)
  const inputRef = useRef(null)
  const messagesRef = useRef(null)
  const panelRef = useRef(null)
  const widgetRef = useRef(null)
  const wasOpenRef = useRef(false)
  const openerRef = useRef(null)
  const panelId = useId()
  const viewer = viewerProfile()
  const placement = useLauncherPosition(widgetRef, open)

  // Header buttons (used on phones) open the chat through an event.
  useEffect(() => {
    function openFromElsewhere() {
      openerRef.current = document.activeElement
      setOpen(true)
    }
    window.addEventListener(OPEN_ATONA_EVENT, openFromElsewhere)
    return () => window.removeEventListener(OPEN_ATONA_EVENT, openFromElsewhere)
  }, [])

  // Focus handling. On touch phones don't focus the message box on open,
  // because that pops the keyboard before the person has chosen to type.
  useEffect(() => {
    if (!open) {
      if (wasOpenRef.current) {
        // Give focus back to whatever opened the chat (header button or
        // the floating launcher).
        const opener = openerRef.current
        const target = opener && document.contains(opener) ? opener : launcherRef.current
        target?.focus({ preventScroll: true })
        openerRef.current = null
      }
      wasOpenRef.current = false
      return undefined
    }
    wasOpenRef.current = true
    if (isTouch()) panelRef.current?.focus({ preventScroll: true })
    else inputRef.current?.focus({ preventScroll: true })
    function onKey(event) {
      if (event.key === 'Escape') closePanel()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  // Full-screen chat on phones: freeze the page behind it so the keyboard
  // can't scroll it, keep the chat inside the visible area above the
  // keyboard, and put the page back exactly where it was on close. Without
  // this, iPhone Safari leaves the page shifted under the fixed header and
  // tab bar after the chat closes.
  useEffect(() => {
    if (!open || !isPhoneLayout()) return undefined
    const { body, documentElement } = document
    const scrollY = window.scrollY
    const saved = {
      position: body.style.position,
      top: body.style.top,
      left: body.style.left,
      right: body.style.right,
      width: body.style.width,
      overflow: body.style.overflow,
      htmlOverflow: documentElement.style.overflow,
    }
    body.style.position = 'fixed'
    body.style.top = `-${scrollY}px`
    body.style.left = '0'
    body.style.right = '0'
    body.style.width = '100%'
    body.style.overflow = 'hidden'
    documentElement.style.overflow = 'hidden'

    const viewport = window.visualViewport
    function fitToViewport() {
      const panel = panelRef.current
      if (!panel || !viewport) return
      panel.style.height = `${viewport.height}px`
      panel.style.top = `${viewport.offsetTop}px`
    }
    fitToViewport()
    viewport?.addEventListener('resize', fitToViewport)
    viewport?.addEventListener('scroll', fitToViewport)

    return () => {
      viewport?.removeEventListener('resize', fitToViewport)
      viewport?.removeEventListener('scroll', fitToViewport)
      body.style.position = saved.position
      body.style.top = saved.top
      body.style.left = saved.left
      body.style.right = saved.right
      body.style.width = saved.width
      body.style.overflow = saved.overflow
      documentElement.style.overflow = saved.htmlOverflow
      // Jump straight back; the site's smooth scrolling would animate it.
      window.scrollTo({ top: scrollY, left: 0, behavior: 'instant' })
    }
  }, [open])

  // Keep the newest message in view by scrolling only the chat list, never
  // the page (scrollIntoView would also scroll the page on iPhone).
  useEffect(() => {
    const list = messagesRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [messages, busy, open])

  if (!available) return null

  const returnState = { from: `${location.pathname}${location.search}` }

  async function send(text) {
    const message = String(text || '').trim()
    if (message.length < 2 || busy) return

    const history = messages
      .filter((item) => item.text)
      .slice(-MAX_HISTORY)
      .map((item) => ({ role: item.role, content: item.text.slice(0, 2000) }))

    setMessages((current) => [...current, { role: 'user', text: message }])
    setInput('')
    setError('')
    setLastFailed('')
    setBusy(true)

    try {
      const result = await apiRequest('/api/v1/atona/chat', {
        method: 'POST',
        body: JSON.stringify({ message, conversation_history: history }),
      })
      setMessages((current) => [
        ...current,
        {
          role: 'assistant',
          text: result.reply || "Sorry, I couldn't prepare an answer. Please try again.",
          draft: result.booking_draft?.fares?.length ? result.booking_draft : null,
          needsSignIn: Boolean(result.needs_sign_in) && !result.signed_in,
          actions: Array.isArray(result.actions)
            ? result.actions.filter((a) => typeof a?.to === 'string' && a.to.startsWith('/') && !a.to.startsWith('//'))
            : [],
          token: result.feedback_token || null,
        },
      ])
    } catch (err) {
      setError(err.message || 'Atọ́nà is unavailable right now.')
      setLastFailed(message)
      // Take the unanswered message back out so a retry doesn't duplicate it.
      setMessages((current) => current.slice(0, -1))
    } finally {
      setBusy(false)
      if (!isTouch()) inputRef.current?.focus({ preventScroll: true })
    }
  }

  function applyDraft(draft) {
    if (onApplyBooking) {
      onApplyBooking(draft)
    } else {
      const params = new URLSearchParams({
        area: String(draft.service_area_id),
        from: String(draft.origin_place_id),
        to: String(draft.destination_place_id),
        passengers: String(draft.passenger_count || 1),
      })
      if (draft.vehicle_type) params.set('vehicle', draft.vehicle_type)
      navigate(`/book-ride?${params.toString()}`)
    }
    closePanel()
  }

  function onSubmit(event) {
    event.preventDefault()
    send(input)
  }

  function onKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send(input)
    }
  }

  function closePanel() {
    // Dismiss the keyboard before the chat disappears.
    if (panelRef.current?.contains(document.activeElement)) document.activeElement.blur()
    setOpen(false)
  }

  return (
    <div
      ref={widgetRef}
      className={['atona-widget', open && 'is-open', placement.hidden && 'is-hidden', placement.dragging && 'is-dragging',
        placement.tucked && `is-tucked is-tucked-${placement.tucked}`]
        .filter(Boolean).join(' ')}
      style={placement.style}
    >
      {open && (
        <section
          className="atona-panel"
          id={panelId}
          ref={panelRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Chat with Atọ́nà"
        >
          <header className="atona-header">
            <span className="atona-avatar" aria-hidden="true">
              <LogoMark size={26} />
            </span>
            <div className="atona-header-text">
              <strong>Atọ́nà</strong>
              <span><i className="atona-online" aria-hidden="true" /> Online · your EkiMove guide</span>
            </div>
            {messages.length > 0 && (
              <button
                type="button"
                className="atona-icon-btn"
                onClick={() => {
                  setMessages([])
                  setError('')
                }}
                aria-label="Start a new chat"
                disabled={busy}
              >
                <RotateCcw size={18} aria-hidden="true" />
              </button>
            )}
            <button type="button" className="atona-icon-btn" onClick={closePanel} aria-label="Close Atọ́nà">
              <X size={20} aria-hidden="true" />
            </button>
          </header>

          <div className="atona-messages" ref={messagesRef} aria-live="polite" aria-relevant="additions">
            {messages.length === 0 ? (
              <div className="atona-welcome">
                <span className="atona-welcome-mark" aria-hidden="true"><LogoMark size={40} /></span>
                <h2>{viewer.name ? `Hi ${viewer.name},` : 'Hi there,'}<br />how can I help?</h2>
                <p>{introFor(viewer)}</p>
                <div className="atona-cards" role="group" aria-label="Suggested questions">
                  {suggestionsFor(viewer).map(([Icon, suggestion]) => (
                    <button key={suggestion} type="button" className="atona-card" onClick={() => send(suggestion)}>
                      <Icon size={18} aria-hidden="true" />
                      <span>{suggestion}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="atona-row">
                <span className="atona-bubble-avatar" aria-hidden="true"><LogoMark size={16} /></span>
                <div className="atona-message atona-message-assistant">
                  <FormattedText text={welcomeFor(viewer)} />
                </div>
              </div>
            )}

            {messages.map((item, index) => (
              <div key={index} className={`atona-row atona-row-${item.role}`}>
              {item.role === 'assistant' && (
                <span className="atona-bubble-avatar" aria-hidden="true"><LogoMark size={16} /></span>
              )}
              <div className={`atona-message atona-message-${item.role}`}>
                {item.role === 'assistant' ? <FormattedText text={item.text} /> : <p>{item.text}</p>}
                {item.draft && <TripCard draft={item.draft} onUse={applyDraft} />}
                {item.actions?.length > 0 && (
                  <div className="atona-signin">
                    {item.actions.map((action, n) => (
                      <Link key={action.to} className={`atona-btn${n === 0 ? ' atona-btn-primary' : ''}`}
                        to={action.to} onClick={closePanel}>
                        {action.label} <ArrowRight size={16} aria-hidden="true" />
                      </Link>
                    ))}
                  </div>
                )}
                {item.role === 'assistant' && <Feedback token={item.token} />}
                {item.needsSignIn && (
                  <div className="atona-signin">
                    <Link className="atona-btn atona-btn-primary" to="/login" state={returnState}>
                      Sign in
                    </Link>
                    <Link className="atona-btn" to="/register" state={returnState}>
                      Create account
                    </Link>
                  </div>
                )}
              </div>
              </div>
            ))}

            {busy && (
              <p className="atona-typing" role="status">
                <span className="atona-dots" aria-hidden="true"><span /><span /><span /></span>
                Atọ́nà is thinking…
              </p>
            )}

            {error && (
              <div className="atona-error" role="alert">
                <p>{error}</p>
                {lastFailed && (
                  <button type="button" className="atona-btn" onClick={() => send(lastFailed)} disabled={busy}>
                    Try again
                  </button>
                )}
              </div>
            )}
          </div>

          <form className="atona-compose" onSubmit={onSubmit}>
            <label className="sr-only" htmlFor={`${panelId}-input`}>
              Message Atọ́nà
            </label>
            <textarea
              id={`${panelId}-input`}
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Message Atọ́nà…"
              rows={1}
              maxLength={1000}
              disabled={busy}
            />
            <button
              type="submit"
              className="atona-send"
              disabled={busy || input.trim().length < 2}
              aria-label="Send message"
            >
              <Send size={18} aria-hidden="true" />
            </button>
          </form>

          <p className="atona-disclaimer">
            Atọ́nà can make mistakes. It never books rides or takes payments for you.
          </p>
        </section>
      )}

      {!open && (
        <button
          ref={launcherRef}
          type="button"
          className="atona-launcher"
          title="Ask Atọ́nà (you can drag this button)"
          {...placement.handlers}
          onClick={() => {
            openerRef.current = launcherRef.current
            setOpen(true)
          }}
          aria-expanded={open}
          aria-controls={panelId}
        >
          <Sparkles size={18} aria-hidden="true" />
          <span>Ask Atọ́nà</span>
        </button>
      )}
    </div>
  )
}
