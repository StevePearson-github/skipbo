import { Difficulty } from '../../shared/ai'
import { GameState, defaultStockSize, maxStockSize } from '../../shared/engine'
import { DEFAULT_PORT, MAX_NAME, MatchInfo, RoomInfo, ServerMsg } from '../../shared/net/protocol'
import { NetClient, NetStatus } from '../net/client'
import { Env, SEAT_COLORS, Seat, esc } from './env'
import { GameController } from './game'

export interface OnlineSaved {
  name?: string
  server?: string
}

/** Lets the desktop app run the game server itself, for friends on the same network. */
export interface LocalHost {
  start(): Promise<{ port: number; addresses: string[] }>
}

/** A seat to go back to if the page reloads mid-game (kept for this window only). */
export interface HeldSeat {
  server: string
  code: string
  token: string
}
const SEAT_KEY = 'skipbo-online-seat'

export function heldSeat(): HeldSeat | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(SEAT_KEY) ?? 'null') as HeldSeat | null
    return v && typeof v.server === 'string' && typeof v.code === 'string' && typeof v.token === 'string' ? v : null
  } catch {
    return null
  }
}

function holdSeat(seat: HeldSeat | null): void {
  try {
    if (seat) sessionStorage.setItem(SEAT_KEY, JSON.stringify(seat))
    else sessionStorage.removeItem(SEAT_KEY)
  } catch {
    // storage unavailable: no rejoin after a reload
  }
}

/** Server address used when the player has not typed one (set at build time with VITE_SKIPBO_SERVER). */
const BUILT_IN_SERVER: string = (import.meta.env?.VITE_SKIPBO_SERVER as string | undefined) ?? ''

const SEAT_CHOICES: { v: string; label: string }[] = [
  { v: 'open', label: 'Open seat' },
  { v: 'cpu:easy', label: 'Computer (easy)' },
  { v: 'cpu:medium', label: 'Computer (medium)' },
  { v: 'cpu:hard', label: 'Computer (hard)' },
]

/** The "Play online" screens: connect, the lobby, and the online game itself. */
export class OnlineScreen {
  readonly el: HTMLElement
  private net: NetClient | null = null
  private game: GameController | null = null
  private error = ''
  private status: NetStatus = 'closed'
  /** How friends reach this game, shown in the lobby. */
  private joinHint = ''
  private name: string
  private server: string
  private code = ''
  /** Address of the current connection, for rejoining after a reload. */
  private address = ''

  constructor(
    private readonly root: HTMLElement,
    private readonly env: Env,
    saved: OnlineSaved,
    private readonly localHost: LocalHost | null,
    private readonly onBack: () => void,
    private readonly onGame: (g: GameController | null) => void,
  ) {
    this.name = saved.name ?? ''
    this.server = saved.server ?? BUILT_IN_SERVER
    this.el = document.createElement('section')
    this.el.id = 'online'
    this.el.className = 'screen'
    root.appendChild(this.el)
    this.render()
  }

  hide(): void {
    this.el.classList.add('hidden')
  }

  show(): void {
    this.el.classList.remove('hidden')
    this.render()
  }

  /** True while an online game (or its lobby) is open. */
  get active(): boolean {
    return !!this.net || !!this.game
  }

  destroy(): void {
    holdSeat(null)
    this.net?.leave()
    this.net = null
    this.endGame()
    this.el.remove()
    this.root.querySelector('#netstatus')?.remove()
  }

  // ---------- connection ----------

  private save(): void {
    this.env.save({ online: { name: this.name, server: this.server } })
  }

  /** Take back a seat held from before the page reloaded. */
  rejoin(seat: HeldSeat): void {
    this.code = seat.code
    this.open(seat.server, { t: 'join', code: seat.code, name: '', token: seat.token })
  }

  private open(address: string, first: Parameters<NetClient['connect']>[0]): void {
    this.net?.leave()
    holdSeat(null)
    this.address = address
    this.error = ''
    const net = new NetClient(address, {
      onMessage: (m) => this.onMessage(net, m),
      onStatus: (s, detail) => this.onStatus(net, s, detail),
    })
    this.net = net
    net.connect(first)
    this.render()
  }

  private onStatus(net: NetClient, s: NetStatus, detail?: string): void {
    if (net !== this.net) return
    this.status = s
    this.root.querySelector('#netstatus')?.remove()
    if (s === 'reconnecting') {
      const b = document.createElement('div')
      b.id = 'netstatus'
      b.className = 'netstatus'
      b.textContent = 'Connection lost. Reconnecting…'
      this.root.appendChild(b)
    }
    if (s === 'closed') {
      this.net = null
      holdSeat(null)
      this.error = detail ?? 'Disconnected'
      if (this.game) this.connectionLost()
      else this.render()
      return
    }
    if (!this.game) this.render()
  }

