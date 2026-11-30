import { expect, Page, test } from '@playwright/test'
import { planTurn } from '../../src/shared/ai'
import type { Action } from '../../src/shared/engine'
import { Launched, getState, launch } from './helpers'

// Long online soak: two app copies (plus a computer seat) play several rounds over localhost.
// Both humans are driven by real clicks using the AI planner on each player's own view.
// Opt-in, it takes minutes: SOAK_ROUNDS=3 npx playwright test soak (add SOAK_QUERY=x=1 for full-speed animations).
const PORT = '47556'
const ROUNDS = Number(process.env.SOAK_ROUNDS ?? 3)
const QUERY = process.env.SOAK_QUERY ?? 'fast=1'

test.setTimeout(30 * 60_000)
test.skip(!process.env.SOAK_ROUNDS, 'set SOAK_ROUNDS to run the online soak test')

async function metrics(p: Page) {
  return p.evaluate(() => {
    const g = window.__skipbo!.game()
    const tl = (window as unknown as { gsap?: { globalTimeline: { getChildren(): unknown[] } } }).gsap
    return {
      nodes: document.getElementsByTagName('*').length,
      cards: document.querySelectorAll('#game svg.card').length,
      fly: document.querySelectorAll('.fly').length,
      confetti: document.querySelectorAll('.confetti').length,
      heap: Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6),
      busy: g?.busy,
      tweens: tl ? tl.globalTimeline.getChildren().length : -1,
    }
  })
}

async function waitIdle(p: Page, sig: string): Promise<void> {
  await p.waitForFunction(
    (sig) => {
      const g = window.__skipbo!.game()!
      const s = g.state
      return JSON.stringify([s.turnCount, s.build, s.players.map((x) => [x.hand.length, x.stock.length, x.discards])]) !== sig && !document.querySelector('.fly')
    },
    sig,
    { timeout: 20000 },
  )
}

const sigOf = (s: any) => JSON.stringify([s.turnCount, s.build, s.players.map((x: any) => [x.hand.length, x.stock.length, x.discards])])

async function click(p: Page, sel: string): Promise<void> {
  await p.locator(sel).first().click({ timeout: 10000 })
}

async function doAction(p: Page, a: Action): Promise<void> {
  if (a.type === 'endTurn') return click(p, '[data-act="end"]')
  if (a.type === 'discard') {
    await click(p, `.tray-hand [data-hand="${a.index}"]`)
    return click(p, `.tray-left [data-discard="${a.pile}"]`)
  }
  const src = a.src === 'hand' ? `.tray-hand [data-hand="${a.index}"]` : a.src === 'stock' ? '.tray-left [data-stock]' : `.tray-left [data-discard="${a.pile}"]`
  await click(p, src)
  await click(p, `[data-build="${a.to}"]`)
}

test('soak: long online match between two copies', async () => {
  const host: Launched = await launch({ SKIPBO_QUERY: QUERY, SKIPBO_PORT: PORT })
  const guest: Launched = await launch({ SKIPBO_QUERY: QUERY })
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
  await a.click(`#lobby [data-count="3"]`)
  await a.selectOption('select[data-seat="2"]', 'cpu:medium')
  await a.click('#start')
  await a.waitForSelector('#game .tray-hand', { state: 'attached' })
  await b.waitForSelector('#game .tray-hand', { state: 'attached' })
  const pages = [a, b]
  const t0 = Date.now()
  for (let round = 0; round < ROUNDS; round++) {
    let moves = 0
    for (;;) {
      const s = await getState(a)
      if (s.winner !== null) break
      if (s.current === 2) {
        await a.waitForFunction(() => window.__skipbo!.game()!.state.current !== 2 || window.__skipbo!.game()!.state.winner !== null, 0, { timeout: 30000 })
        continue
      }
      const mover = pages[s.current]!
      const ms = await getState(mover)
      expect(ms.current).toBe(s.current)
      await mover.waitForFunction(() => !window.__skipbo!.game()!.busy, null, { timeout: 20000 })
      const plan = planTurn(ms, 'medium')
      const act = plan[0]!
      const sig = sigOf(ms)
      await doAction(mover, act)
      await waitIdle(mover, sig)
      moves++
      if (moves % 40 === 0) {
        const [ma, mb] = [await metrics(a), await metrics(b)]
        const [sa, sb] = [await getState(a), await getState(b)]
        console.log(`round ${round} move ${moves} t=${Math.round((Date.now() - t0) / 1000)}s host=${JSON.stringify(ma)} guest=${JSON.stringify(mb)}`)
        expect(mb.cards, 'guest shows cards').toBeGreaterThan(10)
        expect(sigOf(sb), 'guest matches host').toBe(sigOf(sa))
      }
    }
    const [ma, mb] = [await metrics(a), await metrics(b)]
    console.log(`round ${round} over after ${moves} moves host=${JSON.stringify(ma)} guest=${JSON.stringify(mb)}`)
    if (round + 1 < ROUNDS) {
      await a.waitForSelector('#winner #again:not([disabled])')
      await a.click('#winner #again')
      await a.waitForFunction(() => window.__skipbo!.game()!.state.turnCount === 0 && !document.querySelector('#winner'))
      await b.waitForFunction(() => window.__skipbo!.game()!.state.turnCount === 0 && !document.querySelector('#winner'))
    }
  }
  console.log('host errors', host.errors)
  console.log('guest errors', guest.errors)
  expect(host.errors).toEqual([])
  expect(guest.errors).toEqual([])
  await Promise.all([host.app.close(), guest.app.close()])
})
