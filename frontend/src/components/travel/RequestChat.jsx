import { useEffect, useRef, useState } from 'react'
import { Send } from 'lucide-react'
import Alert from '../ui/Alert.jsx'

function time(iso) {
  if (!iso) return ''
  return new Intl.DateTimeFormat('en-NG', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })
    .format(new Date(iso))
}

/** The chat for a private trip request. Phone numbers are hidden by EkiMove, so deals stay in the app. */
export default function RequestChat({ request, onSend, canSend, note = true }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const list = useRef(null)
  const count = request.messages.length
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }, [count])
  async function send(event) {
    event.preventDefault()
    if (!text.trim()) return
    setBusy(true)
    setError('')
    try {
      await onSend(text.trim())
      setText('')
    } catch (err) {
      setError(err.message || 'Could not send.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="stack stack-sm">
      <ol className="req-chat" aria-label="Messages" ref={list}>
        {request.messages.map((m) => (
          <li key={m.id} className={m.from === 'EkiMove' ? 'sys' : m.mine ? 'mine' : 'theirs'}>
            <span className="bubble">{m.body}</span>
            <span className="when">{m.from === 'EkiMove' ? 'EkiMove · ' : ''}{time(m.created_at)}</span>
          </li>
        ))}
      </ol>
      {canSend && (
        <form className="req-send" onSubmit={send}>
          <Alert tone="error">{error}</Alert>
          <input className="input" value={text} maxLength={600} onChange={(e) => setText(e.target.value)}
            placeholder="Type a message" aria-label="Type a message" />
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !text.trim()} aria-label="Send">
            <Send size={16} aria-hidden="true" />
          </button>
        </form>
      )}
      {canSend && note && <p className="muted small">Keep payment in the app: EkiMove only protects trips booked and paid here. Phone and account numbers are hidden.</p>}
    </div>
  )
}
