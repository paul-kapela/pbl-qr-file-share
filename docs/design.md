# QR File Transfer: System Design

Status: draft v0.2 (2026-12-09): stop-and-wait with per-frame ACK, CRC on every frame
Input: `docs/requirements.md` v0.5
Next step: `/sc:implement` starting with Milestone 0 (section 10)

---

## 1. Design summary

- **Static web app**: TypeScript + Vite, served over HTTPS (GitHub Pages), installable as an offline PWA. No backend.
- **Each screen shows one QR at a time.** The sender shows data frames. The receiver shows a small **ACK QR**.
- **Stop-and-wait, not a fixed frame rate.** The sender keeps one DATA frame on screen until the receiver shows an ACK for that chunk. The ACK carries the chunk's CRC, so the sender can check the receiver got exactly what was shown. Only then does the sender move to the next chunk.
- **Every ACK is a checkpoint and a heartbeat** (FR-H5). A missed chunk is simply never acknowledged, so it stays on screen: retransmission is selective by construction.
- **Every frame carries a CRC-32**, so a camera frame that mixes two QR codes can never be read as a valid frame of either kind.
- **Protocol code is pure TypeScript with no DOM**, so a future CLI can reuse it (FR-C1).

---

## 2. Tech stack

| Concern | Choice | Why |
|---|---|---|
| Language / build | TypeScript, Vite | Fast dev server with HTTPS, simple static output |
| UI | Preact (React-compatible API, ~4 KB) | About 6 screens. No need for a heavy framework |
| QR encoding | `qrcode` (node-qrcode), byte mode, drawn to `<canvas>` | Supports raw binary segments and a fixed version / error-correction level |
| QR decoding | `zxing-wasm` (ZXing-C++ in WebAssembly) in a Web Worker | Fast, robust, returns raw bytes. Works in every target browser (the native `BarcodeDetector` is missing on iOS and desktop Firefox) |
| Checksums | CRC-32 per frame (own ~20-line implementation), SHA-256 per file (WebCrypto `crypto.subtle`) | CRC is cheap per frame. WebCrypto is built in (needs HTTPS, which we have) |
| Screen awake | Screen Wake Lock API | FR-C4. Supported in current Chrome, Safari 16.4+, Firefox 126+ |
| Offline | `vite-plugin-pwa` (service worker) | NFR-5 |
| Tests | Vitest | Protocol and state machines are pure, so they are tested without a browser |

Fallback if `zxing-wasm` mangles binary payloads on some browser: switch frames to **Base45 text in QR alphanumeric mode**. That costs about 3% capacity and is decoded as plain text everywhere.

---

## 3. Architecture

```mermaid
flowchart LR
  subgraph UI["ui/ (Preact screens)"]
    S[Sender screens]
    R[Receiver screens]
  end
  subgraph Session["session/ (pure state machines)"]
    SS[SenderSession]
    RS[ReceiverSession]
  end
  subgraph Protocol["protocol/ (pure, no DOM)"]
    C[Frame codec]
    CRC[CRC-32]
  end
  subgraph IO["io/ (browser APIs)"]
    CAM[Camera + frame grabber]
    W[Decoder worker<br/>zxing-wasm]
    QR[QR renderer<br/>canvas]
    WL[Wake lock + visibility]
    H[SHA-256 / file read / download]
  end
  S --> SS
  R --> RS
  SS --> C
  RS --> C
  CAM --> W --> C
  SS -->|frame to show| QR
  RS -->|frame to show| QR
  WL -->|abort events| SS
  WL -->|abort events| RS
```

Rules between layers:
- `protocol/` and `session/` never touch the DOM, timers or the camera. Time is passed in as `now`, and frames come in as `Uint8Array`. All transfer logic is unit-tested with a simulated lossy channel.
- `session/` exposes `onFrameDecoded(bytes, now)`, `tick(now)` and `currentFrame()` (bytes, or `null` for a blank screen). The `io/` layer calls these and draws whatever `currentFrame()` returns.
- SHA-256 (WebCrypto, async) is computed outside `session/`: the sender session gets the file hash in its constructor; the receiver session exposes `assembled()` while verifying and takes the digest through `onHashComputed(hash, now)`.
- One loop per device drives everything: `requestAnimationFrame` calls `tick(now)` and redraws the QR when the frame to show changes.

### Folder layout

