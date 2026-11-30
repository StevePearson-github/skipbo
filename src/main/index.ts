import { app, BrowserWindow, ipcMain, Menu, session, shell } from 'electron'
import { join } from 'path'
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { GameServer, lanAddresses, startServer } from '../server/server'
import { DEFAULT_PORT } from '../shared/net/protocol'

const isTest = process.env.SKIPBO_TEST === '1'
if (process.env.SKIPBO_USER_DATA) app.setPath('userData', process.env.SKIPBO_USER_DATA)

// Audio must be allowed to start without a user gesture inside the window.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

/** Linux running under Windows (WSL/WSLg). */
function isWsl(): boolean {
  if (process.platform !== 'linux') return false
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true
  try {
    return /microsoft/i.test(readFileSync('/proc/version', 'utf8'))
  } catch {
    return false
  }
}

// WSLg's GPU path crashes Chromium's GPU process after a while: the cards go blank until the next
// redraw, then the whole window turns black. Draw in software there. SKIPBO_GPU=0/1 overrides.
const gpuEnv = process.env.SKIPBO_GPU
const noGpu = gpuEnv === '0' || (gpuEnv !== '1' && isWsl())
if (noGpu) app.disableHardwareAcceleration()

const settingsFile = () => join(app.getPath('userData'), 'settings.json')

/** Append a line to crash.log in the settings folder, so problems on a friend's machine can be diagnosed. */
function logCrash(msg: string): void {
  const line = `${new Date().toISOString()} ${msg}`
  console.error(line)
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    appendFileSync(join(app.getPath('userData'), 'crash.log'), line + '\n')
  } catch {
    // nothing more we can do
  }
}

function readSettings(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(settingsFile(), 'utf8'))
  } catch {
    return {}
  }
}

function writeSettings(data: Record<string, unknown>): void {
  mkdirSync(app.getPath('userData'), { recursive: true })
  const tmp = settingsFile() + '.tmp'
  writeFileSync(tmp, JSON.stringify(data, null, 2))
  renameSync(tmp, settingsFile())
}

function createWindow(): void {
  const saved = readSettings() as { bounds?: { width: number; height: number } }
  const win = new BrowserWindow({
    width: Math.max(960, saved.bounds?.width ?? 1280),
    height: Math.max(600, saved.bounds?.height ?? 800),
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#0e3b3a',
    title: 'Skip-Bo',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      autoplayPolicy: 'no-user-gesture-required',
      // keep animations and computer turns running even when the window is hidden or occluded
      backgroundThrottling: false,
    },
  })
  win.once('ready-to-show', () => {
    if (!isTest) win.show()
    else win.showInactive()
  })
  win.on('close', () => {
    const [width, height] = win.getSize()
    writeSettings({ ...readSettings(), bounds: { width, height } })
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // if the page itself dies, bring it back rather than leaving a black window
  win.webContents.on('render-process-gone', (_e, d) => {
    logCrash(`renderer gone: ${d.reason} (exit ${d.exitCode})`)
    if (d.reason !== 'clean-exit' && !win.isDestroyed()) win.webContents.reload()
  })
  win.webContents.on('unresponsive', () => logCrash('renderer unresponsive'))
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const extra = Object.fromEntries(new URLSearchParams(process.env.SKIPBO_QUERY ?? ''))
  const query = isTest ? { query: { test: '1', ...extra } } : {}
  if (devUrl && !app.isPackaged) void win.loadURL(devUrl + (isTest ? '?test=1&' + (process.env.SKIPBO_QUERY ?? '') : ''))
  else void win.loadFile(join(__dirname, '../renderer/index.html'), query)
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  if (noGpu) console.info(`hardware acceleration off (${gpuEnv === '0' ? 'SKIPBO_GPU=0' : 'WSL'})`)
  // Chromium restarts a crashed GPU process, but what was on screen is lost until the next redraw:
  // force one so the table comes back straight away
  app.on('child-process-gone', (_e, d) => {
    if (d.type !== 'GPU') return
    logCrash(`GPU process gone: ${d.reason} (exit ${d.exitCode})`)
    setTimeout(() => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.invalidate()
    }, 500)
  })
  Menu.setApplicationMenu(
    process.platform === 'darwin'
      ? Menu.buildFromTemplate([
          { role: 'appMenu' },
          { role: 'editMenu' },
          { label: 'View', submenu: [{ role: 'togglefullscreen' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
          { role: 'windowMenu' },
        ])
      : null,
  )
  ipcMain.handle('settings:get', () => {
    const { bounds: _b, ...rest } = readSettings()
    return rest
  })
  ipcMain.handle('settings:set', (_e, patch: Record<string, unknown>) => {
    writeSettings({ ...readSettings(), ...patch })
  })
  // "Host on this computer": run the multiplayer server inside the app for friends on the same network
  let server: Promise<GameServer> | null = null
  ipcMain.handle('mp:host', async () => {
    if (!server) {
      const port = Number(process.env.SKIPBO_PORT) || DEFAULT_PORT
      // fall back to any free port if the usual one is taken (e.g. a second copy of the app)
      // tests can speed up the computer players
      const cpuMs = isTest ? Number(process.env.SKIPBO_CPU_MS) : NaN
      const timing = cpuMs >= 0 ? { cpuFirst: cpuMs, cpuStep: cpuMs, awayMs: 60_000 } : undefined
      server = startServer({ port, timing }).catch(() => startServer({ port: 0, timing }))
      server.catch(() => (server = null))
    }
    const s = await server
    return { port: s.port, addresses: lanAddresses() }
  })
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
