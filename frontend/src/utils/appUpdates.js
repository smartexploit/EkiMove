/**
 * Keeps the installed app (PWA) up to date. Phones keep showing the copy of the app saved on
 * them, so after a release people could see the old version for a while. This checks for a new
 * version whenever the app comes back to the screen (and hourly), and switches to it at a safe
 * moment: when the person returns to the app, never in the middle of what they're doing.
 */
export function keepAppUpdated() {
  if (!('serviceWorker' in navigator)) return
  const hadController = Boolean(navigator.serviceWorker.controller)
  let pending = false
  let reloading = false
  const reload = () => {
    if (reloading) return
    reloading = true
    window.location.reload()
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return // first install, nothing to refresh
    if (document.visibilityState === 'hidden') reload()
    else pending = true
  })
  const check = () => {
    navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => {})
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    if (pending) reload()
    else check()
  })
  window.setInterval(check, 60 * 60 * 1000)
}
