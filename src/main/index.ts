import { app, BrowserWindow, Menu, shell } from 'electron'
import { join } from 'node:path'

const isDev = !app.isPackaged && !!process.env['ELECTRON_RENDERER_URL']

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'Missile TacView',
    backgroundColor: '#070a10',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.once('ready-to-show', () => win.show())

  // Open external links in the OS browser instead of new Electron windows.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  attachDiagnostics(win)

  const wc = win.webContents
  if (process.env['VERIFY_SEEKER_VISIBILITY'] === '1') {
    wc.on('did-finish-load', async () => {
      try {
        await new Promise((r) => setTimeout(r, 1000))
        const fs = await import('node:fs')
        const p = await import('node:path')

        // 1. Capture Orbit mode state & screenshot
        const orbitImg = await wc.capturePage()
        fs.writeFileSync(p.join(process.cwd(), 'scratch', 'screenshot_orbit_mode.png'), orbitImg.toPNG())

        const orbitState = await wc.executeJavaScript(`(() => {
          const overlay = document.getElementById('hud-seeker-cam-overlay')
          const hud = document.getElementById('hud-brand') ? document.getElementById('hud-brand').parentElement : document.querySelector('.hud')
          return {
            styleDisplay: overlay ? overlay.style.display : null,
            computedDisplay: overlay ? window.getComputedStyle(overlay).display : null,
            classes: overlay ? Array.from(overlay.classList) : [],
            hudCameraMode: hud ? hud.dataset.cameraMode : null
          }
        })()`)

        // 2. Switch to Seeker mode & capture screenshot
        await wc.executeJavaScript(`document.getElementById('btn-cam-seeker')?.click()`)
        await new Promise((r) => setTimeout(r, 300))
        const seekerImg = await wc.capturePage()
        fs.writeFileSync(p.join(process.cwd(), 'scratch', 'screenshot_seeker_mode.png'), seekerImg.toPNG())

        const seekerState = await wc.executeJavaScript(`(() => {
          const overlay = document.getElementById('hud-seeker-cam-overlay')
          const hud = document.getElementById('hud-brand') ? document.getElementById('hud-brand').parentElement : document.querySelector('.hud')
          return {
            styleDisplay: overlay ? overlay.style.display : null,
            computedDisplay: overlay ? window.getComputedStyle(overlay).display : null,
            classes: overlay ? Array.from(overlay.classList) : [],
            hudCameraMode: hud ? hud.dataset.cameraMode : null
          }
        })()`)

        // 3. Switch back to Orbit mode & capture screenshot
        await wc.executeJavaScript(`document.getElementById('btn-cam-orbit')?.click()`)
        await new Promise((r) => setTimeout(r, 300))
        const returnOrbitImg = await wc.capturePage()
        fs.writeFileSync(p.join(process.cwd(), 'scratch', 'screenshot_back_to_orbit.png'), returnOrbitImg.toPNG())

        const returnOrbitState = await wc.executeJavaScript(`(() => {
          const overlay = document.getElementById('hud-seeker-cam-overlay')
          const hud = document.getElementById('hud-brand') ? document.getElementById('hud-brand').parentElement : document.querySelector('.hud')
          return {
            styleDisplay: overlay ? overlay.style.display : null,
            computedDisplay: overlay ? window.getComputedStyle(overlay).display : null,
            classes: overlay ? Array.from(overlay.classList) : [],
            hudCameraMode: hud ? hud.dataset.cameraMode : null
          }
        })()`)

        // 4. Switch to Follow mode
        await wc.executeJavaScript(`document.getElementById('btn-cam-follow')?.click()`)
        await new Promise((r) => setTimeout(r, 100))
        const followState = await wc.executeJavaScript(`(() => {
          const overlay = document.getElementById('hud-seeker-cam-overlay')
          return {
            styleDisplay: overlay ? overlay.style.display : null,
            computedDisplay: overlay ? window.getComputedStyle(overlay).display : null
          }
        })()`)

        // 5. Switch to Chase mode
        await wc.executeJavaScript(`document.getElementById('btn-cam-chase')?.click()`)
        await new Promise((r) => setTimeout(r, 100))
        const chaseState = await wc.executeJavaScript(`(() => {
          const overlay = document.getElementById('hud-seeker-cam-overlay')
          return {
            styleDisplay: overlay ? overlay.style.display : null,
            computedDisplay: overlay ? window.getComputedStyle(overlay).display : null
          }
        })()`)

        // 6. Switch to Free mode
        await wc.executeJavaScript(`document.getElementById('btn-cam-free')?.click()`)
        await new Promise((r) => setTimeout(r, 100))
        const freeState = await wc.executeJavaScript(`(() => {
          const overlay = document.getElementById('hud-seeker-cam-overlay')
          return {
            styleDisplay: overlay ? overlay.style.display : null,
            computedDisplay: overlay ? window.getComputedStyle(overlay).display : null
          }
        })()`)

        const finalResult = {
          orbit: orbitState,
          seeker: seekerState,
          returnedOrbit: returnOrbitState,
          follow: followState,
          chase: chaseState,
          free: freeState
        }

        console.log('[VERIFY_SEEKER_VISIBILITY_RESULT]', JSON.stringify(finalResult))
        fs.writeFileSync(
          p.join(process.cwd(), 'scratch', 'electron_seeker_overlay_test.json'),
          JSON.stringify(finalResult, null, 2),
          'utf-8'
        )
      } catch (err) {
        console.error('[VERIFY_SEEKER_VISIBILITY_ERROR]', err)
      } finally {
        win.close()
        app.quit()
      }
    })
  }

  if (isDev) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'] as string)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

/** Mirror renderer lifecycle + console output to the main-process stdout (useful for headless verification). */
function attachDiagnostics(win: BrowserWindow): void {
  const wc = win.webContents
  wc.on('did-finish-load', () => console.log('[main] renderer loaded'))
  wc.on('did-fail-load', (_e, code, desc, url) =>
    console.error(`[main] renderer failed to load (${code} ${desc}) ${url}`)
  )
  wc.on('render-process-gone', (_e, details) =>
    console.error(`[main] renderer process gone: ${details.reason}`)
  )
  wc.on('console-message', (event) => {
    const { level, message } = event as unknown as { level: string; message: string }
    console.log(`[renderer:${level}] ${message}`)
  })
}

/**
 * Minimal menu: the default one binds Ctrl+W (close window), which collides with
 * Ctrl+W (slow forward) in the free-fly camera.
 */
function installMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          { role: 'forceReload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'togglefullscreen' }
        ]
      }
    ])
  )
}

app.whenReady().then(() => {
  installMenu()
  createMainWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
