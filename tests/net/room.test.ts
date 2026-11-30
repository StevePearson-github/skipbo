import { describe, expect, it } from 'vitest'
import { planTurn } from '../../src/shared/ai'
import { GameState, newGame, totalCards } from '../../src/shared/engine'
import { HIDDEN, ServerMsg, serverUrl, viewFor } from '../../src/shared/net/protocol'
import { Clock, Conn, Lobby, RoomTiming, isAction } from '../../src/shared/net/room'

/** A manual clock: timers run only when the test advances time. */
class FakeClock implements Clock {
  t = 0
  private timers: { at: number; fn: () => void; id: number }[] = []
  private id = 0
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.id
    this.timers.push({ at: this.t + ms, fn, id })
    return id
  }
  clearTimeout(h: unknown): void {
    this.timers = this.timers.filter((x) => x.id !== h)
  }
  now(): number {
    return this.t
  }
  /** Run timers due within `ms`, including ones they schedule. */
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at)
      const next = this.timers[0]
      if (!next || next.at > end) break
      this.timers.shift()
      this.t = next.at
      next.fn()
    }
    this.t = end
  }
  get pending(): number {
    return this.timers.length
  }
}

class Client implements Conn {
  msgs: ServerMsg[] = []
  send(m: ServerMsg): void {
    // round-trip through JSON like the real transport
    this.msgs.push(JSON.parse(JSON.stringify(m)) as ServerMsg)
  }
  last<T extends ServerMsg['t']>(t: T): Extract<ServerMsg, { t: T }> | undefined {
    for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i]!.t === t) return this.msgs[i] as Extract<ServerMsg, { t: T }>
    return undefined
  }
  get view(): GameState | undefined {
    for (let i = this.msgs.length - 1; i >= 0; i--) {
      const m = this.msgs[i]!
      if (m.t === 'state' || m.t === 'move') return m.view
    }
    return undefined
  }
}

const FAST: RoomTiming = { cpuFirst: 10, cpuStep: 10, awayMs: 1000 }

function setup(): { lobby: Lobby; clock: FakeClock; a: Client; b: Client; code: string } {
  const clock = new FakeClock()
  const lobby = new Lobby(FAST, clock)
  const a = new Client()
  const b = new Client()
  lobby.handle(a, { t: 'create', name: 'Ann' })
  const code = a.last('room')!.room.code
  lobby.handle(b, { t: 'join', code, name: 'Bob' })
  return { lobby, clock, a, b, code }
}

/** Play whoever's turn it is (from their own view) until the round ends. */
function playOut(lobby: Lobby, clock: FakeClock, clients: Client[]): void {
  for (let guard = 0; guard < 20000; guard++) {
    const v = clients[0]!.view!
    if (v.winner !== null) return
    const who = clients.findIndex((c) => c.last('room')!.you === v.current)
    if (who < 0) {
      clock.advance(50)
      continue
    }
    const c = clients[who]!
    const mine = c.view!
    const [a] = planTurn(mine, 'medium')
    lobby.handle(c, { t: 'act', action: a! })
  }
  throw new Error('round did not finish')
}

describe('viewFor', () => {
  it('hides other hands, buried stock cards, the draw pile and the seed', () => {
    const s = newGame(3, undefined, 7, 0)
    const v = viewFor(s, 0)
    expect(v.players[0]!.hand).toEqual(s.players[0]!.hand)
    expect(v.rng).toBe(0)
    for (const [i, p] of v.players.entries()) {
      const real = s.players[i]!
      expect(p.stock).toHaveLength(real.stock.length)
      expect(p.stock.at(-1)).toBe(real.stock.at(-1))
      expect(p.stock.slice(0, -1).every((c) => c === HIDDEN)).toBe(true)
    }
    expect(v.draw.every((c) => c === HIDDEN)).toBe(true)
    expect(v.draw).toHaveLength(s.draw.length)
    const v1 = viewFor(s, 1)
    expect(v1.players[0]!.hand.every((c) => c === HIDDEN)).toBe(true)
    expect(totalCards(v)).toBe(totalCards(s))
  })
})

