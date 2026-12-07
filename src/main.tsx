import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Fonts are bundled with the app (no third-party font servers).
// Allo Sharp is the app's sans (UI + most themes): Allo with its rounded corners made sharp,
// in the weights in use plus regular italic (src/assets/fonts/allo-sharp).
import './assets/fonts/allo-sharp/allo-sharp.css'
import '@fontsource-variable/space-grotesk'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/bricolage-grotesque'
import '@fontsource/archivo-black'
import '@fontsource/fraunces/400.css'
import '@fontsource/fraunces/400-italic.css'
import '@fontsource/fraunces/700.css'
import '@fontsource-variable/oswald'
import '@fontsource/space-mono/400.css'
import '@fontsource/space-mono/700.css'
import '@fontsource/caveat/500.css'
import '@fontsource/caveat/700.css'
import '@fontsource/courier-prime/400.css'
import '@fontsource/courier-prime/700.css'
import './index.css'
import App from './App.tsx'
import { fontsReady } from './lib/customFonts'

// Saved font files and the app's sans (Allo Sharp) load first, so themes that measure text don't cache
// fallback-font widths. Never wait longer than 800 ms.
const allo = document.fonts?.load("400 1em 'Allo Sharp'").catch(() => undefined) ?? Promise.resolve()
void Promise.race([Promise.all([fontsReady, allo]), new Promise((r) => setTimeout(r, 800))]).finally(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
)
