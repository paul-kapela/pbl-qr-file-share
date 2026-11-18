# QR File Transfer: Requirements Specification

Status: draft v0.4 (2026-11-18), output of the brainstorm session
Next step: `/sc:design` for architecture and protocol design

## 1. Goal

Transfer a file between two devices using **only screens and cameras**: no network, Bluetooth, cables, or shared accounts. Data travels as a sequence of QR codes. A reverse QR channel carries the handshake, checkpoints, and heartbeats.

## 2. Decisions made

| Topic | Decision |
|---|---|
| Clients | **Web app only in v1** (browser, client-side). CLI deferred to a later version |
| Device pairings in v1 | Laptop ↔ phone, laptop ↔ laptop, phone ↔ phone |
| Target file size | General use, up to about 10 MB |
| Error recovery | Selective retransmission: only missing or corrupt chunks are resent |
| Security | Integrity only (checksums). No encryption or authentication in v1 |
| Heartbeat timeout | 5 s, one value for every phase after acceptance |
| Checkpoints | Fixed interval |
| Declining | Silent: no QR is sent to the sender |
| Channel model | Bidirectional: both devices need a display and a camera facing each other |

## 3. Transfer lifecycle (user-visible)

1. **Idle / Invite**: the sender picks a file and shows an **invitation QR** (file name, size, checksum, session ID).
2. **Accept**: the receiver scans the invite, shows the file details, and the user confirms. The receiver then shows an **acceptance QR**.
3. **Transmit**: the sender detects the acceptance QR and starts showing data QR frames.
2. **Checkpoint**: at intervals the receiver shows a **status QR** (what arrived, what is missing). The sender resends the missing chunks and continues. Checkpoints also act as **heartbeats**.
5. **Finish**: the receiver verifies the **whole-file checksum** and shows a success or failure QR.
6. **Reset**: the sender goes back to showing the invitation QR for the same file.
7. **Abort**: if no valid receiver QR arrives within the timeout, both sides abort and say why.

## 4. Functional requirements

### Sender
- **FR-S1** User selects a single file (file picker or drag-and-drop).
- **FR-S2** App shows an invitation QR containing at least: protocol version, session ID, file name, file size, total chunk count, final checksum.
- **FR-S3** App watches the camera for an acceptance QR that matches the session ID. QR codes from other sessions are ignored.
- **FR-S4** App shows data frames in sequence. Each frame can be identified (session + chunk index) and checked on its own (per-chunk checksum).
- **FR-S5** On a checkpoint, app resends only the chunks the receiver reported as missing or corrupt.
- **FR-S6** App shows progress: chunks confirmed, percentage, speed, estimated time remaining.
- **FR-S7** After success or abort, app returns to the invitation QR (FR-S2) without the user reselecting the file.
- **FR-S8** User can cancel at any time.

### Receiver
- **FR-R1** App reads QR codes continuously from the camera.
- **FR-R2** On reading an invite, app shows file name and size and asks the user to accept or decline. Declining shows no QR. The receiver just stops replying.
- **FR-R3** On accept, app shows an acceptance QR bound to the session ID.
- **FR-R4** App stores received chunks, discards duplicates, and rejects chunks that fail their checksum.
- **FR-R5** At each checkpoint, app shows a status QR listing missing or corrupt chunks (or "all good so far").
- **FR-R6** At the end, app verifies the whole-file checksum and shows the result, both on screen and as a QR for the sender.
- **FR-R7** On success, the user can save the file (browser download).
- **FR-R8** App shows progress that matches the sender's view.

### Heartbeat and abort
- **FR-H1** If the sender receives no valid status QR within the **heartbeat timeout**, it aborts.
- **FR-H2** If the receiver sees no valid data frame within the timeout, it aborts.
- **FR-H3** The timeout is 5 s by default and the user can change it. It runs from acceptance to the end of the transfer. The invite QR never times out (US-1).
- **FR-H4** The abort message states the reason in plain words, e.g. "Lost sight of the receiver for 5 s".
- **FR-H5** Checkpoints happen at a fixed interval. The interval must leave room for a full camera round-trip inside the 5 s timeout, so one missed checkpoint QR does not abort the transfer.

