import { Difficulty, planTurn } from '../ai'
import {
  Action,
  Card,
  GameState,
  applyAction,
  cardAt,
  configFor,
  maxStockSize,
  mustEndTurn,
  newGame,
  roundPoints,
  validateConfig,
} from '../engine'
import { ClientMsg, MatchInfo, RoomInfo, SeatInfo, ServerMsg, cleanName, viewFor } from './protocol'

/** One connected client. The transport (WebSocket, test harness) supplies `send`. */
export interface Conn {
  send(m: ServerMsg): void
}

export interface Clock {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(h: unknown): void
  now(): number
}

export const realClock: Clock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
}

export interface RoomTiming {
  /** Pause before a computer's first move of a turn, and between its moves. */
  cpuFirst: number
  cpuStep: number
  /** A disconnected player's turns are played by the computer after this long. */
  awayMs: number
}

export const DEFAULT_TIMING: RoomTiming = { cpuFirst: 700, cpuStep: 450, awayMs: 60_000 }

const CPU_NAMES = ['Pixel', 'Bolt', 'Nova', 'Pogo', 'Zig', 'Echo']
const LEVELS: Difficulty[] = ['easy', 'medium', 'hard']

interface Seat extends SeatInfo {
  conn?: Conn
  token?: string
  goneSince?: number
}

function token(): string {
  let s = ''
  for (let i = 0; i < 4; i++) s += Math.floor(Math.random() * 2 ** 32).toString(36)
  return s
}

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
}

/** Shape check for an action from the network. Legality is checked by the engine. */
export function isAction(a: unknown): a is Action {
  if (!a || typeof a !== 'object') return false
  const x = a as Record<string, unknown>
  if (x.type === 'endTurn') return true
  if (x.type === 'discard') return isInt(x.index, 0, 99) && isInt(x.pile, 0, 99)
  if (x.type !== 'play' || !isInt(x.to, 0, 99)) return false
  if (x.src === 'stock') return true
  if (x.src === 'hand') return isInt(x.index, 0, 99)
  if (x.src === 'discard') return isInt(x.pile, 0, 99)
  return false
}

/** One online game: its lobby, the authoritative game state, and the computer players. */
export class Room {
  readonly seats: Seat[] = []
  host = 0
  stockSize = 0
  target = 0
  phase: RoomInfo['phase'] = 'lobby'
  state: GameState | null = null
  round = 0
  scores: number[] = []
  wins: number[] = []
  private first: number | undefined
  private timer: unknown = null
  private cpuPlan: Action[] = []
  private matchOver = false
  closed = false

  constructor(
    readonly code: string,
    private readonly timing: RoomTiming = DEFAULT_TIMING,
    private readonly clock: Clock = realClock,
    private readonly seedFn: () => number = () => (Math.random() * 2 ** 32) >>> 0,
  ) {}

  info(): RoomInfo {
    return {
      code: this.code,
      host: this.host,
      seats: this.seats.map((s) => ({ kind: s.kind, name: s.name, level: s.level, connected: s.connected, ...(s.auto ? { auto: true } : {}) })),
      stockSize: this.stockSize,
      target: this.target,
      phase: this.phase,
    }
  }

  match(): MatchInfo {
    return { round: this.round, scores: this.scores.slice(), wins: this.wins.slice() }
  }

  seatOf(conn: Conn): number {
    return this.seats.findIndex((s) => s.conn === conn)
  }

  /** Any human still connected? An empty room is cleaned up by the server. */
  get occupied(): boolean {
    return this.seats.some((s) => s.kind === 'human' && s.connected)
  }

  // ---------- joining ----------

  /** The creator takes seat 0 and an open seat is added for a friend. */
  create(conn: Conn, name: string): void {
    this.seats.push(this.humanSeat(conn, cleanName(name, 'Host')))
    this.seats.push(this.openSeat())
    this.host = 0
    this.broadcastRoom()
  }

  join(conn: Conn, name: string, tok?: string): string | null {
    const back = tok ? this.seats.findIndex((s) => s.kind === 'human' && s.token === tok) : -1
    if (back >= 0) {
      const s = this.seats[back] as Seat
      s.conn = conn
      s.connected = true
      delete s.goneSince
      if (!this.seats[this.host]?.connected) this.host = back
      this.broadcastRoom()
      if (this.state) conn.send({ t: 'state', view: viewFor(this.state, back), match: this.match() })
      this.schedule()
      return null
    }
    if (this.phase !== 'lobby') return 'That game has already started'
    const open = this.seats.findIndex((s) => s.kind === 'open')
    if (open < 0) return 'That game is full'
    this.seats[open] = this.humanSeat(conn, cleanName(name, `Player ${open + 1}`))
    this.broadcastRoom()
    return null
  }