```
src/
  protocol/   frames.ts  crc32.ts  constants.ts
  session/    sender.ts  receiver.ts  common.ts  limits.ts
  io/         camera.ts  decoder.worker.ts  pixel-decoder.ts  qr-render.ts  qr-spec.ts  wakelock.ts
  ui/         App.tsx  SenderTest.tsx  ReceiverTest.tsx  SessionQr.tsx  TransferStats.tsx  useCameraLink.ts
  dev/        sim.ts  link-impairment.ts  loopback/ (in-memory QR rendering and decoder transport)
 tests/        protocol.test.ts  session.test.ts  loopback-m1.test.ts  link-impairment.test.ts
```

---

## 4. Frame protocol

All integers are unsigned big-endian. Every frame starts with:

| Byte(s) | Field |
|---|---|
| 0 | `magic+version`: high nibble `0xA` (marks a frame of ours), low nibble protocol version `1` |
| 1 | `type` |
| 2–5 | `sessionId` (random 32-bit number, new for every invite) |

Frames with an unknown magic, the wrong version (FR-C3: show an error), a bad CRC or a foreign `sessionId` are ignored.

**Every frame is protected by a CRC-32** (IEEE, as in zip). DATA keeps its CRC right after the chunk index (below). All other frames end with a 4-byte `crc32` trailer over every byte before it. QR codes have their own error correction, but a camera frame taken while the screen switches can mix two codes; the CRC makes sure such a read is rejected, not misread.

### Frame types

| Type | Name | Shown by | Body after the 6-byte header |
|---|---|---|---|
| 1 | INVITE | sender | `fileSize u32`, `chunkSize u16`, `chunkCount u32`, `sha256 [32]`, `nameLen u8`, `name [nameLen]` (UTF-8, cut to 100 bytes on a character boundary), `crc32 u32` |
| 2 | ACCEPT | receiver | `crc32 u32` |
| 3 | DATA | sender | `chunkIndex u32`, `crc32 u32` (over header + index + payload), `payload [≤ chunkSize]` |
| 4 | ACK | receiver | `chunkIndex u32`, `dataCrc u32` (the `crc32` field of the DATA frame it read), `crc32 u32` |
| 5 | RESULT | receiver | `ok u8` (1 = SHA-256 matched), `crc32 u32` |
| 6 | ABORT | either | `reason u8` (1 timeout, 2 cancelled, 3 tab hidden, 4 camera lost, 5 checksum failed), `crc32 u32` |

Sizes with default parameters:
- DATA header is 14 bytes. QR version 25-L holds 1,273 bytes, so the payload is **1,250 bytes** (9 bytes of margin).
- ACK is 18 bytes; ACCEPT, RESULT and ABORT are at most 11 bytes. All fit in QR version 2-M (25×25 modules), which is easy to read even with a weak front camera.
- INVITE is at most 153 bytes (with a 100-byte name), which fits QR version 9-M.
- Control frames are drawn at the smallest QR version that fits, error correction M.

---

## 5. Transfer flow

```mermaid
sequenceDiagram
  participant S as Sender screen/camera
  participant R as Receiver screen/camera
  S->>R: INVITE (shown until accepted, never times out)
  Note over R: User sees name + size, taps Accept<br/>(Decline = stay silent)
  R->>S: ACCEPT (shown until the first DATA arrives)
  loop for each chunk i
    S->>R: DATA[i] (stays on screen)
    R->>S: ACK(i, crc of DATA[i])
    Note over S: CRC matches → show DATA[i+1]
  end
  Note over S: Last chunk acknowledged → blank screen
  Note over R: All chunks in, check SHA-256
  R->>S: RESULT(ok)
  Note over S: New sessionId, back to INVITE
```

### Stop-and-wait (FR-S4, FR-S5)

- The sender shows `DATA[i]` and keeps it on screen. There is no fixed frame rate: the next frame appears as soon as the receiver confirms the current one.
- The receiver answers every valid DATA frame with `ACK(i, dataCrc)`, including a chunk it already has (its earlier ACK may not have been read yet). A DATA frame that fails its CRC gets no ACK.
- The sender moves to `DATA[i+1]` only on an ACK for chunk `i` whose `dataCrc` equals the CRC of the frame it showed. An ACK for an older chunk is ignored; an ACK with a wrong CRC is counted and ignored. So a chunk is never skipped, and only unconfirmed chunks are ever shown again.
- After the last ACK the sender shows a blank screen and waits for RESULT. If the receiver verifies before its last ACK was read, RESULT also completes the sender's last chunk.

Throughput is one chunk per round trip (screen → camera → decode, both ways), not one chunk per display frame. See §11.

### Timeouts (FR-H1 to FR-H5)

