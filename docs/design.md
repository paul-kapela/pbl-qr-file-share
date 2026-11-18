# QR File Transfer: System Design

Status: draft v0.1 (2026-11-18)
Input: `docs/requirements.md` v0.4
Next step: `/sc:implement` starting with Milestone 0 (section 10)

---

## 1. Design summary

- **Static web app**: TypeScript + Vite, served over HTTPS (GitHub Pages), installable as an offline PWA. No backend.
- **Each screen shows one QR at a time.** The sender shows data frames. The receiver shows a small, regularly updated **status QR**.
- **The status QR is the checkpoint and the heartbeat.** The receiver refreshes it every 1 s, a fixed interval (FR-H5). Five refreshes fit inside the 5 s timeout, so a single missed read never aborts the transfer.
- **Selective retransmission** uses a sliding window: the status QR carries a bitmap of received chunks, and the sender resends only the gaps.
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
- `session/` exposes `onFrameDecoded(bytes, now)`, `tick(now)` and `currentFrame()`. The `io/` layer calls these and draws whatever `currentFrame()` returns.
- One loop per device drives everything: `requestAnimationFrame` calls `tick(now)` and redraws the QR when the frame to show changes.

### Folder layout

```
src/
  protocol/   frames.ts  crc32.ts  constants.ts
  session/    sender.ts  receiver.ts  window.ts (bitmap + retransmit queue)
  io/         camera.ts  decoder.worker.ts  qr-render.ts  wakelock.ts  file.ts
  ui/         App.tsx  screens/*.tsx
  dev/        loopback.tsx  (sender + receiver in one page, simulated loss)
tests/        protocol.test.ts  session.test.ts  (lossy channel simulation)
```

---

## 4. Frame protocol

All integers are unsigned big-endian. Every frame starts with:

| Byte(s) | Field |
|---|---|
| 0 | `magic+version`: high nibble `0xA` (marks a frame of ours), low nibble protocol version `1` |
| 1 | `type` |
| 2–5 | `sessionId` (random 32-bit number, new for every invite) |

Frames with an unknown magic, the wrong version (FR-C3: show an error) or a foreign `sessionId` are ignored.

### Frame types

| Type | Name | Shown by | Body after the 6-byte header |
|---|---|---|---|
| 1 | INVITE | sender | `fileSize u32`, `chunkSize u16`, `chunkCount u32`, `sha256 [32]`, `windowSize u16`, `nameLen u8`, `name [nameLen]` (UTF-8, cut to 100 bytes) |
| 2 | ACCEPT | receiver | none |
| 3 | DATA | sender | `chunkIndex u32`, `crc32 u32` (over header + index + payload), `payload [≤ chunkSize]` |
| 4 | STATUS | receiver | `statusSeq u16`, `base u32` (lowest chunk not yet received), `highestSeen u32`, `bitmap [windowSize/8]` (bit *k* = chunk `base+k` received) |
| 5 | RESULT | receiver | `ok u8` (1 = SHA-256 matched) |
| 6 | ABORT | either | `reason u8` (timeout, cancelled, tab hidden, camera lost, checksum failed) |

Sizes with default parameters:
- DATA header is 14 bytes. QR version 25-L holds 1,273 bytes, so the payload is **1,250 bytes** (9 bytes of margin).
- STATUS with `windowSize = 256` is 48 bytes and fits in QR version 4-M (33×33 modules). It is small and easy to read even with a weak front camera.
- INVITE is at most 151 bytes (with a 100-byte name), which fits QR version 9-M.

---

## 5. Transfer flow

```mermaid
sequenceDiagram
  participant S as Sender screen/camera
  participant R as Receiver screen/camera
  S->>R: INVITE (shown until accepted, never times out)
  Note over R: User sees name + size, taps Accept<br/>(Decline = stay silent)
  R->>S: ACCEPT (shown until first DATA arrives)
  loop every display tick (~10 fps)
    S->>R: DATA[i]
  end
  loop every 1 s (fixed checkpoint)
    R->>S: STATUS(seq++, base, highestSeen, bitmap)
    Note over S: Queue gaps for resend
  end
  Note over R: All chunks in, check SHA-256
  R->>S: RESULT(ok)
  Note over S: New sessionId, back to INVITE
```

### Retransmission (FR-S5)

The sender keeps, for each chunk: confirmed or not, and when it was last shown.

Each display tick picks the next chunk in this order:
1. **Gaps**: chunks with `base ≤ i < highestSeen` whose bit is 0 in the latest STATUS, and that were not shown in the last 2 s (the **holdoff**, so chunks still in flight are not resent twice).
2. **New chunks**: the next unsent chunk, if it is below `base + windowSize`.
3. **Tail repeat**: if nothing else is eligible (end of file, or window full), cycle through unconfirmed chunks at or above `highestSeen`. Without this, a lost final frame would stall the transfer.

`highestSeen` is what stops the sender from treating chunks the receiver simply hasn't seen yet (they were shown after its last STATUS) as lost.

### Timeouts (FR-H1 to FR-H5)

| Who | Timer starts | Resets on | On expiry |
|---|---|---|---|
| Receiver | showing ACCEPT | any valid DATA frame | ABORT "lost sight of sender" |
| Sender | first DATA shown | STATUS with a new `statusSeq` | ABORT "lost sight of receiver" |
| Sender | all chunks confirmed | RESULT | ABORT |
| Both | — | tab hidden / camera track ended (FR-C5) | immediate ABORT |

