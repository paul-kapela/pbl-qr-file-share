# AGENTS.md

Handoff for coding agents (and humans) working on this repo.

## What this is

A browser app that transfers a file between two devices using **only screens and cameras**. The sender shows a stream of QR codes. The receiver reads them with its camera and answers with its own small QR codes (accept, an ACK for every data frame, result). There is no network transport of file data.

University project (PBL English classes, Warsaw University of Technology).

## Read before changing anything

| File | What it decides |
|---|---|
| `docs/requirements.md` | What the app must do (FR-*, NFR-*, user stories). Section 2 lists settled decisions: don't reopen them without the team |
| `docs/design.md` | How: stack, layer rules, binary frame protocol (§4), transfer flow + timeouts (§5), state machines (§6), milestones (§10) |

If code and docs disagree, ask. Don't silently "fix" either one. When you change the protocol or a decision, update the doc in the same change.

## Current status

- **M0 (one-way speed test) is built**: Send screen loops DATA frames. Receive screen decodes them and measures KB/s and frame loss.
- **M1 (full protocol in simulation) is built**: all frame types with CRC (`src/protocol/frames.ts`), stop-and-wait sender/receiver sessions (`src/session/`), simulated camera link (`src/dev/sim.ts`), lossy-channel tests (`tests/session.test.ts`) and the **Loopback (dev)** page on the home screen.
- **Not built yet**: wiring sessions to the real camera and screen (M2), PWA and deploy (M3). See `docs/design.md` §10.
- **Open question**: stop-and-wait runs at about 2.5–6 KB/s in simulation, below NFR-1. M2 measurements decide whether to batch ACKs (`docs/requirements.md` §8, design §11).
- Real-device M0 measurements decide the default QR profile (`src/m0/profiles.ts`). Check with the team whether they exist before tuning speed.

## Commands

```sh
npm install
npm run dev               # HTTPS dev server on the LAN (self-signed cert), live reload
npm run dev -- --mode http  # plain HTTP, localhost only: use for Playwright/automated browsers
npm test                  # Vitest, pure TS tests in tests/
npm run build             # tsc --noEmit + vite build: run before saying you're done
```

## Layout and layer rules

```
src/protocol/  frame codec, CRC-32, constants   (pure TS, no DOM, no timers)
src/session/   sender/receiver state machines   (pure, time passed in as `now`, SHA-256 computed by the caller)
src/io/        camera, decoder worker, QR rendering, wake lock   (browser APIs live only here)
src/m0/        speed-test helpers (profiles, receiver stats)
src/dev/       simulated camera link + loopback page (dev only)
src/ui/        Preact screens
tests/         Vitest
```

- `protocol/` and `session/` must never import from `io/` or `ui/`, or touch `window`, `document`, `setTimeout`. They are reused by a future CLI (FR-C1) and tested without a browser.
- All transfer logic gets a unit test, with a simulated lossy channel once sessions exist.

## Protocol invariants (see design §4)

- Byte 0: high nibble `0xA` (ours), low nibble protocol version (`PROTOCOL_VERSION` in `src/protocol/constants.ts`). Byte 1: frame type. Bytes 2–5: session ID. Integers are big-endian.
- Every frame carries a CRC-32: DATA after its chunk index, all other frames as a 4-byte trailer. Never drop it: camera frames can mix two QR codes.
- Stop-and-wait: the sender changes the DATA frame only on an ACK whose `dataCrc` matches the shown frame. Don't add a frame-rate timer to the sender.
- A breaking frame-format change bumps `PROTOCOL_VERSION`.
- Every profile's full DATA frame must fit its QR version. `tests/protocol.test.ts` checks this, so keep it passing when editing `profiles.ts`.

## Gotchas

- **Camera needs a secure page.** Phones must use the HTTPS dev server and accept the cert warning. Automated browsers reject the self-signed cert, so use `--mode http` on localhost.
- **The zxing WASM is bundled locally** (`decoder.worker.ts` overrides `locateFile`). Don't remove that: the default loads from a CDN and breaks offline use (NFR-5).
- **The decoder keeps one frame in flight.** Frames that arrive while the worker is busy are dropped on purpose (`src/io/decoder.ts`).
- **QR codes stay black on white** in dark mode too. Cameras need the contrast.
- **The first Vite run may reload the page** once while it optimizes `zxing-wasm`. Automated tests should wait for that reload and retry.
- **Tooling versions are new** (Vite 8, TypeScript 7, Preact 11, Vitest 5). Check the installed package's types in `node_modules` before relying on remembered APIs.

## Conventions

- TypeScript strict, no unused locals/params. Match the existing style: small modules, short doc comments that explain *why*.
- Browser storage (`localStorage`) only for per-device conveniences such as the remembered camera, always inside try/catch.
- No new runtime dependencies without a reason in the PR description. The app must stay client-side only: no backend, no analytics, file bytes never leave the page.
- Commit messages: short imperative summary. Don't add AI attribution trailers.