  private onMessage(net: NetClient, m: ServerMsg): void {
    if (net !== this.net) return
    switch (m.t) {
      case 'room':
        holdSeat({ server: this.address, code: m.room.code, token: m.token })
        if (this.game && m.room.phase === 'lobby') {
          // the host took everyone back to the lobby: same code, same people
          this.endGame()
          this.error = ''
          this.el.classList.remove('hidden')
          this.render()
        } else if (this.game) this.game.refresh(this.seatsOf(m.room))
        else this.render()
        return
      case 'error':
        if (this.game) this.game.rejected()
        else {
          this.error = m.msg
          // a failed create/join leaves no room to sit in
          if (!net.room) {
            holdSeat(null)
            net.leave()
            this.net = null
          }
          this.render()
        }
        return
      case 'state':
        this.showGame(m.view, m.match)
        return
      case 'move':
        this.game?.remoteMove(m.action, m.card, m.view, m.match)
        return
    }
  }

  // ---------- the game ----------

  private seatsOf(room: RoomInfo): Seat[] {
    return room.seats.map((s) => ({ name: s.name, kind: s.kind === 'cpu' ? 'cpu' : 'human', level: s.level }))
  }

  private showGame(view: GameState, match: MatchInfo): void {
    const net = this.net
    if (!net?.room) return
    if (!this.game) {
      this.el.classList.add('hidden')
      const room = net.room
      this.game = new GameController(
        this.root,
        this.env,
        { seats: this.seatsOf(room), stockSize: room.stockSize, target: room.target, passScreen: false, swapView: false },
        () => this.leaveGame(),
        () => this.leaveGame(),
        {
          seat: () => net.you,
          isHost: () => net.isHost,
          note: (i) => {
            const s = net.room?.seats[i]
            return s && s.kind === 'human' ? (!s.connected ? 'away' : s.auto ? 'computer playing' : '') : ''
          },
          send: (action) => net.send({ t: 'act', action }),
          auto: () => !!net.room?.seats[net.you]?.auto,
          setAuto: (on) => net.send({ t: 'auto', on }),
          next: () => net.send({ t: 'next' }),
          lobby: () => net.send({ t: 'lobby' }),
          leave: () => {
            holdSeat(null)
            net.leave()
            if (this.net === net) this.net = null
          },
        },
      )
      this.onGame(this.game)
      this.env.sound.startMusic()
    }
    this.game.loadState(view, match)
  }

  private endGame(): void {
    this.game?.destroy()
    this.game = null
    this.onGame(null)
  }

  private leaveGame(): void {
    holdSeat(null)
    this.endGame()
    this.net?.leave()
    this.net = null
    this.error = ''
    this.el.classList.remove('hidden')
    this.render()
  }

  private connectionLost(): void {
    const o = document.createElement('div')
    o.className = 'overlay'
    o.id = 'lost'
    o.innerHTML = `<h2>Connection lost</h2><p>${esc(this.error)}. Your seat is held for a while, so you can join again with the same code.</p><button class="btn" id="back">Back</button>`
    this.root.appendChild(o)
    ;(o.querySelector('#back') as HTMLButtonElement).onclick = () => {
      o.remove()
      this.leaveGame()
    }
  }

  // ---------- screens ----------

  render(): void {
    const room = this.net?.room
    if (room) this.renderLobby(room, this.net as NetClient)
    else this.renderConnect()
  }

