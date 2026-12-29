import { useEffect, useRef, useState } from 'react'

/**
 * Some phone browsers (Safari on iPhone) block a form with a wrong field without saying why,
 * so the button seems to do nothing. This catches that, shows the browser's reason in a bar
 * and scrolls to the field.
 */
export default function FormProblemBar() {
  const [message, setMessage] = useState('')
  const shownAt = useRef(0)
  useEffect(() => {
    let timer
    function onInvalid(event) {
      const field = event.target
      if (Date.now() - shownAt.current < 400) return // only the first wrong field per tap
      shownAt.current = Date.now()
      const label = field.closest('label')?.querySelector('.field-label')?.textContent?.trim()
      const reason = field.validationMessage || 'Please check this field.'
      setMessage(label ? `${label.replace(/\s*\([^)]*\)\s*/g, ' ').trim()}: ${reason}` : reason)
      field.scrollIntoView({ behavior: 'smooth', block: 'center' })
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setMessage(''), 6000)
    }
    document.addEventListener('invalid', onInvalid, true)
    return () => { document.removeEventListener('invalid', onInvalid, true); window.clearTimeout(timer) }
  }, [])
  if (!message) return null
  return (
    <div className="form-problem-bar" role="alert">
      <span>{message}</span>
      <button type="button" className="btn btn-sm" onClick={() => setMessage('')}>OK</button>
    </div>
  )
}