describe('isAction', () => {
  it('accepts real actions and rejects junk', () => {
    expect(isAction({ type: 'endTurn' })).toBe(true)
    expect(isAction({ type: 'play', src: 'stock', to: 2 })).toBe(true)
    expect(isAction({ type: 'play', src: 'hand', index: 1, to: 0 })).toBe(true)
    expect(isAction({ type: 'discard', index: 0, pile: 3 })).toBe(true)
    expect(isAction({ type: 'play', src: 'hand', to: 0 })).toBe(false)
    expect(isAction({ type: 'play', src: 'hand', index: 1.5, to: 0 })).toBe(false)
    expect(isAction({ type: 'discard', index: '0', pile: 0 })).toBe(false)
    expect(isAction({ type: 'win' })).toBe(false)
    expect(isAction(null)).toBe(false)
  })
})

describe('serverUrl', () => {
  it('turns typed addresses into WebSocket URLs', () => {
    expect(serverUrl('192.168.1.20')).toBe('ws://192.168.1.20:47123')
    expect(serverUrl('192.168.1.20:9000')).toBe('ws://192.168.1.20:9000')
    expect(serverUrl('localhost')).toBe('ws://localhost:47123')
    expect(serverUrl('skipbo.fly.dev')).toBe('wss://skipbo.fly.dev')
    expect(serverUrl('https://skipbo.fly.dev/')).toBe('wss://skipbo.fly.dev')
    expect(serverUrl('ws://x:1')).toBe('ws://x:1')
  })
})

describe('lobby', () => {
  it('creates a room and seats a friend by code', () => {
    const { a, b, code } = setup()
    expect(code).toMatch(/^[A-Z]{4}$/)
    const r = b.last('room')!
    expect(r.you).toBe(1)
    expect(r.room.seats.map((s) => [s.kind, s.name])).toEqual([
      ['human', 'Ann'],
      ['human', 'Bob'],
    ])
    expect(a.last('room')!.room.host).toBe(0)
  })

  it('rejects an unknown code and a full room', () => {
    const { lobby, code } = setup()
    const c = new Client()
    lobby.handle(c, { t: 'join', code: 'ZZZZ', name: 'Cy' })
    expect(c.last('error')!.msg).toMatch(/No game/)
    lobby.handle(c, { t: 'join', code, name: 'Cy' })
    expect(c.last('error')!.msg).toMatch(/full/)
  })

  it('only lets the host change seats and start', () => {
    const { lobby, a, b } = setup()
    lobby.handle(b, { t: 'options', count: 3 })
    expect(b.last('error')!.msg).toMatch(/host/)
    lobby.handle(a, { t: 'options', count: 3 })
    lobby.handle(a, { t: 'start' })
    expect(a.last('error')!.msg).toMatch(/open seats/)
    lobby.handle(a, { t: 'seat', index: 2, kind: 'cpu', level: 'hard' })
    expect(a.last('room')!.room.seats[2]).toMatchObject({ kind: 'cpu', level: 'hard' })
    lobby.handle(a, { t: 'options', count: 1 })
    expect(a.last('error')!.msg).toMatch(/2 to 6/)
    lobby.handle(a, { t: 'start' })
    expect(a.last('state')).toBeDefined()
    expect(b.last('state')).toBeDefined()
  })
})

