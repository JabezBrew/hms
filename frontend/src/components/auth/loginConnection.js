import { isHospitalEdge } from '../../lib/hospital-edge'

// A workstation on Hospital Edge can still reach HMS over its LAN during
// a WAN outage. The ordinary deployment requires an online browser.
export function isLoginOffline() {
  return navigator.onLine === false && !isHospitalEdge()
}

export function subscribeLoginConnection(notify) {
  window.addEventListener('offline', notify)
  window.addEventListener('online', notify)
  return () => {
    window.removeEventListener('offline', notify)
    window.removeEventListener('online', notify)
  }
}