The aborting side shows ABORT for 2 s and then returns to its start screen (sender: new INVITE, receiver: scanning). The other side either reads ABORT or hits its own 5 s timeout. The receiver drops all chunks on abort (FR-C6).

### Completion

- The receiver sees every chunk, joins them, hashes with SHA-256, and compares with the INVITE hash.
- It shows RESULT(ok=1) and offers a download (FR-R7), or RESULT(ok=0) with a failure message and no file (US-5).
- The sender reads RESULT, shows success or failure, then makes a new `sessionId` and INVITE for the same file (FR-S7).
- The receiver keeps showing RESULT until it sees an INVITE with a different session, or for 5 s, then goes back to scanning.

---

## 6. State machines

```mermaid
stateDiagram-v2
  direction LR
  state Sender {
    [*] --> NoFile
    NoFile --> Inviting: file picked
    Inviting --> Transmitting: ACCEPT read
    Transmitting --> AwaitResult: all chunks confirmed
    AwaitResult --> Finished: RESULT read
    Transmitting --> Aborted: timeout / cancel / hidden
    AwaitResult --> Aborted: timeout
    Finished --> Inviting: new sessionId
    Aborted --> Inviting: after 2 s
  }
```

```mermaid
stateDiagram-v2
  direction LR
  state Receiver {
    [*] --> Scanning
    Scanning --> Confirming: INVITE read
    Confirming --> Scanning: Decline
    Confirming --> Accepting: Accept
    Accepting --> Receiving: first DATA read
    Receiving --> Verifying: all chunks in
    Verifying --> Done: hash ok / mismatch
    Accepting --> Aborted: timeout
    Receiving --> Aborted: timeout / cancel / hidden / ABORT read
    Done --> Scanning: new INVITE or 5 s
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

Rule of thumb for display rate: each QR must stay on screen for at least 2 camera frames. A 30 fps camera therefore allows ≤ 15 data fps. The default is **10 fps**.

---

## 8. QR display

- Canvas, nearest-neighbour scaling, integer pixels per module, 4-module quiet zone, black on pure white. White stays white in dark mode too.
- The QR fills the largest square that fits. A small camera preview and progress sit beside or below it.
- Data frame parameters travel in the INVITE (`chunkSize`) and come from a **profile** the sender picks:

| Profile | QR version / EC | Payload | Raw rate at 10 fps | Target pairing |
|---|---|---|---|---|
| Fast | 25-L | 1,250 B | 12.5 KB/s | laptop ↔ laptop, laptop → phone |
| Balanced (default) | 20-L | 835 B | 8.4 KB/s | phone → laptop |
| Robust | 15-M | 390 B | 3.9 KB/s | phone ↔ phone, poor lighting |

These numbers are estimates. **Milestone 0 measures the real values** and resets the defaults. Meeting NFR-1 (≥ 10 KB/s) needs the Fast profile with under ~20% frame loss.

---

## 9. Requirements coverage

| Requirement | Covered by |
|---|---|
| FR-S1–S8, FR-R1–R8 | §5 flow, §6 state machines, UI screens |
| FR-H1–H5 | §5 timeouts: 1 s STATUS, 5 s timeout |
| FR-C1 | `protocol/` + `session/` are DOM-free and documented in §4 |
| FR-C2, FR-C7 | §7 |
| FR-C3 | header version nibble |
| FR-C4, FR-C5 | Wake Lock, `visibilitychange`, `track.onended` |
| FR-C6 | receiver clears its chunk store on abort |
| NFR-1/2 | §8 profiles, validated in Milestone 0 |
| NFR-3 | CRC-32 per frame + SHA-256 per file. Mismatch means no file is saved |
| NFR-5 | static site + service worker. File bytes never leave the page |

---

## 10. Milestones

| # | Goal | Contents | Exit check |
|---|---|---|---|
| **M0** | Prove throughput (biggest risk) | `protocol/frames` (DATA only), QR renderer, camera + decoder worker, a page that loops a test file one way and counts unique chunks decoded | Measured KB/s and frame-loss % per profile for laptop → phone and phone → laptop |
| M1 | Full protocol in simulation | Sender/receiver state machines, retransmission, timeouts, Vitest lossy-channel tests, `dev/loopback` page | 10 MB transfers succeed in tests at 30% simulated loss. Timeout tests pass |
| M2 | Real two-device transfer | Wire sessions to camera + display. Handshake, STATUS, RESULT, ABORT | US-1 to US-6 pass manually on laptop ↔ phone |
| M3 | Hardening + PWA | Wake lock, visibility abort, camera picker, profiles in settings, offline service worker, GitHub Pages deploy | Full requirements checklist. Phone ↔ phone measured |

---

## 11. Design risks and fallbacks

| Risk | Fallback |
|---|---|
| Front camera can't decode version 25 at 10 fps | Use Balanced/Robust profiles. Optionally raise display size hints ("move closer") |
| Status QR is read too rarely while the sender's screen is busy | STATUS is tiny (version 4). If reads still fail, raise the timeout in settings (FR-H3 allows it) |
| `zxing-wasm` too slow on older phones | Crop the decode area to the centre 70% of the frame, or lower the capture resolution to 960×540 |
| iOS Safari pauses the camera on screen dimming | Wake Lock (FR-C4). Show a warning when Wake Lock is refused |
| Screen refresh tearing mixes two QR codes in one camera frame | CRC-32 rejects the mixed frame. Showing each QR for ≥ 2 camera frames keeps the loss small |
