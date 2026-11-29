import { createServer, IncomingMessage, Server } from 'http'
import { networkInterfaces } from 'os'
import { WebSocket, WebSocketServer } from 'ws'
import { DEFAULT_PORT, ServerMsg } from '../shared/net/protocol'
import { Conn, Lobby, RoomTiming, DEFAULT_TIMING } from '../shared/net/room'

export interface GameServer {
  port: number
  lobby: Lobby
  close(): Promise<void>
}

export interface ServerOptions {
  port?: number
  host?: string
  timing?: RoomTiming
  log?: (msg: string) => void
}

/** Largest message a client may send; real ones are well under 1 KB. */
const MAX_MESSAGE = 4096
/** Messages per client per second before the connection is dropped. */
const MAX_RATE = 40

/** Start the multiplayer server. Used by the standalone server and by the desktop app's "Host on this computer". */
export function startServer(opts: ServerOptions = {}): Promise<GameServer> {
  const log = opts.log ?? (() => {})
  const lobby = new Lobby(opts.timing ?? DEFAULT_TIMING)
  const http: Server = createServer((req, res) => {
    if (req.url === '/' || req.url === '/health') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(`Skip-Bo server: ${lobby.rooms.size} game${lobby.rooms.size === 1 ? '' : 's'}\n`)
      return
    }
    res.writeHead(404).end()
  })
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE })

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const conn: Conn = {
      send(m: ServerMsg) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m))
      },
    }
    let windowStart = Date.now()
    let count = 0
    let alive = true
    ws.on('pong', () => (alive = true))
    const ping = setInterval(() => {
      if (!alive) return ws.terminate()
      alive = false
      ws.ping()
    }, 20_000)
    log(`connect ${req.socket.remoteAddress ?? '?'}`)
    ws.on('message', (data) => {
      const now = Date.now()
      if (now - windowStart > 1000) {
        windowStart = now
        count = 0
      }
      if (++count > MAX_RATE) return ws.close(1008, 'Too many messages')
      let msg: unknown
      try {
        msg = JSON.parse(String(data))
      } catch {
        return
      }
      try {
        lobby.handle(conn, msg)
      } catch (e) {
        log(`error: ${(e as Error).stack ?? e}`)
        conn.send({ t: 'error', msg: 'Server error' })
      }
    })
    ws.on('close', () => {
      clearInterval(ping)
      lobby.drop(conn)
    })
  })

  const sweep = setInterval(() => lobby.sweep(30 * 60_000), 60_000)
  return new Promise((resolve, reject) => {
    http.once('error', reject)
    http.listen(opts.port ?? DEFAULT_PORT, opts.host ?? '0.0.0.0', () => {
      const addr = http.address()
      const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? DEFAULT_PORT)
      log(`Skip-Bo server listening on port ${port}`)
      resolve({
        port,
        lobby,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(sweep)
            for (const room of lobby.rooms.values()) room.close()
            for (const c of wss.clients) c.terminate()
            wss.close()
            http.close(() => done())
          }),
      })
    })
  })
}

/** This computer's addresses on the local network, for friends to type in. */
export function lanAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces()))
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address)
  return out
}
