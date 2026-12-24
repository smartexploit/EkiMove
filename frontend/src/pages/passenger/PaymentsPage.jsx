import { useCallback, useEffect, useState } from 'react'
import { goToInterswitch } from '../../utils/interswitch.js'
import { Link, useSearchParams } from 'react-router-dom'
import { CreditCard, Landmark, Wallet } from 'lucide-react'
import AppShell from '../../layouts/AppShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import StatusBadge from '../../components/ui/StatusBadge.jsx'
import SupportContacts from '../../components/SupportContacts.jsx'
import CopyButton from '../../components/ui/CopyButton.jsx'
import InstantTransfer from '../../components/payments/InstantTransfer.jsx'
import PayTabs from '../../components/payments/PayTabs.jsx'
import useBusinessInfo from '../../hooks/useBusinessInfo.js'
import { apiRequest } from '../../services/authService.js'
import {
  getRidePayment,
  initiateRidePayment,
  submitTransferReference,
  initiateInterswitchPayment,
  verifyInterswitchPayment,
  startRidePaystack,
  verifyRidePaystack,
} from '../../services/paymentService.js'
import { formatNaira } from '../../utils/format.js'
import Select from '../../components/ui/Select.jsx'

function BankDetails({ amount }) {
  const { bank_transfer: bank, loaded } = useBusinessInfo()

  if (!loaded) return null

  if (!bank.configured) {
    return (
      <Alert tone="warning">
        <p style={{ fontWeight: 700 }}>Account details aren't available here yet.</p>
        <p style={{ marginTop: 4 }}>
          Please contact EkiMove support for the account to pay into, and use
          only official EkiMove channels.
        </p>
        <SupportContacts className="stack stack-sm" linkClassName="contact-link text-link" />
      </Alert>
    )
  }

  return (
    <dl className="card card-outline rows bank-details">
      <div>
        <dt>Bank</dt>
        <dd>{bank.bank_name}</dd>
      </div>
      <div>
        <dt>Account number</dt>
        <dd className="row" style={{ justifyContent: 'flex-end', gap: 10 }}>
          <span style={{ fontSize: 20, letterSpacing: '0.04em' }}>{bank.account_number}</span>
          <CopyButton value={bank.account_number} label="account number" />
        </dd>
      </div>
      <div>
        <dt>Account name</dt>
        <dd>{bank.account_name}</dd>
      </div>
      {amount != null && (
        <div>
          <dt>Amount to send</dt>
          <dd className="money" style={{ fontSize: 20, color: 'var(--green-800)' }}>{formatNaira(amount)}</dd>
        </div>
      )}
    </dl>
  )
}

/** Paystack's checkout: card, bank transfer or USSD. The only option when Paystack is set up. */
function PaystackRidePay({ rideId, amount, payment, onPayment }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const paid = payment?.status === 'confirmed'
  const transferBeingChecked = payment?.method === 'bank_transfer' && payment?.status === 'awaiting_confirmation'

  async function pay() {
    setBusy('pay')
    setError('')
    try {
      const result = await startRidePaystack(rideId)
      onPayment(result.payment)
      if (result.authorization_url) {
        setNote('Taking you to Paystack…')
        window.location.assign(result.authorization_url)
        return
      }
      setNote(result.payment?.status === 'confirmed' ? 'This ride is already paid.' : '')
    } catch (err) {
      setError(err.message || 'Couldn’t start the payment. Try again.')
    }
    setBusy('')
  }

  async function check() {
    setBusy('check')
    setError('')
    try {
      const result = await verifyRidePaystack(rideId)
      onPayment(result)
      setNote(result.status === 'confirmed' ? 'Payment received. Your ride is paid.'
        : 'We haven’t received this payment yet. If you’ve just paid, check again in a minute.')
    } catch (err) {
      setError(err.message || 'Couldn’t check the payment.')
    }
    setBusy('')
  }

  if (!rideId) return <Alert tone="warning">Choose the ride you’re paying for at the top first.</Alert>
  if (paid) return <Alert tone="success">This ride is paid. Your driver can start the trip.</Alert>
  if (transferBeingChecked) {
    return (
      <Alert tone="info">
        You’ve already sent a bank transfer for this ride ({payment.transfer_reference}), and the EkiMove team
        is checking it. Please don’t pay again.
      </Alert>
    )
  }
  return (
    <div className="card stack">
      <Alert tone="error">{error}</Alert>
      {note && <p className="small" role="status">{note}</p>}
      <p>
        Pay <strong>{amount != null ? formatNaira(amount) : 'your fare'}</strong> securely with Paystack: card,
        bank transfer or USSD. Your ride is marked paid as soon as the payment goes through.
      </p>
      <div className="row">
        <button type="button" className="btn btn-primary" onClick={pay} disabled={Boolean(busy)}>
          {busy === 'pay' ? 'Opening Paystack…' : `Pay ${amount != null ? formatNaira(amount) : ''} with Paystack`}
        </button>
        {payment?.method === 'paystack' && (
          <button type="button" className="btn" onClick={check} disabled={Boolean(busy)}>
            {busy === 'check' ? 'Checking…' : 'I’ve paid: check now'}
          </button>
        )}
      </div>
    </div>
  )
}

