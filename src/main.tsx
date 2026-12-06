import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './framework/theme.css'
import App from './App.tsx'
import { staleShell } from './framework/staleShell'

// Before anything can fail: the healer must see this document's ORIGINAL controller,
// or a worker swap that lands first reads as the page's own (#426).
staleShell()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