| Who | Timer starts | Resets on | On expiry |
|---|---|---|---|
| Receiver | showing ACCEPT | any valid DATA frame of the session | ABORT "lost sight of sender" |
| Sender | ACCEPT read | an ACK that confirms the current chunk (an old ACK still on screen does not count) | ABORT "lost sight of receiver" |
| Sender | last chunk confirmed | RESULT | ABORT |
| Both | — | tab hidden / camera track ended (FR-C5) | immediate ABORT |

The aborting side shows ABORT for 2 s and then returns to its start screen (sender: new INVITE, receiver: scanning). The other side either reads ABORT or hits its own 5 s timeout. The receiver drops all chunks on abort (FR-C6).

### Declining (FR-R2)

Declining shows nothing. The receiver remembers the declined `sessionId` so the same invite, still on the sender's screen, does not pop up again. Once that invite has been out of the camera's sight for **3 s**, it is forgotten, so the user can point the camera at it again and pair after all.

### Completion

- The receiver sees every chunk, joins them, hashes with SHA-256, and compares with the INVITE hash.
- It shows RESULT(ok=1) and offers a download (FR-R7), or RESULT(ok=0) with a failure message and no file (US-5).
- The sender reads RESULT, shows success or failure for 2 s, then makes a new `sessionId` and INVITE for the same file (FR-S7).
- The receiver shows RESULT until it sees an INVITE with a different session, or for 5 s. It stays on the result screen (with the download) until the user starts a new receive.

### Transfer statistics

- Progress counts **unique payload bytes only**. QR framing, ACK/control bytes, duplicate DATA frames, and SHA-256 verification time are excluded from goodput.
- Sender timing starts when ACCEPT is decoded and ends on the final matching ACK (or RESULT if it completes that final chunk). Receiver timing starts when the user accepts and ends when the final unique DATA chunk is stored.
- `averageBps = uniquePayloadBytes × 1000 / elapsedMs`. ETA is based on that average and disappears once the payload is complete.
- The terminal payload duration and average are frozen in an in-memory summary for successful, failed, and aborted transfers. Receiver aborts still discard partial file bytes; the summary retains only counts and timings.
- Session diagnostics reset when a new transfer is accepted. Sender and receiver report comparable local values, though the receiver may be one chunk ahead while its ACK is still unread.
- Development Loopback delegates these values to the same sessions. Its Manual stepping mode labels timing as simulated: one step advances the logical clock by 33 ms.

---

## 6. State machines

```mermaid
stateDiagram-v2
  direction LR
  state Sender {
    [*] --> NoFile
    NoFile --> Inviting: file picked
    Inviting --> Transmitting: ACCEPT read
    Transmitting --> Transmitting: ACK(i, crc) matches → DATA[i+1]
    Transmitting --> AwaitResult: last chunk confirmed
    Transmitting --> Finished: RESULT read
    AwaitResult --> Finished: RESULT read
    Transmitting --> Aborted: timeout / cancel / hidden / ABORT read
    AwaitResult --> Aborted: timeout / ABORT read
    Finished --> Inviting: after 2 s, new sessionId
    Aborted --> Inviting: after 2 s
  }
```

```mermaid
stateDiagram-v2
  direction LR
  state Receiver {
    [*] --> Scanning
    Scanning --> Confirming: INVITE read
    Confirming --> Scanning: Decline (invite ignored until out of sight 3 s)
    Confirming --> Accepting: Accept
    Accepting --> Receiving: first DATA read
    Receiving --> Receiving: DATA[i] → show ACK(i)
    Receiving --> Verifying: all chunks in
    Verifying --> Done: hash ok / mismatch
    Accepting --> Aborted: timeout / ABORT read
    Receiving --> Aborted: timeout / cancel / hidden / ABORT read
    Done --> Scanning: user starts a new receive
    Aborted --> Scanning: after 2 s
  }
```

---

## 7. Camera and decoding pipeline

