import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { getAuthOptions, registerPassenger } from '../../services/authService.js'
import AuthLayout from '../../layouts/AuthLayout.jsx'
import Alert from '../../components/ui/Alert.jsx'
import PasswordInput from '../../components/ui/PasswordInput.jsx'
import {
  NAME_MAX, PASSWORD_MAX, PASSWORD_MIN, emailProblem, inviteTyping, nameProblem, nameTyping, nigerianMobile,
  passwordProblem, phoneProblem, phoneTyping,
} from '../../utils/inputRules.js'

function safeReturnPath(value) {
  if (typeof value !== 'string') return null
  if (!value.startsWith('/') || value.startsWith('//')) return null
  if (value.startsWith('/admin') || value.startsWith('/driver')) return null
  return value
}

export default function RegisterPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const returnTo = safeReturnPath(location.state?.from)

  const [form, setForm] = useState({
    full_name: '',
    phone: '',
    email: '',
    referral_code: inviteTyping(new URLSearchParams(location.search).get('ref') || ''),
    password: '',
    confirmPassword: '',
  })
  const [options, setOptions] = useState(null)
  const [agree, setAgree] = useState(false)
  const [touched, setTouched] = useState({})
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let active = true
    getAuthOptions().then((result) => active && setOptions(result))
    return () => {
      active = false
    }
  }, [])

  const typing = { full_name: nameTyping, phone: phoneTyping, email: (value) => value.replace(/\s/g, '').slice(0, 254) }

  function update(event) {
    const { name, value } = event.target
    setForm((current) => ({
      ...current,
      [name]: typing[name] ? typing[name](value) : value,
    }))
  }

  function touch(event) {
    const { name } = event.target
    setTouched((current) => ({ ...current, [name]: true }))
  }

  const problems = {
    full_name: nameProblem(form.full_name),
    phone: phoneProblem(form.phone),
    email: emailProblem(form.email),
    password: passwordProblem(form.password, { name: form.full_name, phone: form.phone, email: form.email }),
  }
  const showProblem = (name) => (touched[name] && problems[name]) || ''

  async function submit(event) {
    event.preventDefault()
    setError('')
    setTouched({ full_name: true, phone: true, email: true, password: true })

    const firstBad = ['full_name', 'phone', 'email', 'password'].find((name) => problems[name])
    if (firstBad) {
      setError(problems[firstBad])
      document.getElementById(firstBad)?.focus()
      return
    }

    if (form.password !== form.confirmPassword) {
      setError('Your passwords do not match.')
      return
    }

    if (!agree) {
      setError('Please read and agree to EkiMove’s policies to continue.')
      return
    }

    setLoading(true)

    try {
      await registerPassenger({
        full_name: form.full_name.trim().replace(/\s+/g, ' '),
        phone: nigerianMobile(form.phone),
        email: form.email.trim().toLowerCase(),
        referral_code: form.referral_code,
        password: form.password,
        accept_policies: true,
      })

      navigate(returnTo || '/dashboard', { replace: true })
    } catch (err) {
      setError(err.message || 'Registration failed. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const passwordsMatch = form.password === form.confirmPassword

  return (
    <AuthLayout
      title="Your next journey starts here."
      intro="Create an account to book rides, car hire, travel and moving."
      heading="Create your account"
      subheading="A few details are all we need to get you moving."
    >
      <form className="form" onSubmit={submit}>
        <label className="field" htmlFor="full_name">
          <span className="field-label">Full name</span>
          <input
            id="full_name"
            className="input"
            name="full_name"
            type="text"
            autoComplete="name"
            placeholder="As drivers should know you"
            value={form.full_name}
            onChange={update}
            onBlur={touch}
            minLength={2}
            maxLength={NAME_MAX}
            aria-invalid={Boolean(showProblem('full_name'))}
            aria-describedby="name-hint"
            required
          />
          <span id="name-hint" className={`field-hint ${showProblem('full_name') ? 'field-hint-error' : ''}`}>
            {showProblem('full_name') || 'Letters only — no numbers or links.'}
          </span>
        </label>

        <label className="field" htmlFor="phone">
          <span className="field-label">Phone number</span>
          <input
            id="phone"
            className="input"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="e.g. 0803 123 4567"
            value={form.phone}
            onChange={update}
            onBlur={touch}
            minLength={10}
            maxLength={18}
            aria-invalid={Boolean(showProblem('phone'))}
            aria-describedby="phone-hint"
            required
          />
          <span id="phone-hint" className={`field-hint ${showProblem('phone') ? 'field-hint-error' : ''}`}>
            {showProblem('phone') || 'Your driver and payments use this number.'}
          </span>
        </label>

        <label className="field" htmlFor="email">
          <span className="field-label">Email address</span>
          <input
            id="email"
            className="input"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="you@example.com"
            value={form.email}
            onChange={update}
            onBlur={touch}
            maxLength={254}
            aria-invalid={Boolean(showProblem('email'))}
            aria-describedby="email-hint"
            required
          />
          <span id="email-hint" className={`field-hint ${showProblem('email') ? 'field-hint-error' : ''}`}
            aria-live="polite">
            {showProblem('email') || (options?.email
              ? 'We’ll email you a 6-digit code to confirm your account.'
              : 'You can sign in with your phone number or this email.')}
          </span>
        </label>

        <div className="field">
          <label className="field-label" htmlFor="password">
            Password
          </label>
          <PasswordInput
            id="password"
            name="password"
            autoComplete="new-password"
            placeholder={`At least ${PASSWORD_MIN} characters`}
            value={form.password}
            onChange={update}
            onBlur={touch}
            minLength={PASSWORD_MIN}
            maxLength={PASSWORD_MAX}
            aria-invalid={Boolean(form.password && problems.password && touched.password)}
            aria-describedby="password-hint"
            required
          />
          <span
            className={`field-hint ${form.password ? (problems.password ? (touched.password ? 'field-hint-error' : '') : 'field-hint-ok') : ''}`}
            id="password-hint"
            aria-live="polite"
          >
            {form.password
              ? problems.password || 'Strong enough. Keep it to yourself.'
              : `Use at least ${PASSWORD_MIN} characters. A short phrase only you would know is easy to remember.`}
          </span>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="confirmPassword">
            Confirm password
          </label>
          <PasswordInput
            id="confirmPassword"
            name="confirmPassword"
            autoComplete="new-password"
            placeholder="Type it again"
            value={form.confirmPassword}
            onChange={update}
            maxLength={PASSWORD_MAX}
            aria-describedby="confirm-hint"
            required
          />
          <span
            id="confirm-hint"
            className={`field-hint ${form.confirmPassword ? (passwordsMatch ? 'field-hint-ok' : 'field-hint-error') : ''}`}
            aria-live="polite"
          >
            {form.confirmPassword
              ? passwordsMatch
                ? 'Passwords match.'
                : 'Passwords do not match yet.'
              : ''}
          </span>
        </div>

        <label className="field" htmlFor="referral_code">
          <span className="field-label">Invite code (optional)</span>
          <input id="referral_code" className="input" name="referral_code" autoCapitalize="characters" spellCheck={false}
            maxLength={40} value={form.referral_code} placeholder="From a friend"
            onChange={(event) => setForm((current) => ({ ...current, referral_code: inviteTyping(event.target.value) }))} />
          {form.referral_code && <span className="field-hint">You’ll get money off your first ride.</span>}
        </label>

        <label className="check-row">
          <input type="checkbox" checked={agree} onChange={(event) => setAgree(event.target.checked)} />
          <span>
            I agree to EkiMove’s{' '}
            <Link className="text-link" to="/policies/terms" target="_blank" rel="noreferrer">Terms</Link>,{' '}
            <Link className="text-link" to="/policies/privacy" target="_blank" rel="noreferrer">Privacy Policy</Link>{' '}
            and{' '}
            <Link className="text-link" to="/policies/community" target="_blank" rel="noreferrer">Safety Guidelines</Link>.
            {' '}I understand that EkiMove connects me with independent, verified drivers and does not own or operate
            the vehicles.
          </span>
        </label>

        <Alert tone="error">{error}</Alert>

        <button className="btn btn-accent btn-lg btn-block" type="submit" disabled={loading}>
          {loading ? 'Creating your account…' : 'Create account'}
        </button>
      </form>

      <p className="auth-switch">
        Already have an account?{' '}
        <Link to="/login" state={location.state}>
          Sign in
        </Link>
      </p>
    </AuthLayout>
  )
}
