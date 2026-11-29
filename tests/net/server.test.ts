import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GameServer, startServer } from '../../src/server/server'
import { ServerMsg } from '../../src/shared/net/protocol'

let server: GameServer

beforeAll(async () => {
  server = await startServer({ port: 0, host: '127.0.0.1', timing: { cpuFirst: 5, cpuStep: 5, awayMs: 100 } })
})
afterAll(() => server.close())

function client(): Promise<{ ws: WebSocket; next: (t: ServerMsg['t']) => Promise<ServerMsg> }> {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}`)
  const queue: ServerMsg[] = []
  const waiters: (() => void)[] = []
  ws.onmessage = (e) => {
    queue.push(JSON.parse(String(e.data)) as ServerMsg)
    waiters.splice(0).forEach((w) => w())
  }
  const next = async (t: ServerMsg['t']): Promise<ServerMsg> => {
    for (;;) {
      const i = queue.findIndex((m) => m.t === t)
      if (i >= 0) return queue.splice(0, i + 1).at(-1) as ServerMsg
      await new Promise<void>((r) => waiters.push(r))
    }
  }
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({ ws, next })
    ws.onerror = reject
  })
}

describe('WebSocket server', () => {
  it('answers health checks', async () => {
    const r = await fetch(`http://127.0.0.1:${server.port}/health`)
    expect(await r.text()).toMatch(/Skip-Bo server/)
  })

  it('runs a lobby and a game over real sockets', async () => {
    const a = await client()
    a.ws.send(JSON.stringify({ t: 'create', name: 'Ann' }))
    const room = (await a.next('room')) as Extract<ServerMsg, { t: 'room' }>
    const b = await client()
    b.ws.send(JSON.stringify({ t: 'join', code: room.room.code.toLowerCase(), name: 'Bob' }))
    const rb = (await b.next('room')) as Extract<ServerMsg, { t: 'room' }>
    expect(rb.you).toBe(1)
    a.ws.send(JSON.stringify({ t: 'start' }))
    const sa = (await a.next('state')) as Extract<ServerMsg, { t: 'state' }>
    expect(sa.view.players).toHaveLength(2)
    // garbage is ignored, not fatal
    a.ws.send('not json')
    a.ws.send(JSON.stringify({ t: 'act', action: { type: 'bogus' } }))
    const cur = sa.view.current === 0 ? a : b
    cur.ws.send(JSON.stringify({ t: 'act', action: { type: 'discard', index: 0, pile: 0 } }))
    const mv = (await a.next('move')) as Extract<ServerMsg, { t: 'move' }>
    expect(mv.action).toEqual({ type: 'discard', index: 0, pile: 0 })
    expect(mv.view.current).not.toBe(sa.view.current)
    a.ws.close()
    b.ws.close()
  })
})