  /** The connection dropped. The seat is held so the player can rejoin. */
  disconnect(conn: Conn): void {
    const i = this.seatOf(conn)
    if (i < 0) return
    const s = this.seats[i] as Seat
    delete s.conn
    if (this.phase === 'lobby') {
      this.seats[i] = this.openSeat()
    } else {
      s.connected = false
      s.goneSince = this.clock.now()
    }
    this.passHost()
    this.broadcastRoom()
    this.schedule()
  }

  /** The player chose to leave. In a running game the computer takes over their seat for good. */
  leave(conn: Conn): void {
    const i = this.seatOf(conn)
    if (i < 0) return
    const s = this.seats[i] as Seat
    if (this.phase === 'lobby') this.seats[i] = this.openSeat()
    else this.seats[i] = { kind: 'cpu', name: s.name, level: 'medium', connected: true }
    this.passHost()
    this.broadcastRoom()
    this.schedule()
  }

  private passHost(): void {
    if (this.seats[this.host]?.kind === 'human' && this.seats[this.host]?.connected) return
    const next = this.seats.findIndex((s) => s.kind === 'human' && s.connected)
    if (next >= 0) this.host = next
    if (!this.occupied) this.stopTimer()
  }

  private humanSeat(conn: Conn, name: string): Seat {
    return { kind: 'human', name, level: 'medium', connected: true, conn, token: token() }
  }

  private openSeat(): Seat {
    return { kind: 'open', name: 'Open seat', level: 'medium', connected: true }
  }

  // ---------- messages ----------

  handle(conn: Conn, m: ClientMsg): void {
    const me = this.seatOf(conn)
    if (me < 0) return
    const err = (msg: string): void => conn.send({ t: 'error', msg })
    const isHost = me === this.host
    switch (m.t) {
      case 'seat': {
        if (!isHost) return err('Only the host can change seats')
        if (this.phase !== 'lobby') return err('The game has started')
        const s = this.seats[m.index]
        if (!s || !isInt(m.index, 0, 5)) return err('No such seat')
        if (s.kind === 'human') return err('That seat is taken')
        if (m.kind === 'cpu') {
          const level = LEVELS.includes(m.level as Difficulty) ? (m.level as Difficulty) : s.level
          this.seats[m.index] = { kind: 'cpu', name: CPU_NAMES[m.index] ?? 'CPU', level, connected: true }
        } else if (m.kind === 'open') this.seats[m.index] = this.openSeat()
        else return err('Unknown seat type')
        return this.broadcastRoom()
      }
      case 'options': {
        if (!isHost) return err('Only the host can change options')
        if (this.phase !== 'lobby') return err('The game has started')
        const count = m.count
        if (count !== undefined) {
          if (!isInt(count, 2, 6)) return err('Skip-Bo needs 2 to 6 players')
          if (this.seats.slice(count).some((s) => s.kind === 'human')) return err('A player is sitting in a seat you removed')
          this.seats.length = Math.min(this.seats.length, count)
          while (this.seats.length < count) this.seats.push(this.openSeat())
        }
        if (m.stockSize !== undefined) {
          if (!isInt(m.stockSize, 0, 99)) return err('Bad stock size')
          this.stockSize = m.stockSize
        }
        if (m.target !== undefined) {
          if (!isInt(m.target, 0, 10_000)) return err('Bad target')
          this.target = m.target
        }
        if (this.stockSize > maxStockSize(this.seats.length)) this.stockSize = 0
        return this.broadcastRoom()
      }
      case 'start': {
        if (!isHost) return err('Only the host can start the game')
        if (this.phase !== 'lobby') return err('The game has started')
        if (this.seats.some((s) => s.kind === 'open')) return err('Fill or close the open seats first')
        try {
          validateConfig(this.config(), this.seats.length)
        } catch (e) {
          return err((e as Error).message)
        }
        this.scores = this.seats.map(() => 0)
        this.wins = this.seats.map(() => 0)
        this.round = 0
        this.first = undefined
        this.startRound()
        return
      }
      case 'next': {
        if (!isHost) return err('Only the host can start the next round')
        if (this.phase !== 'roundOver') return err('The round is not over')
        if (this.matchOver) {
          this.scores = this.seats.map(() => 0)
          this.wins = this.seats.map(() => 0)
          this.round = 0
        } else this.round++
        this.startRound()
        return
      }
      case 'auto': {
        const s = this.seats[me] as Seat
        if (s.kind !== 'human') return
        s.auto = m.on === true
        if (LEVELS.includes(m.level as Difficulty)) s.level = m.level as Difficulty
        // a plan made for the computer is not the player's once they take the seat back
        if (!s.auto && this.state?.current === me) this.cpuPlan = []
        this.broadcastRoom()
        this.schedule()
        return
      }
      case 'act': {
        if (this.phase !== 'playing' || !this.state) return err('The game is not running')
        if (this.state.current !== me) return err("It isn't your turn")
        if ((this.seats[me] as Seat).auto) return err('The computer is playing your seat')
        if (!isAction(m.action)) return err('Bad move')
        this.apply(m.action, err)
        return
      }
      case 'lobby': {
        if (!isHost) return err('Only the host can go back to the lobby')
        if (this.phase !== 'roundOver') return err('Finish the game first')
        this.toLobby()
        return
      }
      case 'leave':
        return this.leave(conn)
      default:
        return err('Unknown message')
    }
  }

