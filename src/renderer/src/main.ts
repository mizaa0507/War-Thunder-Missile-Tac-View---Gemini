import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/600.css'
import './styles.css'

import { App } from './App'

window.addEventListener('error', (e) => console.error(`[renderer] uncaught: ${e.message} @ ${e.filename}:${e.lineno}`))
window.addEventListener('unhandledrejection', (e) => console.error(`[renderer] unhandled rejection: ${String(e.reason)}`))

function bootstrap(): void {
  const viewportEl = document.getElementById('viewport')
  const hudEl = document.getElementById('hud')
  if (!viewportEl || !hudEl) throw new Error('Missing #viewport or #hud container')

  try {
    const app = new App(viewportEl, hudEl)
    app.start()
    if (import.meta.env.DEV) (window as unknown as { app: App }).app = app

    import.meta.hot?.dispose(() => app.dispose())
  } catch (err: unknown) {
    const errorObj = err as Error
    console.error('[renderer] failed to start', errorObj?.stack || String(err))
    ;(window as unknown as Record<string, unknown>).__lastErrorStack = errorObj?.stack || String(err)
    hudEl.innerHTML = `<div class="fatal"><h2>Failed to start renderer</h2><pre>${errorObj?.stack || String(err)}</pre></div>`
  }
}

bootstrap()
