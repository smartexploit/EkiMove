import { useState } from 'react'

/**
 * Two ways to pay when both are on: the passenger's own EkiMove account
 * number (`account`, a render function given a callback for when it can't be
 * used) and Paystack's checkout (`paystack`). If the account number can't be
 * used for this passenger, only Paystack shows.
 */
export default function PayTabs({ account, paystack }) {
  const [tab, setTab] = useState('account')
  const [accountOff, setAccountOff] = useState(false)
  if (accountOff) return paystack
  return (
    <div className="stack stack-sm">
      <div className="segmented segmented-block" role="tablist" aria-label="How to pay">
        {[['account', 'Account number'], ['paystack', 'Paystack']].map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key}
            className={tab === key ? 'is-active' : ''} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>
      <p className="muted small">
        {tab === 'account'
          ? 'Transfer from any bank app to your own EkiMove account number. It’s confirmed in seconds.'
          : 'Paystack’s secure page: card, USSD, or a one-off transfer account.'}
      </p>
      {tab === 'account' ? account(() => setAccountOff(true)) : paystack}
    </div>
  )
}
