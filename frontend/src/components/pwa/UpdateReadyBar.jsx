import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { UPDATE_READY_EVENT, reloadForUpdate } from '../../utils/appUpdates.js'

/** "A new version of EkiMove is ready" with a refresh button, shown after a release. */
export default function UpdateReadyBar() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const show = () => setReady(true)
    window.addEventListener(UPDATE_READY_EVENT, show)
    return () => window.removeEventListener(UPDATE_READY_EVENT, show)
  }, [])
  if (!ready) return null
  return (
    <div className="update-bar" role="status">
      <span>A new version of EkiMove is ready.</span>
      <button type="button" className="btn btn-sm" onClick={reloadForUpdate}>
        <RefreshCw size={16} aria-hidden="true" /> Refresh
      </button>
      <button type="button" className="update-bar-later" onClick={() => setReady(false)}>Later</button>
    </div>
  )
}