1. `getUserMedia({ video: { facingMode: "user", width: 1280, height: 720 } })`. Phones need the front camera (it's on the same side as the screen). FR-C7: a picker lists `enumerateDevices()` cameras and remembers the choice in `localStorage`.
2. On each new video frame (`requestVideoFrameCallback`, falling back to `requestAnimationFrame`), draw the frame to an `OffscreenCanvas` and send its `ImageData` to the decoder worker as a transferable.
3. **Back-pressure**: at most one frame is in the worker at a time. Newer frames are dropped while it is busy, so decoding never builds up delay.
4. The worker returns `Uint8Array` bytes or nothing. The main thread passes the bytes to the active session.
5. The preview shows a green outline when a frame of ours decoded in the last 500 ms (FR-C2).

With stop-and-wait each DATA frame stays on screen until it is acknowledged, so there is no display rate to tune. The camera rate and the decode time set the round trip, and the round trip sets the speed.

---

## 8. QR display

- Canvas, nearest-neighbour scaling, integer pixels per module, 4-module quiet zone, black on pure white. White stays white in dark mode too.
- The QR fills the largest square that fits. A small camera preview and progress sit beside or below it.
- Data frame parameters travel in the INVITE (`chunkSize`) and come from a **profile** the sender picks:

| Profile | QR version / EC | Payload | Rate at a 250 ms round trip | Target pairing |
|---|---|---|---|---|
| Fast | 25-L | 1,250 B | 4.9 KB/s | laptop ↔ laptop, laptop → phone |
| Balanced (default) | 20-L | 835 B | 3.3 KB/s | phone → laptop |
| Robust | 15-M | 390 B | 1.5 KB/s | phone ↔ phone, poor lighting |

These numbers are estimates. **Milestone 0 measures the real decode rates** and the M1 simulation (`src/dev/sim.ts`) gives about 4.5 KB/s for Fast at 120 ms screen → camera delay each way, and about 6 KB/s at 60 ms. Stop-and-wait does not reach NFR-1 (≥ 10 KB/s) on its own; see §11.

The development-only Loopback page can inject camera imperfections independently in both directions. **Camera frames lost** defaults to 20% (a capture is skipped before ZXing); **Camera frames damaged** defaults to 2% (one bit is flipped after ZXing decodes bytes, so normal frame CRC validation rejects it). Both controls apply live to later captures and are reported separately from ZXing misses and worker busy drops.

---

## 9. Requirements coverage

| Requirement | Covered by |
|---|---|
| FR-S1–S8, FR-R1–R8 | §5 flow, §6 state machines, UI screens |
| FR-H1–H5 | §5 timeouts: every ACK is a heartbeat, 5 s timeout |
| FR-C1 | `protocol/` + `session/` are DOM-free and documented in §4 |
| FR-C2, FR-C7 | §7 |
| FR-C3 | header version nibble |
| FR-C4, FR-C5 | Wake Lock, `visibilitychange`, `track.onended` |
| FR-C6 | receiver clears its chunk store on abort |
| NFR-1/2 | §8 profiles, validated in Milestone 0 |
| NFR-3 | CRC-32 on every frame, ACK echoes the DATA CRC, SHA-256 per file. Mismatch means no file is saved |
| NFR-5 | static site + service worker. File bytes never leave the page |

---

## 10. Milestones

| # | Goal | Contents | Exit check |
|---|---|---|---|
| **M0** | Prove throughput (biggest risk) | `protocol/frames` (DATA only), QR renderer, camera + decoder worker, a page that loops a test file one way and counts unique chunks decoded | Measured KB/s and frame-loss % per profile for laptop → phone and phone → laptop |
| M1 | Full protocol in simulation | All frame types with CRC, stop-and-wait sender/receiver state machines, timeouts, Vitest lossy-channel tests, `dev/loopback` page | 10 MB transfers succeed in tests at 30% simulated loss. Timeout tests pass |
| M2 | Real two-device transfer | Wire sessions to camera + display. Handshake, ACK, RESULT, ABORT | Implemented; pending manual US-1 to US-6 validation on laptop ↔ phone |
| M3 | Hardening + PWA | Wake lock, visibility abort, camera picker, profiles in settings, offline service worker, GitHub Pages deploy | Full requirements checklist. Phone ↔ phone measured |

---

## 11. Design risks and fallbacks

| Risk | Fallback |
|---|---|
| Front camera can't decode version 25 reliably | Use Balanced/Robust profiles. Optionally raise display size hints ("move closer") |
| Stop-and-wait caps speed at one chunk per round trip (about 2.5–6 KB/s in simulation), below NFR-1 | Measure the real round trip in M2. If it is too slow: let one ACK confirm a run of chunks (sender shows N chunks, receiver ACKs the highest contiguous one), or go back to a window with a bitmap STATUS |
| ACK QR is read too rarely while the sender's screen is busy | ACK is tiny (version 2). If reads still fail, raise the timeout in settings (FR-H3 allows it) |
| `zxing-wasm` too slow on older phones | Crop the decode area to the centre 70% of the frame, or lower the capture resolution to 960×540 |
| iOS Safari pauses the camera on screen dimming | Wake Lock (FR-C4). Show a warning when Wake Lock is refused |
| Screen refresh tearing mixes two QR codes in one camera frame | CRC-32 on every frame rejects the mixed read. With stop-and-wait the frame stays on screen, so the next camera frame reads it cleanly |
