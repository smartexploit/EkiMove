import { titleCase } from '../../utils/format.js'

const STATUS = {
  ride: {
    quote_requested: ['Waiting for quote', 'gold'],
    quoted: ['Quote ready', 'bright'],
    requested: ['Requested', 'gold'],
    assigned: ['Driver assigned', 'green'],
    driver_arriving: ['Driver arriving', 'bright'],
    in_progress: ['On the way', 'solid'],
    completed: ['Completed', 'neutral'],
    cancelled: ['Cancelled', 'red'],
    incident_review: ['Safety review', 'red'],
  },
  driverTrip: {
    assigned: ['Assigned', 'green'],
    driver_arriving: ['Arrived at pickup', 'bright'],
    in_progress: ['Trip in progress', 'solid'],
    completed: ['Completed', 'neutral'],
    cancelled: ['Cancelled', 'red'],
    incident_review: ['Incident under review', 'red'],
  },
  payment: {
    pending: ['Not yet paid', 'gold'],
    awaiting_confirmation: ['Awaiting verification', 'gold'],
    confirmed: ['Paid', 'green'],
    rejected: ['Rejected', 'red'],
    refunded: ['Refunded', 'neutral'],
  },
  payout: {
    queued: ['Waiting to send', 'gold'],
    processing: ['Sending', 'bright'],
    paid: ['Paid', 'green'],
    failed: ['Failed', 'red'],
  },
  verification: {
    pending: ['Under review', 'gold'],
    approved: ['Approved', 'green'],
    rejected: ['Not approved', 'red'],
    suspended: ['Suspended', 'red'],
  },
  incident: {
    open: ['Open', 'red'],
    investigating: ['Investigating', 'gold'],
    resolved: ['Resolved', 'green'],
  },
  ticket: {
    awaiting_payment: ['Waiting for payment', 'gold'],
    reserved: ['Seat reserved', 'bright'],
    paid: ['Paid', 'green'],
    cancelled: ['Cancelled', 'red'],
    expired: ['Expired', 'neutral'],
  },
  hire: {
    finding: ['Finding a driver', 'bright'],
    awaiting_payment: ['Driver ready: pay now', 'gold'],
    reserved: ['Extra time to pay', 'gold'],
    paid: ['Paid', 'green'],
    cancelled: ['Cancelled', 'red'],
    expired: ['Not paid in time', 'neutral'],
  },
  departure: {
    open: ['Open for booking', 'green'],
    closed: ['Booking closed', 'gold'],
    departed: ['On the road', 'solid'],
    completed: ['Arrived', 'neutral'],
    cancelled: ['Cancelled', 'red'],
  },
  area: {
    draft: ['Draft', 'neutral'],
    pending: ['Pending', 'gold'],
    active: ['Active', 'green'],
    inactive: ['Inactive', 'neutral'],
  },
}

export default function StatusBadge({ status, kind = 'ride' }) {
  const [label, tone] = STATUS[kind]?.[status] || [
    titleCase(status) || 'Unknown',
    'neutral',
  ]

  return (
    <span className={`badge ${tone === 'neutral' ? '' : `badge-${tone}`}`.trim()}>
      {label}
    </span>
  )
}
