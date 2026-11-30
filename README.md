# Skip-Bo

A cartoony Skip-Bo for macOS, Windows and Android (Electron + Capacitor + TypeScript). 2-6 players on one shared screen or online across devices, any mix of humans and computer players (Easy / Medium / Hard). All art is SVG generated in code and all sound and music is synthesized with Web Audio.

![Skip-Bo gameplay: a 3-player game with a wild card on a building pile](docs/screenshot-game.png)

<details><summary>Setup screen</summary>

![Skip-Bo setup screen](docs/screenshot-menu.png)

</details>

> **Unofficial fan project.** This is an independent, non-commercial recreation of a classic card game. It is not affiliated with, endorsed by, or sponsored by Mattel, Inc. "Skip-Bo" is a trademark of Mattel, Inc. and is used here only to name the game being recreated. All artwork and sound in this repository are original and generated in code; no Mattel artwork or assets are used.

## Install
Download the latest build from the [Releases page](https://github.com/StevePearson-github/skipbo/releases/latest).

**Windows**
- *Stand-alone, no install:* download `Skip-Bo-<version>-windows-portable.exe` and double-click it.
- *Installer:* download `Skip-Bo-Setup-<version>.exe`, run it, and pick an install folder (no admin rights needed).

**macOS** (Apple Silicon and Intel)
- *Installer:* open `Skip-Bo-<version>-mac-universal.dmg` and drag Skip-Bo to Applications.
- *Stand-alone:* unzip `Skip-Bo-<version>-mac-universal.zip` and run the app from anywhere.

The builds are not code-signed, so your OS will warn you the first time:
- **Windows:** if SmartScreen says "Windows protected your PC", click **More info**, then **Run anyway**.
- **macOS:** right-click the app and choose **Open**, then confirm. If it is still blocked, run `xattr -dr com.apple.quarantine /Applications/Skip-Bo.app` in Terminal.

**Android**
- Download `Skip-Bo-<version>-android.apk` from the Releases page and open it on your device (allow installs from unknown sources when prompted). New versions install over old ones. Coming from 1.2.0 or earlier, uninstall Skip-Bo once first, because those APKs were signed with a throwaway debug key. To build it yourself, see [Android](#android) below.

Settings (names, options, volume) are saved per user: `%APPDATA%\Skip-Bo` on Windows, `~/Library/Application Support/Skip-Bo` on macOS.

**Linux under WSL:** the app draws in software there, because WSLg's GPU path crashes Chromium after a while (blank cards, then a black window). Set `SKIPBO_GPU=1` to try the GPU anyway, or `SKIPBO_GPU=0` to turn it off on any system. If the window's page or GPU process crashes, the app redraws or reloads on its own (rejoining an online game) and notes it in `crash.log` in the settings folder.

## Build from source
Requires Node 22+ (developed on Node 24).

## Commands
- `npm install`, then `npm run dev` to run in development
- `npm test` unit, AI, audio and simulation tests (Vitest). `SIM_GAMES=2000 npm test` for a longer simulation
- `npm run test:e2e` build and run the Electron end-to-end tests (Playwright), including two app copies playing each other online
- `npm run server` build and run the online game server
- `npm run dist:mac` universal DMG into `dist/` (unsigned)
- `npm run dist:win` Windows installer; build on Windows (see `.github/workflows/build.yml`)

## Android
The same game runs on Android (landscape, full screen) as a [Capacitor](https://capacitorjs.com) wrapper around the web renderer. Tap to select and play; long-press a discard pile to see every card in it. Needs JDK 21 and the Android SDK (`ANDROID_HOME`).
- `npm run android:debug` builds `android/app/build/outputs/apk/debug/app-debug.apk` (install with `adb install -r`)
- `npm run android:release` builds a release APK. It is signed when `SKIPBO_KEYSTORE` (path to a keystore), `SKIPBO_KEYSTORE_PASSWORD`, `SKIPBO_KEY_ALIAS` and optionally `SKIPBO_KEY_PASSWORD` are set, and unsigned otherwise
- CI signs release APKs with the same key every time, from the repository secrets `ANDROID_KEYSTORE_BASE64` (the keystore file, base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and optionally `ANDROID_KEY_PASSWORD`. Keep a backup of the keystore: a lost key means every player has to uninstall before the next update

## Online play
Choose **🌐 Play online** on the main menu. One player creates a game and gets a 4-letter code; friends enter the same server address and the code to take a seat. The host picks the number of players, fills spare seats with computer players, and starts. Each player sees only their own hand. Any player can also choose **Computer plays for me** (in the lobby next to their name, or the 🤖 button in the game) to have the computer play their seat while they watch, and take it back at any time; if everyone does, the computers play the whole game.

There are two ways to host:
- **Same Wi-Fi, nothing to set up (desktop only):** the host clicks **Host on this computer**. The app runs the game server itself and shows its local address (for example `192.168.1.20`). Friends on the same network, including Android phones, type that address as the server. Allow Skip-Bo through the firewall if your OS asks.
  - The game uses **TCP port 47123**. If a firewall asks or blocks friends, allow incoming connections on that port. If 47123 is already in use (for example by a second copy of the app), the host picks a free port and shows the address with it, such as `192.168.1.20:52814`; friends type it exactly as shown. To choose the port yourself, start the app with `SKIPBO_PORT=<port>`.
  - Friends join with **Play online**: the host's address as the server, the 4-letter code, then **Join game**.
  - Under WSL 2, joining a game works as normal. Hosting from WSL needs Windows to forward port 47123 into WSL (or WSL's mirrored networking mode), so it's simpler to host from another machine.
- **Anywhere on the internet:** deploy the small game server once and everyone types its address (for example `skipbo-yourname.fly.dev`).

When a game ends, the host can play again with the same table or choose **Back to lobby** to change the number of players, seats and options; everyone stays in the room with the same code. If someone's connection drops, their seat is held and the app rejoins on its own. If they are gone for a minute, a computer player takes their turns until they come back. A player who chooses **Leave game** is replaced by a computer for the rest of the game.

### Running the game server
The server is one Node file with no dependencies, built from the same rules engine as the app.
- `npm run server` builds and runs it locally on port 47123 (set `PORT` to change it). `GET /health` reports how many games are running.
- **Docker:** `docker build -t skipbo-server . && docker run -p 8080:8080 skipbo-server`
- **Fly.io:** install `flyctl`, then `fly launch --internal-port 8080` (accept the Dockerfile) and `fly deploy`. The server address is `<app-name>.fly.dev`.
- **Render:** create a *Web Service* from this repo with the *Docker* runtime; the address is `<service>.onrender.com`. On the free plan the server sleeps when idle, so the first connection can take up to a minute.

Addresses that are a bare IP or `localhost` connect with plain `ws://` on port 47123; other host names use secure `wss://`. To give app builds a default server address, set `VITE_SKIPBO_SERVER` when building (for example `VITE_SKIPBO_SERVER=skipbo-yourname.fly.dev npm run build`).

## Rules implemented
Mattel rules: 162 cards (12 each of 1-12 plus 18 Skip-Bo wilds), stock of 30 (2-4 players) or 20 (5-6), hand of 5, four shared building piles (1 to 12, then removed and recycled) and four personal discard piles. First to empty their stock wins; optional match scoring (25 + 5 per card left in opponents' stocks, first to 100/250/500).

House rule (Mattel is silent): if the draw pile and completed piles are both empty, discards except each pile's top card are reshuffled so games cannot deadlock. A game with no possible progress ends as a stalemate and the player with the fewest stock cards is named closest.

Options: stock size (10-30), match target, pass-the-device screen between human turns, hint, undo within a turn (local games only).

## Layout
`src/shared/engine` rules, `src/shared/ai` computer players, `src/renderer` UI and audio, `src/main` Electron shell, `src/shared/net` online rooms and protocol, `src/server` game server, `android/` Capacitor project, `tests/` unit, simulation and e2e tests. Research is in `reports/`.

## License
The code is released under the [MIT License](LICENSE). Third-party components keep their own licenses: Electron (MIT), GSAP (the [GSAP standard license](https://gsap.com/standard-license/)) and the Fredoka font (SIL Open Font License 1.1).
