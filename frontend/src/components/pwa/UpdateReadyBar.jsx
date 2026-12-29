import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { applyPendingUpdate } from '../../utils/appUpdates.js'

/** Shows nothing. When a new version is waiting, switches to it as the person moves to another page. */
export default function UpdateReadyBar() {
  const { pathname } = useLocation()
  useEffect(() => { applyPendingUpdate() }, [pathname])
  return null
}