### Shared
- **FR-C1** The protocol is client-independent (documented, not tied to the web UI), so a future CLI can pair with the web app.
- **FR-C2** Each side shows a camera preview with a "QR detected" indicator to help with aiming.
- **FR-C3** Protocol version goes in the invite. A version mismatch gives a clear error, not a silent failure.
- **FR-C4** The screen must not dim or lock during a transfer (a 10 MB transfer runs up to about 20 min, longer than typical phone sleep timers).
- **FR-C5** If the tab goes to the background or camera access is lost, the transfer aborts with that reason shown, instead of waiting for the heartbeat timeout.
- **FR-C6** After an abort, the receiver discards all partial data. Nothing is saved (no resume in v1).
- **FR-C7** On devices with more than one camera, the user can pick which camera to use.

## 5. Non-functional requirements

| ID | Requirement | Target (to validate in prototype) |
|---|---|---|
| NFR-1 | Effective throughput, laptop ↔ laptop and laptop ↔ phone | ≥ 10 KB/s, so a 10 MB file finishes in ≤ 20 min |
| NFR-2 | Effective throughput, phone ↔ phone | ≥ 10 KB/s, same as NFR-1 (stretch goal: small screens and front cameras make this the hardest pairing) |
| NFR-3 | Integrity | Saved file is bit-identical, or the transfer fails explicitly. Never silently corrupt |
| NFR-4 | Robustness | Survives motion blur, glare, brief occlusion (< timeout) without restarting |
| NFR-5 | Web app is client-side only | No file data leaves the device. Works offline once loaded. Served over HTTPS (browsers allow camera access only on secure pages) |
| NFR-6 | Browser support | Current Chrome, Safari (iOS + macOS), Firefox, Edge with camera access |
| NFR-7 | Usability | First transfer possible without reading docs. Aiming feedback is always visible |
| NFR-8 | Max file size | Up to 10 MB is guaranteed. Larger files allowed but not optimized |

## 6. User stories and acceptance criteria

**US-1: Send a file**
As a sender, I pick a file and see an invite QR, so a nearby device can receive it.
- AC: Invite QR appears within 2 s of picking a file of 10 MB or less.
- AC: Invite stays on screen until a matching acceptance QR is seen.

**US-2: Accept a transfer**
As a receiver, I scan the invite and decide whether to accept, so I never receive files I did not agree to.
- AC: File name and size are shown before accepting.
- AC: Declining shows nothing to the sender, so the sender stays on the invite.

**US-3: Recover from glitches**
As a user, I want missed frames resent automatically, so a blurry second does not restart the transfer.
- AC: Covering the camera for less than the timeout pauses the transfer, and it then resumes and completes.
- AC: Only missing chunks are resent (visible in a debug or stats view).

**US-4: Know when it failed**
As a user, I want a clear abort when the other device is turned away, so I am not left waiting.
- AC: Turning the receiver away for longer than the timeout aborts both sides with a reason shown.
- AC: Sender is back on the invite QR after the abort.

**US-5: Trust the result**
As a receiver, I want the final file verified, so I know it is identical to the original.
- AC: Checksum match leads to save. Mismatch leads to an explicit failure and no saved file.

**US-6: Mix devices**
As a user with a laptop and a phone, I want the web app on both to work together.
- AC: Laptop browser ↔ phone browser transfer completes with identical output, in both directions.

## 7. Out of scope for v1

- Encryption and authentication of the sender
- Multiple files or folders in one session (zip first as a workaround)
- Resuming a transfer after an abort
- One-way mode with no return channel (e.g. fountain codes)
- Network fallback of any kind
- CLI client (planned for a later version, using the same protocol)

## 8. Open questions

None at the moment. Resolved in v0.3: heartbeat timeout (5 s), checkpoint interval (fixed), declining (silent), phone ↔ phone target (≥ 10 KB/s). Course constraints do not limit scope.

## 9. Key risks (feasibility)

- **Physical alignment:** both devices must see each other's screens at the same time. Laptop ↔ laptop and phone ↔ phone are the hardest to set up.
- **Throughput:** realistic QR payload is about 1–2 KB per frame at 5–15 fps. 10 MB is near the comfortable upper limit.
- **Round-trip cost:** each checkpoint needs a camera round-trip (about 0.5–2 s). Checkpointing too often caps throughput.
- **5 s timeout is tight:** with a fixed interval, one or two missed checkpoint QRs in a row can abort a healthy transfer. Measure this in the prototype.
- **Phone ↔ phone at 10 KB/s** may not be reachable. Measure early.
- **Phones must use the front camera:** it is the only camera on the same side as the screen, and it usually has lower resolution and fixed focus.
- **Browser camera quirks:** iOS Safari autofocus, exposure, and frame-rate limits may restrict phone performance.