  private renderConnect(): void {
    const busy = this.status === 'connecting'
    this.el.innerHTML = `<h1 class="logo">SKIP-BO</h1><p class="tagline">Play online with friends</p>
      <div class="panel" id="connect">
        <div class="row"><label for="oname">Your name</label><input type="text" id="oname" maxlength="${MAX_NAME}" value="${esc(this.name)}" placeholder="Name"></div>
        ${
          this.localHost
            ? `<div class="row"><label>Same Wi-Fi</label><button class="btn small green" id="hostlocal" ${busy ? 'disabled' : ''}>Host on this computer</button><span class="help">Friends on your network join with this computer's address</span></div>`
            : ''
        }
        <div class="row"><label for="oserver">Server</label><input type="text" id="oserver" value="${esc(this.server)}" placeholder="e.g. 192.168.1.20 or skipbo.example.com" style="width:560px"><button class="btn small" id="create" ${busy ? 'disabled' : ''}>Create game</button></div>
        <div class="row"><label for="ocode">Game code</label><input type="text" id="ocode" maxlength="4" value="${esc(this.code)}" placeholder="ABCD" style="width:150px;text-transform:uppercase;letter-spacing:6px"><button class="btn small green" id="join" ${busy ? 'disabled' : ''}>Join game</button></div>
        <p class="neterr" role="alert">${busy ? 'Connecting…' : esc(this.error)}</p>
      </div>
      <div class="menu-buttons" style="margin-top:26px"><button class="btn" id="oback">Back</button></div>`
    const q = <T extends HTMLElement>(s: string): T => this.el.querySelector(s) as T
    const read = (): void => {
      this.name = q<HTMLInputElement>('#oname').value.trim()
      this.server = q<HTMLInputElement>('#oserver').value.trim()
      this.code = q<HTMLInputElement>('#ocode').value.trim().toUpperCase()
      this.save()
    }
    const needServer = (): boolean => {
      if (this.server) return true
      this.error = 'Type the server address first'
      this.render()
      return false
    }
    q<HTMLButtonElement>('#oback').onclick = () => {
      this.env.sound.play('click')
      read()
      this.onBack()
    }
    q<HTMLButtonElement>('#create').onclick = () => {
      this.env.sound.unlock()
      this.env.sound.play('click')
      read()
      if (!needServer()) return
      this.joinHint = `Friends choose Play online, type server <b>${esc(this.server)}</b> and this code.`
      this.open(this.server, { t: 'create', name: this.name })
    }
    q<HTMLButtonElement>('#join').onclick = () => {
      this.env.sound.unlock()
      this.env.sound.play('click')
      read()
      if (!needServer()) return
      if (!/^[A-Z]{4}$/.test(this.code)) {
        this.error = 'Game codes are 4 letters'
        return this.render()
      }
      this.joinHint = ''
      this.open(this.server, { t: 'join', code: this.code, name: this.name })
    }
    const host = this.el.querySelector<HTMLButtonElement>('#hostlocal')
    if (host && this.localHost) {
      const lh = this.localHost
      host.onclick = async () => {
        this.env.sound.unlock()
        this.env.sound.play('click')
        read()
        try {
          const { port, addresses } = await lh.start()
          const suffix = port === DEFAULT_PORT ? '' : `:${port}`
          const addr = addresses.length ? addresses.map((a) => `<b>${a}${suffix}</b>`).join(' or ') : '<b>this computer’s IP address</b>'
          this.joinHint = `Friends on the same Wi-Fi choose Play online, type server ${addr} and this code.`
          this.open(`localhost:${port}`, { t: 'create', name: this.name })
        } catch (e) {
          this.error = `Couldn't start hosting: ${(e as Error).message}`
          this.render()
        }
      }
    }
  }

  private renderLobby(room: RoomInfo, net: NetClient): void {
    const host = net.isHost
    const n = room.seats.length
    const seats = room.seats
      .map((s, i) => {
        let what: string
        if (s.kind === 'human') {
          const tags = [i === room.host ? 'host' : '', i === net.you ? 'you' : '', s.connected ? '' : 'away', s.auto && i !== net.you ? `computer plays, ${s.level}` : ''].filter(Boolean)
          // your own seat: play it yourself, or let the computer play it while you watch
          const mine =
            i === net.you
              ? ` <select id="autome" aria-label="Who plays your seat"><option value="me" ${s.auto ? '' : 'selected'}>I play</option>${(['easy', 'medium', 'hard'] as const)
                  .map((l) => `<option value="${l}" ${s.auto && s.level === l ? 'selected' : ''}>Computer plays for me (${l})</option>`)
                  .join('')}</select>`
              : ''
          what = `<span class="seat-name">${esc(s.name)}</span>${tags.length ? ` <span class="help">(${tags.join(', ')})</span>` : ''}${mine}`
        } else if (host) {
          const cur = s.kind === 'open' ? 'open' : `cpu:${s.level}`
          what = `<select data-seat="${i}" aria-label="Seat ${i + 1}">${SEAT_CHOICES.map((c) => `<option value="${c.v}" ${c.v === cur ? 'selected' : ''}>${c.label}</option>`).join('')}</select>`
        } else what = `<span class="seat-name">${s.kind === 'open' ? 'Open seat' : `${esc(s.name)} 🤖`}</span>`
        return `<div class="seat-row"><span class="dot" style="background:${SEAT_COLORS[i]}"></span>${what}</div>`
      })
      .join('')
    const maxStock = Math.min(40, maxStockSize(n))
    const sizes: number[] = []
    for (let k = 5; k <= maxStock; k += 5) sizes.push(k)
    const dis = host ? '' : 'disabled'
    const openCount = room.seats.filter((s) => s.kind === 'open').length
    const open = openCount > 0
    const seatHelp = !host
      ? ''
      : open
        ? `<p class="help" id="seathelp">${openCount === 1 ? 'One seat is' : `${openCount} seats are`} open. Friends who join with the code take open seats. Let them join first, then press <b>Fill with computers</b> (or choose <b>Computer</b> in a seat's menu) for the rest.</p>`
        : n < 6
          ? `<p class="help" id="seathelp">Every seat is taken. To add a computer player, choose a bigger number of <b>Players</b> above, then set the new seat to <b>Computer</b>.</p>`
          : ''
    this.el.innerHTML = `<h1 class="logo" style="font-size:90px">Game code: <span id="roomcode">${esc(room.code)}</span></h1>
      <p class="tagline">${this.joinHint || 'Waiting for players'}</p>
      <div class="panel" id="lobby">
        <div class="row"><label>Players</label>${[2, 3, 4, 5, 6].map((k) => `<button class="chip ${k === n ? 'on' : ''}" data-count="${k}" ${dis} aria-label="${k} players">${k}</button>`).join('')}</div>
        <div class="seats">${seats}</div>
        ${seatHelp}
        <div class="row"><label>Stock pile</label><select id="lstock" ${dis}><option value="0" ${room.stockSize === 0 ? 'selected' : ''}>Standard (${defaultStockSize(n)} cards)</option>${sizes.map((k) => `<option value="${k}" ${room.stockSize === k ? 'selected' : ''}>${k} cards</option>`).join('')}</select>
          <label style="width:auto;margin-left:30px">Game</label><select id="ltarget" ${dis}><option value="0" ${room.target === 0 ? 'selected' : ''}>Single game</option>${[100, 250, 500].map((k) => `<option value="${k}" ${room.target === k ? 'selected' : ''}>First to ${k} pts</option>`).join('')}</select></div>
        <p class="neterr" role="alert">${esc(this.error)}</p>
      </div>
      <div class="menu-buttons" style="margin-top:26px">${
        host
          ? `${open ? '<button class="btn" id="fillcpu">🤖 Fill with computers</button>' : ''}<button class="btn green" id="start" ${open ? 'disabled' : ''}>${open ? 'Waiting for players…' : '▶ Start game'}</button>`
          : '<button class="btn green" disabled>Waiting for the host to start…</button>'
      }<button class="btn red" id="lleave">Leave</button></div>`
    const q = <T extends HTMLElement>(s: string): T => this.el.querySelector(s) as T
    q<HTMLSelectElement>('#autome').onchange = (e) => {
      const v = (e.target as HTMLSelectElement).value
      net.send(v === 'me' ? { t: 'auto', on: false } : { t: 'auto', on: true, level: v as Difficulty })
    }
    q<HTMLButtonElement>('#lleave').onclick = () => {
      this.env.sound.play('click')
      holdSeat(null)
      this.net?.leave()
      this.net = null
      this.error = ''
      this.render()
    }
    if (!host) return
    this.el.querySelectorAll<HTMLElement>('[data-count]').forEach((b) => {
      b.onclick = () => {
        this.env.sound.play('click')
        this.error = ''
        net.send({ t: 'options', count: Number(b.dataset.count) })
      }
    })
    this.el.querySelectorAll<HTMLSelectElement>('select[data-seat]').forEach((s) => {
      s.onchange = () => {
        const [kind, level] = s.value.split(':') as ['open' | 'cpu', Difficulty | undefined]
        net.send({ t: 'seat', index: Number(s.dataset.seat), kind, ...(level ? { level } : {}) })
      }
    })
    q<HTMLSelectElement>('#lstock').onchange = (e) => net.send({ t: 'options', stockSize: Number((e.target as HTMLSelectElement).value) })
    q<HTMLSelectElement>('#ltarget').onchange = (e) => net.send({ t: 'options', target: Number((e.target as HTMLSelectElement).value) })
    const fill = this.el.querySelector<HTMLButtonElement>('#fillcpu')
    if (fill)
      fill.onclick = () => {
        this.env.sound.play('click')
        this.error = ''
        room.seats.forEach((s, i) => {
          if (s.kind === 'open') net.send({ t: 'seat', index: i, kind: 'cpu', level: 'medium' })
        })
      }
    q<HTMLButtonElement>('#start').onclick = () => {
      this.env.sound.unlock()
      this.env.sound.play('click')
      this.error = ''
      net.send({ t: 'start' })
    }
  }
}
