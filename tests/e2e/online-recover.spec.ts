import { expect, test } from '@playwright/test'
import { Launched, launch } from './helpers'

// If a guest's page crashes mid-game, the app reloads it and takes the same seat back.
const PORT = '47557'
let host: Launched
let guest: Launched

test.afterEach(async () => {
  await Promise.all([host?.app.close(), guest?.app.close()])
})

test('a guest whose page crashes reloads and rejoins its seat', async () => {
  host = await launch({ SKIPBO_QUERY: 'fast=1', SKIPBO_PORT: PORT })
  guest = await launch({ SKIPBO_QUERY: 'fast=1' })
  const a = host.page
  await a.click('#online')
  await a.fill('#oname', 'Ann')
  await a.click('#hostlocal')
  const code = (await a.locator('#roomcode').textContent())!.trim()
  const b = guest.page
  await b.click('#online')
  await b.fill('#oname', 'Bob')
  await b.fill('#oserver', `localhost:${PORT}`)
  await b.fill('#ocode', code)
  await b.click('#join')
  await expect(a.locator('#lobby')).toContainText('Bob')
  await a.click('#start')
  await b.waitForSelector('#game .tray-hand', { state: 'attached' })
  const before = await b.evaluate(() => window.__skipbo!.game()!.state.players[1]!.stock.slice(-1)[0])

  await guest.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer())
  // the window reloads on its own; wait for the fresh page to be back in the game
  // (Playwright's page object does not survive a renderer crash, so read the page through the main process)
  const run = (js: string) =>
    guest.app.evaluate(({ BrowserWindow }, js) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(js), js).catch(() => null)
  await expect
    .poll(() => run(`document.querySelector('#game .tray-hand') ? document.querySelector('.tray-name').textContent : ''`), { timeout: 20000 })
    .toContain('Bob (you)')
  const after = await run('window.__skipbo.game().state.players[1].stock.slice(-1)[0]')
  expect(after).toBe(before)
  // the host sees Bob as a person again, not away
  await expect(a.locator('.seat[data-seat="1"] .name')).not.toContainText('away')
  await expect(a.locator('.seat[data-seat="1"] .name')).not.toContainText('🤖')
})
