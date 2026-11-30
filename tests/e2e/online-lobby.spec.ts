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

test('a friend lets the computer play their seat, watches, then takes it back', async () => {
  host = await launch({ SKIPBO_QUERY: 'fast=1', SKIPBO_PORT: PORT })
  guest = await launch({ SKIPBO_QUERY: 'fast=1' })
  const a = host.page
  const b = guest.page
  await a.click('#online')
  await a.fill('#oname', 'Ann')
  await a.click('#hostlocal')
  const code = (await a.locator('#roomcode').textContent())!.trim()
  await b.click('#online')
  await b.fill('#oname', 'Bob')
  await b.fill('#oserver', `localhost:${PORT}`)
  await b.fill('#ocode', code)
  await b.click('#join')
  await b.selectOption('#autome', 'hard')
  await expect(a.locator('#lobby')).toContainText('computer plays, hard')
  await a.click('#start')
  await b.waitForSelector('#game .tray-hand', { state: 'attached' })
  await expect(b.locator('[data-act="auto"]')).toContainText('I’ll play')
  await expect(a.locator('.seat[data-seat="1"] .name')).toContainText('computer playing')
  // Ann plays by discarding; Bob's turns are played by the computer, and Bob's clicks do nothing
  for (let i = 0; i < 8; i++) {
    const s = await a.evaluate(() => JSON.parse(JSON.stringify(window.__skipbo!.game()!.state)))
    if (s.turnCount >= 4 || s.winner !== null) break
    if (s.current === 1) {
      await expect(b.locator('#banner')).toContainText('computer is playing for you')
      await b.click('.tray-hand [data-hand="0"]')
      await expect(b.locator('.tray-hand .sel')).toHaveCount(0)
      await a.waitForFunction((n) => window.__skipbo!.game()!.state.turnCount > n, s.turnCount, { timeout: 15000 })
      continue
    }
    await a.waitForFunction(() => !window.__skipbo!.game()!.busy)
    await a.click('.tray-hand [data-hand="0"]')
    await a.click('.tray-left [data-discard="0"]')
    await a.waitForFunction((n) => window.__skipbo!.game()!.state.turnCount > n, s.turnCount)
  }
  expect(await a.evaluate(() => window.__skipbo!.game()!.state.turnCount)).toBeGreaterThanOrEqual(4)
  // Bob takes his seat back
  await b.click('[data-act="auto"]')
  await expect(b.locator('[data-act="auto"]')).toContainText('Computer plays for me')
  await expect(a.locator('.seat[data-seat="1"] .name')).not.toContainText('computer playing')
  expect(host.errors).toEqual([])
  expect(guest.errors).toEqual([])
})

test('after a game the host takes everyone back to the lobby, changes the table, and starts again', async () => {
  host = await launch({ SKIPBO_QUERY: 'fast=1', SKIPBO_PORT: PORT, SKIPBO_CPU_MS: '5' })
  guest = await launch({ SKIPBO_QUERY: 'fast=1' })
  const a = host.page
  const b = guest.page
  await a.click('#online')
  await a.fill('#oname', 'Ann')
  await a.click('#hostlocal')
  const code = (await a.locator('#roomcode').textContent())!.trim()
  await b.click('#online')
  await b.fill('#oname', 'Bob')
  await b.fill('#oserver', `localhost:${PORT}`)
  await b.fill('#ocode', code)
  await b.click('#join')
  await expect(a.locator('#lobby')).toContainText('Bob')
  // a short game the computers play for both people
  await a.selectOption('#lstock', '5')
  await a.selectOption('#autome', 'hard')
  await b.selectOption('#autome', 'hard')
  await a.click('#start')
  await a.waitForSelector('#winner', { timeout: 60000 })
  await b.waitForSelector('#winner', { timeout: 60000 })
  await expect(b.locator('#tolobby')).toHaveCount(0)
  await expect(b.locator('#winner #again')).toBeDisabled()

  await a.click('#tolobby')
  for (const p of [a, b]) {
    await expect(p.locator('#lobby')).toBeVisible()
    await expect(p.locator('#roomcode')).toHaveText(code)
    await expect(p.locator('#game')).toHaveCount(0)
    await expect(p.locator('#winner')).toHaveCount(0)
  }
  await expect(b.locator('#lobby')).toContainText('Ann')
  await expect(a.locator('#lobby')).toContainText('Bob')

  // new table: three players with a computer, then play again with the same people
  await a.click('#lobby [data-count="3"]')
  await a.click('#fillcpu')
  await a.selectOption('#autome', 'me')
  await b.selectOption('#autome', 'me')
  await a.click('#start')
  await b.waitForSelector('#game .tray-hand', { state: 'attached' })
  await expect(b.locator('.tray-name')).toContainText('Bob (you)')
  await expect(b.locator('.seat[data-seat="2"] .name')).toContainText('🤖')
  expect(await b.evaluate(() => window.__skipbo!.game()!.state.players.length)).toBe(3)
  expect(host.errors).toEqual([])
  expect(guest.errors).toEqual([])
})
