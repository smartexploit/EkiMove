import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import AdminShell from '../../layouts/AdminShell.jsx'
import Alert from '../../components/ui/Alert.jsx'
import { apiRequest } from '../../services/authService.js'
import { formatDateTime } from '../../utils/format.js'

const TOOL_NAMES = {
  quote_trip: 'Fare checks',
  get_my_bookings: 'Booking lookups',
  get_my_rides: 'Ride lookups',
  check_my_payment: 'Payment checks',
  get_driver_eta: "Where's my driver",
  cancellation_terms: 'Cancel questions',
  contact_support: 'Sent to support',
  suggest_button: 'Buttons offered',
  driver_check: 'Driver: no offers',
  driver_earnings: 'Driver: earnings',
  list_places: 'Place lists',
  report_missing_info: "Couldn't answer",
  get_payment_and_support_info: 'Payment info',
  look_up_location: 'Map lookups',
  estimate_driving_route: 'Route estimates',
  get_my_driver_status: 'Driver status',
}

function Stat({ label, value }) {
  return (
    <div className="stat">
      <p className="stat-label">{label}</p>
      <p className="stat-value">{value}</p>
    </div>
  )
}

function Exchange({ row }) {
  return (
    <li className="list-item" style={{ display: 'block' }}>
      <p className="small muted" style={{ margin: 0 }}>
        {formatDateTime(row.at)} · {row.role}{row.gap ? ` · Missing: ${row.gap}` : ''}
      </p>
      <p style={{ margin: '6px 0 4px', fontWeight: 700 }}>{row.question}</p>
      <p className="small" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{row.reply}</p>
    </li>
  )
}

function Section({ title, note, rows }) {
  return (
    <section className="stack stack-sm">
      <h2 className="section-title">{title}</h2>
      {note && <p className="small muted" style={{ margin: 0 }}>{note}</p>}
      {rows.length === 0
        ? <p className="card muted small">Nothing here for this period.</p>
        : <ul className="list-card" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
          {rows.map((row) => <Exchange key={row.id} row={row} />)}
        </ul>}
    </section>
  )
}

export default function AdminAtonaPage() {
  const [days, setDays] = useState(7)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')

  const load = useCallback(() => apiRequest(`/api/v1/admin/atona/insights?days=${days}`)
    .then((result) => { setData(result); setError('') })
    .catch((err) => setError(err.message || 'Could not load Atọ́nà insights.')), [days])
  useEffect(() => { load() }, [load])

  return (
    <AdminShell
      title="Atọ́nà insights"
      description="What people ask the assistant, what it couldn't answer, and replies marked unhelpful. Chats are kept 60 days."
      actions={(
        <button type="button" className="btn btn-sm" onClick={load}>
          <RefreshCw size={16} aria-hidden="true" /> Refresh
        </button>
      )}
    >
      <div className="stack stack-lg">
        <div className="chip-row" role="group" aria-label="Period">
          {[1, 7, 30].map((d) => (
            <button key={d} type="button" className="pill" aria-pressed={days === d} onClick={() => setDays(d)}>
              {d === 1 ? 'Today' : `Last ${d} days`}
            </button>
          ))}
        </div>
        {error && <Alert tone="error">{error}</Alert>}
        {!data && !error && <div className="loading-block" role="status"><span className="spinner" aria-hidden="true" /> Loading…</div>}
        {data && (
          <>
            <div className="stat-grid">
              <Stat label="Questions" value={data.questions} />
              <Stat label="Signed-in people" value={data.people} />
              <Stat label="Sent to support" value={data.handed_to_support} />
              <Stat label="Helpful / not helpful" value={`${data.helpful} / ${data.not_helpful}`} />
            </div>
            {data.top_tools.length > 0 && (
              <section className="stack stack-sm">
                <h2 className="section-title">What it was used for</h2>
                <div className="chip-row">
                  {data.top_tools.map(([tool, count]) => (
                    <span key={tool} className="pill" style={{ display: "inline-flex", alignItems: "center" }}>{TOOL_NAMES[tool] || tool}: {count}</span>
                  ))}
                </div>
              </section>
            )}
            <Section title="Couldn't answer" rows={data.couldnt_answer}
              note="Questions with no fact or tool behind them. Add the missing detail to the app or the website, or ask for it to be added to Atọ́nà." />
            <Section title="Marked not helpful" rows={data.marked_unhelpful} />
            <Section title="Latest questions" rows={data.recent} />
          </>
        )}
      </div>
    </AdminShell>
  )
}
