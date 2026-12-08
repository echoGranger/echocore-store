import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import './events.css'
import './components/backgrounds/StoreBackgrounds.css'
import { applyCachedTheme, bootstrapThemeFromStorage } from './lib/theme'
import { bootstrapEventLook } from './lib/storeEvents'
import { installGlobalErrorLogging } from './lib/siteLogs'
import { enforceCanonicalHost } from './lib/siteDomain'
import { clearChunkReloadGuard } from './lib/lazyRetry'
import { preloadCachedCatalog } from './lib/storefrontCache'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'

// Apex → www in production. Requires clean DNS so apex actually loads the SPA.
if (enforceCanonicalHost()) {
  // Hard navigation in progress — do not mount React on the wrong host.
} else {
  // Successful boot after a stale-chunk reload — allow a future deploy to auto-reload again
  clearChunkReloadGuard()
  bootstrapThemeFromStorage()
  applyCachedTheme()
  bootstrapEventLook()
  installGlobalErrorLogging()

  const savedLang = typeof localStorage !== 'undefined' && localStorage.getItem('echocore-lang') === 'en' ? 'en' : 'ar'

  const mount = () => createRoot(document.getElementById('root')).render(
    <StrictMode>
      <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || undefined}>
        <ErrorBoundary lang={savedLang}>
          <App />
        </ErrorBoundary>
      </BrowserRouter>
    </StrictMode>,
  )
  // A big saved catalog lives in IndexedDB; read it first so repeat visits render at once.
  preloadCachedCatalog().catch(() => {}).finally(mount)
}
