import { ClientMsg, RoomInfo, ServerMsg, serverUrl } from '../../shared/net/protocol'

export type NetStatus = 'connecting' | 'open' | 'reconnecting' | 'closed'

export interface NetHandlers {
  onMessage(m: ServerMsg): void
  onStatus(s: NetStatus, detail?: string): void
}

/**
 * One connection to a game server. Remembers the room code and seat token, and if the connection
 * drops it keeps trying to rejoin the same seat for a while.
 */
export class NetClient {
  private ws: WebSocket | null = null
  private retries = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private left = false
  room: RoomInfo | null = null
  you = -1
  private token = ''
  readonly url: string

  constructor(
    address: string,
    private readonly h: NetHandlers,
  ) {
    this.url = serverUrl(address)
  }

  /** Open the socket and send `first` once it is open. */
  connect(first: ClientMsg): void {
    this.left = false
    this.h.onStatus(this.room ? 'reconnecting' : 'connecting')
    let ws: WebSocket
    try {
      ws = new WebSocket(this.url)
    } catch (e) {
      this.h.onStatus('closed', `Can't reach ${this.url}`)
      return
    }
    this.ws = ws
    let opened = false
    ws.onopen = () => {
      opened = true
      this.retries = 0
      this.h.onStatus('open')
      ws.send(JSON.stringify(first))
    }
    ws.onmessage = (e) => {
      let m: ServerMsg
      try {
        m = JSON.parse(String(e.data)) as ServerMsg
      } catch {
        return
      }
      if (m.t === 'room') {
        this.room = m.room
        this.you = m.you
        this.token = m.token
      }
      this.h.onMessage(m)
    }
    ws.onclose = () => {
      if (this.ws !== ws || this.left) return
      this.ws = null
      // a seat to go back to: keep trying for about a minute
      if (this.room && this.token && this.retries < 30) {
        this.retries++
        this.h.onStatus('reconnecting')
        this.retryTimer = setTimeout(() => this.connect({ t: 'join', code: this.room!.code, name: '', token: this.token }), 2000)
        return
      }
      this.h.onStatus('closed', opened ? 'Lost connection to the game' : `Can't reach the server at ${this.url}`)
    }
  }

  send(m: ClientMsg): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m))
  }

  get isHost(): boolean {
    return !!this.room && this.room.host === this.you
  }

  /** Leave the game on purpose and close the connection. */
  leave(): void {
    this.left = true
    clearTimeout(this.retryTimer)
    this.send({ t: 'leave' })
    const ws = this.ws
    this.ws = null
    setTimeout(() => ws?.close(), 50)
  }
}
