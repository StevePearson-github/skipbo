import type { Difficulty } from '../ai'
import type { Action, Card, GameState } from '../engine'

/** Port the desktop app listens on when it hosts a game on the local network. */
export const DEFAULT_PORT = 47123

/** A card the viewer is not allowed to see. Never a real card value (wilds are 0, numbers 1..12). */
export const HIDDEN: Card = -1

export const MAX_NAME = 12

export type SeatKind = 'open' | 'human' | 'cpu'

export interface SeatInfo {
  kind: SeatKind
  name: string
  level: Difficulty
  /** False while a human seat's player is disconnected (their seat is held for them). */
  connected: boolean
  /** A human seat whose player asked the computer to play for them (they still watch). */
  auto?: boolean
}

export interface RoomInfo {
  code: string
  /** Seat index of the player who controls the lobby and starts rounds. */
  host: number
  seats: SeatInfo[]
  /** 0 = default for the player count. */
  stockSize: number
  /** 0 = single game; otherwise play to this many points. */
  target: number
  phase: 'lobby' | 'playing' | 'roundOver'
}

export interface MatchInfo {
  round: number
  scores: number[]
  wins: number[]
}

/** Messages a client sends to the server. */
export type ClientMsg =
  | { t: 'create'; name: string }
  | { t: 'join'; code: string; name: string; token?: string }
  | { t: 'seat'; index: number; kind: 'open' | 'cpu'; level?: Difficulty }
  | { t: 'options'; count?: number; stockSize?: number; target?: number }
  | { t: 'start' }
  | { t: 'act'; action: Action }
  /** Have the computer play your own seat (`on`), at `level`, or take it back. */
  | { t: 'auto'; on: boolean; level?: Difficulty }
  | { t: 'next' }
  /** Host: after a round, take everyone back to the lobby to change seats and options. */
  | { t: 'lobby' }
  | { t: 'leave' }

/** Messages the server sends to a client. */
export type ServerMsg =
  /** Lobby or seat change. `you` is the receiver's seat; `token` lets them rejoin that seat. */
  | { t: 'room'; room: RoomInfo; you: number; token: string }
  /** Full table, sent when a round starts or a player (re)joins mid-game. */
  | { t: 'state'; view: GameState; match: MatchInfo }
  /** One action was applied. `card` is the card that moved (revealed by the move itself). */
  | { t: 'move'; action: Action; by: number; card?: Card; view: GameState; match: MatchInfo }
  | { t: 'error'; msg: string }

/**
 * The table as `seat` may see it. Hidden cards keep their place so pile sizes stay right:
 * other players' hands, every stock card under the top, and the whole draw pile become HIDDEN,
 * and the shuffle seed is removed so nobody can predict draws.
 */
export function viewFor(s: GameState, seat: number): GameState {
  const hide = (cards: Card[]): Card[] => cards.map(() => HIDDEN)
  return {
    ...s,
    rng: 0,
    players: s.players.map((p, i) => ({
      stock: p.stock.map((c, k) => (k === p.stock.length - 1 ? c : HIDDEN)),
      hand: i === seat ? p.hand.slice() : hide(p.hand),
      discards: p.discards.map((d) => d.slice()),
    })),
    build: s.build.map((b) => b.slice()),
    draw: hide(s.draw),
    completed: hide(s.completed),
  }
}

export function cleanName(name: unknown, fallback: string): string {
  const n = typeof name === 'string' ? name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, MAX_NAME) : ''
  return n || fallback
}

/**
 * Turn what a player typed ("192.168.1.20", "skipbo.example.com", "ws://host:1234") into a WebSocket URL.
 * Bare IP addresses and local names use plain ws:// on the default port; other host names use wss://.
 */
export function serverUrl(input: string): string {
  const raw = input.trim().replace(/\/+$/, '')
  if (/^wss?:\/\//i.test(raw)) return raw
  if (/^https?:\/\//i.test(raw)) return raw.replace(/^http/i, 'ws')
  const local = /^(localhost|\d{1,3}(\.\d{1,3}){3}|[^.:]+\.local|[^.:]+)(:\d+)?$/i.test(raw)
  if (local) return `ws://${/:\d+$/.test(raw) ? raw : `${raw}:${DEFAULT_PORT}`}`
  return `wss://${raw}`
}