export default function PaymentsPage() {
  const [searchParams] = useSearchParams()
  const [rideId, setRideId] = useState(() => {
    const value = searchParams.get('rideId')
    return value && /^\d+$/.test(value) ? value : ''
  })
  const [rides, setRides] = useState({ loaded: false, items: [] })
  const [reference, setReference] = useState('')
  const [email, setEmail] = useState('')
  // null until the passenger picks one; then the default follows their payment.
  const [methodChoice, setMethod] = useState(null)
  const [payment, setPayment] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    apiRequest('/api/v1/ride-requests/my-rides?limit=10')
      .then((data) => {
        if (!active) return
        const assigned = Array.isArray(data)
          ? data.filter(
              // Only rides still waiting for pickup can be paid for.
              (ride) =>
                ride.assigned_ride_id &&
                ['assigned', 'driver_arriving'].includes(ride.ride_status),
            )
          : []
        setRides({ loaded: true, items: assigned })
      })
      .catch(() => {
        if (active) setRides({ loaded: true, items: [] })
      })
    return () => {
      active = false
    }
  }, [])

  // With exactly one payable ride, select it without asking.
  const effectiveRideId =
    rideId || (rides.items.length === 1 ? String(rides.items[0].assigned_ride_id) : '')
  const selectedRide = rides.items.find(
    (ride) => String(ride.assigned_ride_id) === effectiveRideId,
  )
  const currentPayment =
    payment && String(payment.ride_id) === effectiveRideId ? payment : null

  // Load any payment already started for the selected ride, so the page opens
  // on the right step (e.g. a card checkout that wasn't finished).
  useEffect(() => {
    if (!effectiveRideId) return undefined
    let active = true
    getRidePayment(Number(effectiveRideId))
      .then((result) => {
        if (active) setPayment((current) => (current && String(current.ride_id) === effectiveRideId ? current : result))
      })
      .catch(() => { /* no payment yet */ })
    return () => {
      active = false
    }
  }, [effectiveRideId])
  // Coming back from Interswitch checkout (?txnref=…): check the payment straight
  // away, so the passenger doesn't have to tap "Verify payment" themselves.
  const returnedRef = searchParams.get('txnref')
  useEffect(() => {
    if (!returnedRef || !effectiveRideId) return undefined
    let active = true
    verifyInterswitchPayment(Number(effectiveRideId))
      .then((result) => {
        if (!active) return
        setPayment(result)
        setMessage(result.status === 'confirmed' ? 'Payment confirmed by Interswitch.'
          : `Payment status: ${result.status.replaceAll('_', ' ')}.`)
      })
      .catch(() => {
        if (active) setMessage('We couldn’t confirm the card payment yet. If you paid, tap “Verify payment” in a minute.')
      })
    return () => {
      active = false
    }
  }, [returnedRef, effectiveRideId])
  const { instant_transfers: instant, card_payments: card, paystack_checkout: paystackInfo } = useBusinessInfo()
  const paystackOn = Boolean(paystackInfo?.enabled)
  // Back from Paystack (?paid=1): check the payment straight away.
  const returnedPaystack = searchParams.get('paid') === '1' || Boolean(searchParams.get('reference'))
  useEffect(() => {
    if (!paystackOn || !returnedPaystack || !effectiveRideId) return undefined
    let active = true
    verifyRidePaystack(Number(effectiveRideId))
      .then((result) => {
        if (!active) return
        setPayment(result)
        setMessage(result.status === 'confirmed' ? 'Payment received. Your ride is paid.'
          : 'We haven’t received this payment yet. If you paid, tap “I’ve paid: check now” in a minute.')
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [paystackOn, returnedPaystack, effectiveRideId])
  const cardOn = Boolean(card?.enabled)
  const [instantUnavailable, setInstantUnavailable] = useState(false)
  const instantOn = Boolean(instant?.enabled) && !instantUnavailable
  const unpaidCard = currentPayment?.method === 'interswitch' && ['pending', 'rejected'].includes(currentPayment?.status)
  const transferStarted = currentPayment?.method === 'bank_transfer'
  // Open on the method the passenger actually started for this ride.
  const method = !cardOn ? 'bank_transfer' : methodChoice ?? (currentPayment?.method === 'interswitch' && currentPayment.status !== 'confirmed'
    ? 'interswitch' : 'bank_transfer')
  const isPaid =
    currentPayment?.status === 'confirmed' ||
    (!currentPayment && selectedRide?.payment_status === 'confirmed')

  const handleInstantPaid = useCallback((result) => {
    setPayment(result)
    setError('')
    setMessage('Payment received. Your ride is paid.')
  }, [])

  function validRideId() {
    const id = Number(effectiveRideId)
    if (!Number.isInteger(id) || id < 1) {
      setError('Choose the ride you want to pay for.')
      return null
    }
    return id
  }

  async function runAction(action) {
    const id = validRideId()
    if (!id) return

    setError('')
    setMessage('')
    setBusy(true)
    try {
      const result = await action(id)
      setPayment(result.payment || result)
      setReference((result.payment || result).transfer_reference || '')
      const updated = result.payment || result
      setMessage(
        updated.status === 'pending'
          ? 'Now enter your transfer reference below.'
          : updated.status === 'awaiting_confirmation'
            ? 'Reference received.'
            : 'Payment status updated.',
      )
    } catch (err) {
      setError(err.message || 'Unable to process the payment request.')
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmitReference(event) {
    event.preventDefault()
    if (reference.trim().length < 3) {
      setError('Enter a valid bank transfer reference.')
      return
    }
    await runAction((id) => submitTransferReference(id, reference))
  }

  async function startInterswitch() {
    const id = validRideId()
    if (!id) return

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter a valid email address for checkout.')
      return
    }

    setError('')
    setMessage('')
    setBusy(true)

    try {
      const result = await initiateInterswitchPayment(id, email)
      setPayment(result.payment)

      if (!result.checkout) {
        setMessage(`Payment status: ${result.payment.status.replaceAll('_', ' ')}.`)
        setBusy(false)
        return
      }

      const returnUrl = new URL('/payments', window.location.origin)
      returnUrl.searchParams.set('rideId', String(id))
      setMessage('Taking you to Interswitch secure checkout…')
      goToInterswitch(result.checkout, {
        returnPath: `${returnUrl.pathname}${returnUrl.search}`,
        itemName: 'EkiMove ride payment',
        customerName: result.payment.passenger_name || '',
        customerId: result.payment.ride_id,
      })
    } catch (err) {
      setError(err.message || 'Unable to start Interswitch checkout.')
      setBusy(false)
    }
  }

  async function checkStatus() {
    const id = validRideId()
    if (!id) return

    if (method === 'interswitch') {
      setError('')
      setMessage('')
      setBusy(true)
      try {
        const result = await verifyInterswitchPayment(id)
        setPayment(result)
        setMessage(
          result.status === 'confirmed'
            ? 'Payment confirmed by Interswitch.'
            : `Payment status: ${result.status.replaceAll('_', ' ')}.`,
        )
      } catch (err) {
        // If no Interswitch payment exists yet, show the current payment
        // record from the standard status endpoint instead.
        try {
          const result = await getRidePayment(id)
          setPayment(result.payment || result)
          setMessage('Current payment status loaded.')
        } catch {
          setError(err.message || 'Unable to check payment status.')
        }
      } finally {
        setBusy(false)
      }
      return
    }

    await runAction(getRidePayment)
  }

  const amountDue = currentPayment?.amount ?? selectedRide?.amount_to_pay ?? selectedRide?.quoted_fare ?? null
  const needsReference =
    !instantOn &&
    currentPayment &&
    currentPayment.method !== 'interswitch' &&
    ['pending', 'rejected'].includes(currentPayment.status)

  return (
    <AppShell
      title="Payments"
      description="Pay for a ride once a driver has been assigned. Cash isn't accepted."
    >
      {rides.loaded && rides.items.length === 0 && !rideId ? (
        <div className="card empty">
          <span className="empty-icon"><Wallet size={28} aria-hidden="true" /></span>
          <h2>Nothing to pay yet</h2>
          <p className="muted" style={{ maxWidth: 420 }}>
            You can pay once a driver has been assigned to one of your rides.
          </p>
          <Link className="btn btn-primary" to="/my-rides">
            Go to my rides
          </Link>
        </div>
      ) : (
        <div className="two-col">
          <div className="stack">
            <Alert tone="error">{error}</Alert>
            <Alert tone="success">{message}</Alert>

            <label className="field">
              <span className="field-label">Ride</span>
              <Select
                id="payment-ride-id"
                value={effectiveRideId}
                onChange={(event) => {
                  setRideId(event.target.value)
                  setError('')
                  setMessage('')
                }}
                disabled={busy}
              >
                <option value="">Choose a ride</option>
                {rides.items.map((ride) => (
                  <option key={ride.assigned_ride_id} value={String(ride.assigned_ride_id)}>
                    Ride #{ride.assigned_ride_id} · {ride.origin_text} → {ride.destination_text}
                  </option>
                ))}
                {rideId && !selectedRide && (
                  <option value={rideId}>Ride #{rideId}</option>
                )}
              </Select>
            </label>

            {paystackOn ? (() => {
              const paystackPanel = (
                <PaystackRidePay rideId={effectiveRideId ? Number(effectiveRideId) : null} amount={amountDue}
                  payment={currentPayment || (isPaid ? { status: 'confirmed' } : null)} onPayment={setPayment} />
              )
              const settled = isPaid || (currentPayment?.method === 'bank_transfer'
                && currentPayment?.status === 'awaiting_confirmation')
              if (!instantOn || !effectiveRideId || settled) return paystackPanel
              return (
                <PayTabs paystack={paystackPanel} account={(off) => (
                  <InstantTransfer rideId={Number(effectiveRideId)} amount={amountDue} paid={isPaid}
                    onPaid={handleInstantPaid} onUnavailable={off} />
                )} />
              )
            })() : (<>
            {cardOn && (
            <fieldset className="choice-list">
              <legend className="choice-legend">Payment method</legend>
              <label className="choice">
                <input
                  type="radio"
                  name="payment-method"
                  value="bank_transfer"
                  checked={method === 'bank_transfer'}
                  onChange={() => setMethod('bank_transfer')}
                  disabled={busy}
                />
                <span className="choice-body">
                  <span className="choice-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Landmark size={18} aria-hidden="true" /> Bank transfer
                  </span>
                  <span className="choice-sub">
                    {instantOn ? 'Confirmed automatically in seconds' : 'Checked by the EkiMove team'}
                  </span>
                </span>
              </label>
              <label className="choice">
                <input
                  type="radio"
                  name="payment-method"
                  value="interswitch"
                  checked={method === 'interswitch'}
                  onChange={() => setMethod('interswitch')}
                  disabled={busy}
                />
                <span className="choice-body">
                  <span className="choice-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <CreditCard size={18} aria-hidden="true" /> Card or wallet
                  </span>
                  <span className="choice-sub">Interswitch secure checkout</span>
                </span>
              </label>
            </fieldset>
            )}

            {method === 'bank_transfer' && instantOn ? (
              <>
                <InstantTransfer
                  rideId={effectiveRideId ? Number(effectiveRideId) : null}
                  amount={amountDue}
                  paid={isPaid}
                  onPaid={handleInstantPaid}
                  onUnavailable={() => setInstantUnavailable(true)}
                />
                <div className="row">
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || !effectiveRideId}
                    onClick={checkStatus}
                  >
                    Check status now
                  </button>
                </div>
              </>
            ) : method === 'bank_transfer' ? (
              <>
                {instantUnavailable && (
                  <Alert tone="info">
                    Please pay into EkiMove's account below, then add your transfer reference.
                    Your own account number needs a phone number on your profile.
                  </Alert>
                )}
                <BankDetails amount={amountDue} />
                {!effectiveRideId ? (
                  <Alert tone="warning">Choose the ride you're paying for at the top first.</Alert>
                ) : currentPayment?.status === 'confirmed' ? (
                  <Alert tone="success">This ride is paid. Your driver can start the trip.</Alert>
                ) : unpaidCard ? (
                  <Alert tone="info">
                    {cardOn ? 'You started a card payment for this ride, but it wasn’t completed. To pay by bank transfer instead, send' : 'Card payments aren’t available right now, so please pay by bank transfer: send'}
                    {' '}exactly {amountDue != null ? formatNaira(amountDue) : 'the fare'} to the account
                    above, then tap <strong>I’ve sent the money</strong> and enter your transfer reference.
                  </Alert>
                ) : currentPayment?.status === 'rejected' ? (
                  <Alert tone="warning">
                    The EkiMove team couldn't match that reference to money in the account. Check the
                    reference on your receipt and submit it again, or contact support.
                  </Alert>
                ) : currentPayment?.status === 'pending' ? (
                  <Alert tone="info">Last step: enter your transfer reference below and submit it.</Alert>
                ) : currentPayment?.status === 'awaiting_confirmation' ? (
                  <Alert tone="info">
                    Thanks. We've got your reference ({currentPayment.transfer_reference}). The EkiMove
                    team will confirm as soon as they see the money in the account, and your driver can
                    then start the trip. Tap “Check status” to see if it's done.
                  </Alert>
                ) : (
                  <ol className="pay-steps">
                    <li>Send exactly {amountDue != null ? formatNaira(amountDue) : 'the fare'} to the account above from your bank app.</li>
                    <li>Tap <strong>I've sent the money</strong>.</li>
                    <li>Enter the transfer reference from your bank app or receipt, then submit it.</li>
                  </ol>
                )}
                {needsReference && (
                  <form className="card stack" onSubmit={handleSubmitReference}>
                    <label className="field" htmlFor="transfer-reference">
                      <span className="field-label">Transfer reference</span>
                      <input
                        id="transfer-reference"
                        className="input"
                        type="text"
                        minLength="3"
                        maxLength="120"
                        value={reference}
                        onChange={(event) => setReference(event.target.value)}
                        placeholder="From your bank app or receipt"
                        required
                      />
                      <span className="field-hint">
                        Usually called “Reference”, “Session ID” or “Transaction ID” on your receipt.
                      </span>
                    </label>
                    <button type="submit" className="btn btn-accent" disabled={busy}>
                      {busy ? 'Submitting…' : 'Submit reference'}
                    </button>
                  </form>
                )}
                <div className="row">
                  {(!currentPayment || unpaidCard) && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || !effectiveRideId}
                      onClick={() => runAction(initiateRidePayment)}
                    >
                      {busy ? 'Please wait…' : "I've sent the money"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || !effectiveRideId}
                    onClick={checkStatus}
                  >
                    Check status
                  </button>
                </div>
              </>
            ) : (
              <>
                {transferStarted && currentPayment?.status === 'awaiting_confirmation' && (
                  <Alert tone="warning">
                    You’ve already sent a bank transfer for this ride and we’re checking it. Please don’t pay
                    again by card. Switch back to Bank transfer and tap “Check status”.
                  </Alert>
                )}
                {transferStarted && currentPayment?.status === 'pending' && (
                  <Alert tone="info">
                    You chose bank transfer earlier. If you’ve already sent the money, don’t pay again: switch
                    back to Bank transfer and enter your transfer reference. Otherwise you can pay by card here.
                  </Alert>
                )}
                <label className="field" htmlFor="checkout-email">
                  <span className="field-label">Email for your receipt</span>
                  <input
                    id="checkout-email"
                    className="input"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@example.com"
                    aria-describedby="checkout-email-hint"
                    required
                  />
                  <span className="field-hint" id="checkout-email-hint">
                    Used for this checkout only. It isn't saved to your EkiMove profile.
                  </span>
                </label>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || !effectiveRideId || (transferStarted && currentPayment?.status === 'awaiting_confirmation')}
                    onClick={startInterswitch}
                  >
                    {busy ? 'Please wait…' : 'Continue to secure checkout'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || !effectiveRideId}
                    onClick={checkStatus}
                  >
                    Verify payment
                  </button>
                </div>
              </>
            )}
            </>)}
          </div>

          <aside className="stack" aria-live="polite">
            <div className="card stack">
              <div className="row row-between">
                <div>
                  <p className="muted small" style={{ fontWeight: 700 }}>Amount due</p>
                  <p className="money" style={{ fontSize: 32, color: 'var(--green-800)' }}>
                    {amountDue != null ? formatNaira(amountDue) : '—'}
                  </p>
                </div>
                <StatusBadge
                  status={currentPayment?.status || selectedRide?.payment_status || 'pending'}
                  kind="payment"
                />
              </div>
              {currentPayment && (
                <dl className="rows">
                  <div>
                    <dt>Ride</dt>
                    <dd>#{currentPayment.ride_id}</dd>
                  </div>
                  <div>
                    <dt>Method</dt>
                    <dd>{currentPayment.method === 'interswitch' ? 'Interswitch checkout'
                      : currentPayment.method === 'paystack' ? 'Paystack' : 'Bank transfer'}</dd>
                  </div>
                  {currentPayment.transfer_reference && (
                    <div>
                      <dt>Reference</dt>
                      <dd>{currentPayment.transfer_reference}</dd>
                    </div>
                  )}
                </dl>
              )}
            </div>


            <Alert tone="warning">
              {paystackOn
                ? instantOn
                  ? "Only pay to your own EkiMove account number or through Paystack on this page. Your ride is marked paid when the money arrives, never from a screenshot."
                  : "Only pay through the Paystack button on this page. EkiMove marks your ride paid after checking with Paystack, never from a screenshot."
                : currentPayment?.method === 'interswitch' || method === 'interswitch'
                ? "A checkout success message isn't proof of payment. EkiMove confirms it only after checking with Interswitch."
                : instantOn
                  ? "Only pay into your own EkiMove account number shown here. Your ride is marked paid when the money arrives, not from a screenshot."
                  : "Your payment is confirmed only after the EkiMove team checks the transfer. A screenshot alone doesn't confirm it."}
            </Alert>
          </aside>
        </div>
      )}
    </AppShell>
  )
}
