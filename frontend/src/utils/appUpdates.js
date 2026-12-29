/**
 * Keeps the installed app (PWA) up to date. Phones show the copy of the app saved on them, so
 * after a release people could keep seeing the old version. A new version downloads in the
 * background and is switched to at a safe moment:
 * - straight away if the page was only just opened, or it's a reading page (home, fares, FAQ,
 *   policies, area pages), where nothing typed can be lost;
 * - otherwise quietly, with no message: the next time the person moves to another page, or
 *   leaves the app and comes back.
 * It checks for a new version whenever the app comes back to the screen, and every 30 minutes.
 */
const JUST_OPENED_MS = 15000
const READING_PAGES = [/^\/$/, /^\/fares\/?$/, /^\/faq\/?$/, /^\/policies\/?/, /^\/areas\//]

let pending = false

/** Called on every page change: switches to a waiting new version, if there is one. */
export function applyPendingUpdate() {
  if (pending) window.location.reload()
}

export function keepAppUpdated() {
  if (!('serviceWorker' in navigator)) return
  const hadController = Boolean(navigator.serviceWorker.controller)
  const openedAt = Date.now()
  let reloading = false
  const reload = () => {
    if (reloading) return
    reloading = true
    window.location.reload()
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return // first install, nothing to refresh
    const reading = READING_PAGES.some((page) => page.test(window.location.pathname))
    if (document.visibilityState === 'hidden' || reading || Date.now() - openedAt < JUST_OPENED_MS) {
      reload()
      return
    }
    pending = true
  })
  const check = () => {
    navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => {})
  }
  document.addEventListener('visibilitychange', () => {
    if (pending) reload() // leaving or coming back to the app
    else if (document.visibilityState === 'visible') check()
  })
  window.setInterval(check, 30 * 60 * 1000)
}
