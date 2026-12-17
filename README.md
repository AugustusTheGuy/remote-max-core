# Remote Max Core: resilient multi-transport TV control (TypeScript + Swift)

The transport and state layer from **Delphi Remote Max**, my Capacitor 7 universal TV remote for iPhone and Apple Silicon Mac, plus its native Swift Capacitor plugin. This repo is a curated, self-contained slice. The rest of the full app (UI, protocol drivers and app catalog) stays private, and the screenshots below show it running against real TVs.

| Remote | Apps | Second brand (Vizio) |
|---|---|---|
| ![](docs/screenshots/remote.png) | ![](docs/screenshots/apps.png) | ![](docs/screenshots/vizio-remote.png) |

## The problem
Consumer TVs expose several unreliable control paths: a Tizen WebSocket that drops if you miss a ping, UPnP, cloud APIs, Home Assistant and IR. Any one of them can be offline at any moment. A remote that picks one path feels broken half the time.

## The design
- **One interface, many transports.** Every path implements `TvTransport` (`supports(cmd)`, `available()`, `send(cmd)`).
- **Ordered failover over a serial queue** (`src/transport.ts`). Commands are strictly ordered. Each command tries transports in priority order, skips ones that are unconfigured, unreachable or don't support that command, and stays queued for retry if every path fails, so a key press is never silently dropped.
- **Verified state, not optimistic state** (`src/volume.ts`). The volume slider updates instantly, then confirms through a readback channel and shows *verified ✓* or *no readback*. In on-device testing, a WebSocket key press changed UPnP volume 23→24 in 696 ms, and that readback is what confirmed it.
- **Device discovery and identification** (`src/tvs.ts`). Parses Samsung Tizen and Vizio SmartCast discovery responses into stable multi-TV profiles (keyed by Wi-Fi MAC or serial) and rejects non-TV devices.
- **Secrets never touch app state.** Pairing tokens and API tokens go to the iOS Keychain (`AfterFirstUnlockThisDeviceOnly`) through the native bridge. Settings hold only non-secret config.

## Native iOS plugin (`ios/App/App/TvNativePlugin.swift`)
The Swift side of the bridge in `src/native.ts`: the Tizen WebSocket on `wss://<tv>:8002`, a self-signed-certificate trust override limited to private-LAN IPv4 TV addresses on the TV ports (every other host keeps default validation), HTTPS to Vizio SmartCast, Bonjour discovery, Keychain storage, Wake-on-LAN, haptics, hardware volume buttons and a BLE bridge client.

## Tests
```bash
npm install
npm test          # Vitest: failover ordering and fallback, volume readback, TV identification
npm run typecheck # strict TypeScript
```

## What's in the full app (private)
Tizen/Vizio/UPnP/SmartThings/Home Assistant/IR/BLE drivers, a per-app playback capability catalog, and an iPhone and Mac UI. Ask me for a walkthrough.

**Stack:** TypeScript (strict) · Vite · Capacitor 7 · Vitest · Swift · Tizen WebSocket API · UPnP · Bonjour/mDNS · Wake-on-LAN

MIT License