  // ---------- game flow ----------

  private config() {
    return configFor(this.seats.length, this.stockSize ? { stockSize: this.stockSize } : {})
  }

  private startRound(): void {
    const n = this.seats.length
    this.first = this.round === 0 ? undefined : ((this.first ?? 0) + 1) % n
    this.state = newGame(n, this.config(), this.seedFn(), this.first)
    this.first = this.state.current
    this.phase = 'playing'
    this.matchOver = false
    this.cpuPlan = []
    this.broadcastRoom()
    this.seats.forEach((s, i) => s.conn?.send({ t: 'state', view: viewFor(this.state as GameState, i), match: this.match() }))
    this.schedule()
  }

  /** Back to the lobby with the same code and the same people, ready for a new game. */
  private toLobby(): void {
    this.stopTimer()
    this.phase = 'lobby'
    this.state = null
    this.cpuPlan = []
    this.matchOver = false
    this.round = 0
    this.first = undefined
    // nobody can clear a seat held for someone who has gone, so open it for a new player
    this.seats.forEach((s, i) => {
      if (s.kind === 'human' && !s.connected) this.seats[i] = this.openSeat()
    })
    this.passHost()
    this.broadcastRoom()
  }

  /** Apply a move and tell everyone. Returns false if the engine rejected it. */
  private apply(a: Action, err: (msg: string) => void = () => {}): boolean {
    const before = this.state as GameState
    const by = before.current
    const p = before.players[by]
    const card: Card | undefined = a.type === 'play' ? cardAt(before, a) : a.type === 'discard' ? p?.hand[a.index] : undefined
    let next: GameState
    try {
      next = applyAction(before, a)
    } catch (e) {
      err((e as Error).message)
      return false
    }
    this.state = next
    if (next.current !== by) this.cpuPlan = []
    if (next.winner !== null) this.endRound()
    this.seats.forEach((s, i) =>
      s.conn?.send({ t: 'move', action: a, by, ...(card === undefined ? {} : { card }), view: viewFor(next, i), match: this.match() }),
    )
    if (next.winner !== null) this.broadcastRoom()
    this.schedule()
    return true
  }

  private endRound(): void {
    const s = this.state as GameState
    const w = s.winner as number
    this.scores[w] = (this.scores[w] ?? 0) + roundPoints(s)
    this.wins[w] = (this.wins[w] ?? 0) + 1
    this.matchOver = this.target === 0 || this.scores.some((p) => p >= this.target)
    this.phase = 'roundOver'
    this.stopTimer()
  }

  /** Whether the computer plays this seat's turn now, and if not, how long until it will. */
  private autoplayIn(i: number): number | null {
    const s = this.seats[i] as Seat
    if (s.kind === 'cpu' || (s.kind === 'human' && s.auto)) return 0
    if (s.kind === 'human' && !s.connected && s.goneSince !== undefined)
      return Math.max(0, s.goneSince + this.timing.awayMs - this.clock.now())
    return null
  }

