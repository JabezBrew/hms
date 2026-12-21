import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { publishBuildInfo } from './lib/build-info.js'
import { registerOnLoad } from './lib/service-worker-registration.js'
import { getAuthValue } from './lib/auth-storage.js'
import { isStandaloneOpsDashboardHost } from './features/ops/host.js'
import LoginEntry from './app/LoginEntry.jsx'
import UpdateNotice from './app/UpdateNotice.jsx'
import { captureResetLink } from './lib/resetLink'

captureResetLink()
const build = publishBuildInfo()
const standalone = isStandaloneOpsDashboardHost()
const early = !standalone && window.location.pathname === '/login' && !getAuthValue('user')
const root = createRoot(document.getElementById('root'))
let updateReady = false
let runtime

function renderShell() {
  root.render(
    <StrictMode>
      <LoginEntry early={early} runtime={runtime} />
      {updateReady && <UpdateNotice />}
    </StrictMode>,
  )
}

if (early) renderShell()
void import('./startup.js').then(module => {
  runtime = module.default
  renderShell()
}).catch(() => {
  runtime = null
  renderShell()
})

if (!standalone) {
  const showUpdate = () => {
    updateReady = true
    if (early || runtime !== undefined) renderShell()
  }
  registerOnLoad(build, () => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(showUpdate, { timeout: 1500 })
    } else {
      window.setTimeout(showUpdate, 1000)
    }
  })
}
