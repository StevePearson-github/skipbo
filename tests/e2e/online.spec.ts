import { expect, Page, test } from '@playwright/test'
import { Launched, getState, launch } from './helpers'

// Two copies of the desktop app: one hosts on this computer, the other joins it over the network.
let host: Launched
let guest: Launched
const PORT = '47555'

test.afterEach(async () => {
  expect(host.errors, 'no console or page errors (host)').toEqual([])
  expect(guest.errors, 'no console or page errors (guest)').toEqual([])
  await Promise.all([host.app.close(), guest.app.close()])
})

async function openOnline(page: Page, name: string): Promise<void> {
  await page.click('#online')
  await page.fill('#oname', name)
}

test('host on this computer, a friend joins by code, and both see the same table with hidden hands', async () => {
  host = await launch({ SKIPBO_QUERY: 'fast=1', SKIPBO_PORT: PORT })
  guest = await launch({ SKIPBO_QUERY: 'fast=1' })
  const a = host.page
  const b = guest.page

  await openOnline(a, 'Ann')
  await a.click('#hostlocal')
  const code = (await a.locator('#roomcode').textContent())!.trim()
  expect(code).toMatch(/^[A-Z]{4}$/)
  await expect(a.locator('#online .tagline')).toContainText('same Wi-Fi')

  await openOnline(b, 'Bob')
  await b.fill('#oserver', `localhost:${PORT}`)
  await b.fill('#ocode', code.toLowerCase())
  await b.click('#join')
  await expect(b.locator('#lobby')).toContainText('Bob')
  await expect(b.locator('#online .menu-buttons')).toContainText('Waiting for the host')
  await expect(a.locator('#lobby')).toContainText('Bob')

  await a.click('#start')
  await a.waitForSelector('#game .tray-hand', { state: 'attached' })
  await b.waitForSelector('#game .tray-hand', { state: 'attached' })
  await expect(a.locator('.tray-name')).toContainText('Ann (you)')
  await expect(b.locator('.tray-name')).toContainText('Bob (you)')
  await expect(a.locator('[data-act="undo"]')).toHaveCount(0)

  const sa = await getState(a)
  expect(sa.rng).toBe(0)
  expect(sa.draw.every((c: number) => c === -1)).toBe(true)
  const current = sa.current as number
  const sb = await getState(b)
  // whoever moves first holds a hand; only they can see it
  const [mine, theirs] = current === 0 ? [sa, sb] : [sb, sa]
  expect(mine.players[current].hand.every((c: number) => c >= 0)).toBe(true)
  expect(theirs.players[current].hand.every((c: number) => c === -1)).toBe(true)

  // take turns discarding; each move shows up on the other screen
  const pages = [a, b]
  for (let i = 0; i < 6; i++) {
    const s = await getState(a)
    if (s.winner !== null) break
    const mover = pages[s.current as number]!
    const other = pages[1 - (s.current as number)]!
    // the player who is waiting cannot move
    if (await other.locator('.tray-hand [data-hand="0"]').count()) {
      await other.click('.tray-hand [data-hand="0"]')
      await expect(other.locator('.tray-hand .sel')).toHaveCount(0)
    }
    await mover.click('.tray-hand [data-hand="0"]')
    await mover.click('.tray-left [data-discard="0"]')
    const want = (s.turnCount as number) + 1
    for (const p of pages)
      await p.waitForFunction((n) => window.__skipbo!.game()!.state.turnCount === n, want, { timeout: 10000 })
  }
  const fa = await getState(a)
  const fb = await getState(b)
  expect(fa.turnCount).toBe(6)
  expect(fa.players.map((p: { discards: number[][] }) => p.discards)).toEqual(fb.players.map((p: { discards: number[][] }) => p.discards))
  await expect(a.locator('.seat[data-seat="1"] .name')).toContainText('Bob')

  // the guest leaves; the computer takes over their seat on the host's screen
  await b.click('[data-act="menu"]')
  await b.click('#yes')
  await expect(b.locator('#connect')).toBeVisible()
  await expect(a.locator('.seat[data-seat="1"] .name')).toContainText('🤖')
})