  private stopTimer(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer)
    this.timer = null
  }

  /** Queue the next computer move if it is a computer's (or an absent player's) turn. */
  private schedule(): void {
    this.stopTimer()
    if (this.closed || this.phase !== 'playing' || !this.state || this.state.winner !== null) return
    if (!this.occupied) return // nobody is watching: wait for someone to come back
    const wait = this.autoplayIn(this.state.current)
    if (wait === null) return
    const delay = wait + (this.cpuPlan.length ? this.timing.cpuStep : this.timing.cpuFirst)
    this.timer = this.clock.setTimeout(() => {
      this.timer = null
      this.cpuStep()
    }, delay)
  }

  private cpuStep(): void {
    const s = this.state
    if (!s || this.phase !== 'playing' || s.winner !== null) return
    const seat = this.seats[s.current] as Seat
    if (!this.cpuPlan.length) this.cpuPlan = planTurn(s, seat.kind === 'cpu' || seat.auto ? seat.level : 'medium')
    const a = this.cpuPlan.shift()
    // the planner always ends a turn; fall back to a safe move if it ever does not
    const fallback: Action = mustEndTurn(s) ? { type: 'endTurn' } : { type: 'discard', index: 0, pile: 0 }
    if (!a || !this.apply(a)) {
      this.cpuPlan = []
      this.apply(fallback)
    }
  }

  private broadcastRoom(): void {
    const room = this.info()
    this.seats.forEach((s, i) => {
      if (s.conn && s.token) s.conn.send({ t: 'room', room, you: i, token: s.token })
    })
  }

  close(): void {
    this.closed = true
    this.stopTimer()
  }
}

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'

/** Every room on one server, and which room each connection is in. */
export class Lobby {
  readonly rooms = new Map<string, Room>()
  private readonly where = new Map<Conn, Room>()

  constructor(
    private readonly timing: RoomTiming = DEFAULT_TIMING,
    private readonly clock: Clock = realClock,
  ) {}

  private newCode(): string {
    for (;;) {
      let c = ''
      for (let i = 0; i < 4; i++) c += CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)]
      if (!this.rooms.has(c)) return c
    }
  }

  roomOf(conn: Conn): Room | undefined {
    return this.where.get(conn)
  }

  handle(conn: Conn, raw: unknown): void {
    if (!raw || typeof raw !== 'object' || typeof (raw as { t?: unknown }).t !== 'string') return
    const m = raw as ClientMsg
    if (m.t === 'create' || m.t === 'join') {
      this.drop(conn, false)
      if (m.t === 'create') {
        const room = new Room(this.newCode(), this.timing, this.clock)
        this.rooms.set(room.code, room)
        this.where.set(conn, room)
        room.create(conn, m.name)
        return
      }
      const code = typeof m.code === 'string' ? m.code.trim().toUpperCase() : ''
      const room = this.rooms.get(code)
      if (!room) return conn.send({ t: 'error', msg: `No game with code ${code || '(blank)'}` })
      const e = room.join(conn, m.name, typeof m.token === 'string' ? m.token : undefined)
      if (e) return conn.send({ t: 'error', msg: e })
      this.where.set(conn, room)
      return
    }
    const room = this.where.get(conn)
    if (!room) return conn.send({ t: 'error', msg: 'Join a game first' })
    if (m.t === 'leave') return this.drop(conn, true)
    room.handle(conn, m)
  }

  /** The connection closed (or left on purpose). Empty rooms are removed. */
  drop(conn: Conn, leaving = false): void {
    const room = this.where.get(conn)
    if (!room) return
    this.where.delete(conn)
    if (leaving) room.leave(conn)
    else room.disconnect(conn)
    if (!room.occupied && (room.phase === 'lobby' || leaving)) this.remove(room)
  }

  /** Remove rooms nobody has been connected to for a while. */
  sweep(maxIdleMs: number): void {
    const now = this.clock.now()
    for (const room of this.rooms.values()) {
      if (room.occupied) continue
      const gone = Math.max(...room.seats.map((s) => (s as Seat).goneSince ?? 0))
      if (now - gone >= maxIdleMs) this.remove(room)
    }
  }

  private remove(room: Room): void {
    room.close()
    this.rooms.delete(room.code)
  }
}
