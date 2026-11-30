import { expect, test } from '@playwright/test'
import { Launched, launch } from './helpers'

const PORT = '47558'
let host: Launched
let guest: Launched

test.afterEach(async () => {
  await Promise.all([host?.app.close(), guest?.app.close()])
})

test('a friend joins, the host adds a seat and fills the remaining seat with a computer, and the computer plays', async () => {
  host = await launch({ SKIPBO_QUERY: 'fast=1', SKIPBO_PORT: PORT })
  guest = await launch({ SKIPBO_QUERY: 'fast=1' })
  const a = host.page
  const b = guest.page
  await a.click('#online')
  await a.fill('#oname', 'Ann')
  await a.click('#hostlocal')
  await expect(a.locator('#seathelp')).toContainText('One seat is open')
  await expect(a.locator('#start')).toBeDisabled()
  const code = (await a.locator('#roomcode').textContent())!.trim()
  await b.click('#online')
  await b.fill('#oname', 'Bob')
  await b.fill('#oserver', `localhost:${PORT}`)
  await b.fill('#ocode', code)
  await b.click('#join')
  // two players and both seated: the host is told how to add a computer, then adds a seat for one
  await expect(a.locator('#seathelp')).toContainText('Every seat is taken')
  await a.click('#lobby [data-count="3"]')
  await expect(a.locator('#seathelp')).toContainText('One seat is open')
  await expect(a.locator('select[data-seat="2"]')).toBeVisible()
  await a.click('#fillcpu')
  await expect(a.locator('#start')).toBeEnabled()
  await expect(a.locator('#seathelp')).toContainText('Every seat is taken')
  await expect(b.locator('#lobby')).toContainText('🤖')
  await a.click('#start')
  await b.waitForSelector('#game .tray-hand', { state: 'attached' })
  await expect(b.locator('.seat[data-seat="2"] .name')).toContainText('🤖')
  // play discards until the computer has taken a turn
  const pages = [a, b]
  for (let i = 0; i < 6; i++) {
    const s = await a.evaluate(() => JSON.parse(JSON.stringify(window.__skipbo!.game()!.state)))
    if (s.turnCount >= 3) break
    if (s.current === 2) {
      await a.waitForFunction(() => window.__skipbo!.game()!.state.current !== 2, null, { timeout: 15000 })
      continue
    }
    const p = pages[s.current]!
    await p.waitForFunction(() => !window.__skipbo!.game()!.busy)
    await p.click('.tray-hand [data-hand="0"]')
    await p.click('.tray-left [data-discard="0"]')
    await p.waitForFunction((n) => window.__skipbo!.game()!.state.turnCount > n, s.turnCount)
  }
  await expect.poll(() => a.evaluate(() => window.__skipbo!.game()!.state.turnCount)).toBeGreaterThanOrEqual(3)
  expect(host.errors).toEqual([])
  expect(guest.errors).toEqual([])
})