describe('online game', () => {
  it('sends each player only their own hand', () => {
    const { lobby, a, b } = setup()
    lobby.handle(a, { t: 'start' })
    const va = a.last('state')!.view
    const vb = b.last('state')!.view
    const cur = va.current
    const viewer = cur === 0 ? va : vb
    const other = cur === 0 ? vb : va
    expect(viewer.players[cur]!.hand.every((c) => c !== HIDDEN)).toBe(true)
    expect(other.players[cur]!.hand.every((c) => c === HIDDEN)).toBe(true)
    expect(va.rng).toBe(0)
  })

  it('refuses moves out of turn and illegal moves', () => {
    const { lobby, a, b } = setup()
    lobby.handle(a, { t: 'start' })
    const cur = a.last('state')!.view.current
    const [mover, waiter] = cur === 0 ? [a, b] : [b, a]
    lobby.handle(waiter, { t: 'act', action: { type: 'endTurn' } })
    expect(waiter.last('error')!.msg).toMatch(/your turn/)
    lobby.handle(mover, { t: 'act', action: { type: 'endTurn' } })
    expect(mover.last('error')!.msg).toMatch(/discard/)
    lobby.handle(mover, { t: 'act', action: { type: 'discard', index: 0, pile: 9 } })
    expect(mover.last('error')!.msg).toMatch(/discard pile/)
  })

  it('plays a full round between two people and a computer, keeping every view consistent', () => {
    const { lobby, clock, a, b } = setup()
    lobby.handle(a, { t: 'options', count: 3, stockSize: 5 })
    lobby.handle(a, { t: 'seat', index: 2, kind: 'cpu', level: 'hard' })
    lobby.handle(a, { t: 'start' })
    playOut(lobby, clock, [a, b])
    const va = a.view!
    const vb = b.view!
    expect(va.winner).not.toBeNull()
    expect(vb.winner).toBe(va.winner)
    expect(va.build).toEqual(vb.build)
    expect(a.last('room')!.room.phase).toBe('roundOver')
    const m = a.last('move')!.match
    expect(m.wins.reduce((x, y) => x + y, 0)).toBe(1)
    // a computer move reaches both players with the card that moved
    expect(a.msgs.some((x) => x.t === 'move' && x.by === 2 && x.action.type !== 'endTurn' && x.card !== undefined)).toBe(true)
    // the host starts the next game (single game: scores reset)
    lobby.handle(b, { t: 'next' })
    expect(b.last('error')!.msg).toMatch(/host/)
    lobby.handle(a, { t: 'next' })
    expect(a.last('room')!.room.phase).toBe('playing')
  })

  it('holds a dropped seat, plays it for them after a while, and lets them rejoin', () => {
    const { lobby, clock, a, b, code } = setup()
    lobby.handle(a, { t: 'start' })
    const tokB = b.last('room')!.token
    lobby.drop(b)
    expect(a.last('room')!.room.seats[1]!.connected).toBe(false)
    // make it Bob's turn by playing Ann's turns
    for (let i = 0; i < 50 && a.view!.current === 0; i++) lobby.handle(a, { t: 'act', action: planTurn(a.view!, 'medium')[0]! })
    expect(a.view!.current).toBe(1)
    const before = a.msgs.length
    clock.advance(500)
    expect(a.msgs.length).toBe(before) // still waiting for Bob
    clock.advance(1000)
    expect(a.view!.current).toBe(0) // computer played Bob's turn
    const b2 = new Client()
    lobby.handle(b2, { t: 'join', code, name: 'whatever', token: tokB })
    expect(b2.last('room')!.you).toBe(1)
    expect(b2.last('state')!.view.players[1]!.hand.every((c) => c !== HIDDEN)).toBe(true)
    expect(a.last('room')!.room.seats[1]).toMatchObject({ connected: true, name: 'Bob' })
  })

  it('passes host to another player when the host leaves, and removes empty rooms', () => {
    const { lobby, a, b, code } = setup()
    lobby.handle(a, { t: 'leave' })
    expect(b.last('room')!.room.host).toBe(1)
    expect(b.last('room')!.room.seats[0]!.kind).toBe('open')
    lobby.drop(b)
    expect(lobby.rooms.has(code)).toBe(false)
  })

  it('a player who leaves mid-game is replaced by a computer', () => {
    const { lobby, clock, a, b } = setup()
    lobby.handle(a, { t: 'options', stockSize: 3 })
    lobby.handle(a, { t: 'start' })
    lobby.handle(b, { t: 'leave' })
    expect(a.last('room')!.room.seats[1]!.kind).toBe('cpu')
    playOut(lobby, clock, [a])
    expect(a.view!.winner).not.toBeNull()
    expect(clock.pending).toBe(0)
  })

  it('stops the computers when nobody is connected', () => {
    const { lobby, clock, a, b } = setup()
    lobby.handle(a, { t: 'options', count: 3 })
    lobby.handle(a, { t: 'seat', index: 2, kind: 'cpu' })
    lobby.handle(a, { t: 'start' })
    lobby.drop(a)
    lobby.drop(b)
    clock.advance(10_000)
    expect(clock.pending).toBe(0)
    lobby.sweep(60_000)
    expect(lobby.rooms.size).toBe(1)
    clock.advance(60_000)
    lobby.sweep(60_000)
    expect(lobby.rooms.size).toBe(0)
  })
  it('plays a connected player\'s seat for them when they ask, and gives it back', () => {
    const { lobby, clock, a, b } = setup()
    lobby.handle(a, { t: 'options', stockSize: 3 })
    lobby.handle(b, { t: 'auto', on: true, level: 'hard' })
    const seat = a.last('room')!.room.seats[1]!
    expect(seat).toMatchObject({ kind: 'human', auto: true, level: 'hard', connected: true })
    lobby.handle(a, { t: 'start' })
    // Bob still sees his own hand while the computer plays it
    expect(b.view!.players[1]!.hand.every((c) => c !== HIDDEN)).toBe(true)
    // Bob can't move while the computer has his seat
    if (b.view!.current === 1) {
      lobby.handle(b, { t: 'act', action: { type: 'endTurn' } })
      expect(b.last('error')!.msg).toMatch(/computer is playing/)
    }
    // the computer plays every one of Bob's turns; Ann plays hers
    playOut(lobby, clock, [a])
    expect(a.view!.winner).not.toBeNull()
    expect(b.view!.winner).toBe(a.view!.winner)
    lobby.handle(b, { t: 'auto', on: false })
    expect(a.last('room')!.room.seats[1]!.auto).toBeUndefined()
  })

  it('runs a game where every seat is played by the computer while the people watch', () => {
    const { lobby, clock, a, b } = setup()
    lobby.handle(a, { t: 'options', stockSize: 3 })
    lobby.handle(a, { t: 'auto', on: true })
    lobby.handle(b, { t: 'auto', on: true })
    lobby.handle(a, { t: 'start' })
    clock.advance(10 * 60_000)
    expect(a.view!.winner).not.toBeNull()
    expect(clock.pending).toBe(0)
  })
  it('lets the host take everyone back to the lobby after a game, keeping the code and the people', () => {
    const { lobby, clock, a, b, code } = setup()
    lobby.handle(a, { t: 'options', count: 3, stockSize: 3 })
    lobby.handle(a, { t: 'seat', index: 2, kind: 'cpu', level: 'hard' })
    lobby.handle(a, { t: 'start' })
    lobby.handle(a, { t: 'lobby' })
    expect(a.last('error')!.msg).toMatch(/Finish the game/)
    playOut(lobby, clock, [a, b])
    lobby.handle(b, { t: 'lobby' })
    expect(b.last('error')!.msg).toMatch(/Only the host/)
    lobby.handle(a, { t: 'lobby' })
    for (const c of [a, b]) {
      const r = c.last('room')!.room
      expect(r.phase).toBe('lobby')
      expect(r.code).toBe(code)
      expect(r.seats.map((s) => [s.kind, s.name])).toEqual([['human', 'Ann'], ['human', 'Bob'], ['cpu', 'Nova']])
    }
    expect(clock.pending).toBe(0)
    // change the table and play again; a new friend can join the same code too
    lobby.handle(a, { t: 'options', count: 4 })
    const c = new Client()
    lobby.handle(c, { t: 'join', code, name: 'Cy' })
    expect(c.last('room')!.you).toBe(3)
    lobby.handle(a, { t: 'start' })
    expect(a.last('room')!.room.phase).toBe('playing')
    expect(c.view!.players).toHaveLength(4)
    expect(c.view!.turnCount).toBe(0)
  })

  it('opens the seats of players who dropped out when going back to the lobby', () => {
    const { lobby, clock, a, b } = setup()
    lobby.handle(a, { t: 'options', stockSize: 3 })
    lobby.handle(a, { t: 'start' })
    lobby.drop(b)
    playOut(lobby, clock, [a])
    lobby.handle(a, { t: 'lobby' })
    expect(a.last('room')!.room.seats[1]!.kind).toBe('open')
  })
})
