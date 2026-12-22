import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './styles/ekimove.css'

import App from './App.jsx'
import { captureInstallPrompt } from './hooks/useInstallPrompt.js'
import { keepAppUpdated } from './utils/appUpdates.js'

captureInstallPrompt()
keepAppUpdated()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
