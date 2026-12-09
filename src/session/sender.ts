import { AbortReason, FrameType } from "../protocol/constants";
import { dataFrameCrc, decodeFrame, encodeControl, encodeData } from "../protocol/frames";
import { DEFAULT_TIMINGS, transferProgress, transferSummary, type Outcome, type TransferProgress, type TransferSummary, type Timings } from "./common";
import { MAX_FILE_BYTES } from "./limits";

export interface SenderFile {
  name: string;
  bytes: Uint8Array;
  /** SHA-256 of `bytes`, computed by the caller (WebCrypto is async and lives outside session/). */
  sha256: Uint8Array;
}

export interface SenderOptions extends Partial<Timings> {
  chunkSize: number;
  /** Source of session IDs. Injected so tests are deterministic. */
  randomU32: () => number;
}

export type SenderState = "inviting" | "transmitting" | "awaitResult" | "finished" | "aborted";

export interface SenderStats {
  /** ACKs that advanced the transfer. */
  acks: number;
  /** ACKs for the current chunk whose CRC did not match what we showed. */
  badAcks: number;
  /** Times a DATA frame changed on screen (one per chunk in stop-and-wait). */
  dataShown: number;
}

/**
 * Sender side of the stop-and-wait protocol (docs/design.md §5, §6).
 *
 * Shows INVITE until ACCEPT, then one DATA frame at a time: the frame stays on
 * screen until the receiver shows an ACK for that chunk carrying the same CRC.
 * Pure: time comes in as `now`, frames come in as bytes.
 */
export class SenderSession {
  state: SenderState = "inviting";
  sessionId = 0;
  /** How the last transfer ended. Kept after returning to the invite so the UI can show it. */
  outcome: Outcome | null = null;
  /** Frozen payload accounting for the most recently completed or aborted transfer. */
  summary: TransferSummary | null = null;
  stats: SenderStats = { acks: 0, badAcks: 0, dataShown: 0 };
  /** Set when the other device speaks a different protocol version (FR-C3). */
  versionMismatch = false;

  readonly chunkCount: number;
  private readonly t: Timings;
  private frame: Uint8Array | null = null;
  private frameCrc = 0;
  private next = 0;
  private stateSince = 0;
  private lastProgress = 0;
  private transmitStart: number | null = null;
  private transmitEnd: number | null = null;

  constructor(
    readonly file: SenderFile,
    private readonly opts: SenderOptions,
    now: number,
  ) {
    if (file.bytes.length === 0) throw new Error("Empty files are not sent.");
    if (file.bytes.length > MAX_FILE_BYTES) throw new Error("Files larger than 64 MiB are not supported.");
    if (opts.chunkSize < 1 || opts.chunkSize > 0xffff) throw new Error("chunkSize must fit u16.");
    this.t = { ...DEFAULT_TIMINGS, ...opts };
    this.chunkCount = Math.ceil(file.bytes.length / opts.chunkSize);
    this.invite(now);
  }

  /** Bytes to draw as a QR, or null for a blank screen. */
  currentFrame(): Uint8Array | null {
    return this.frame;
  }

  /** Chunks the receiver has confirmed. */
  get confirmed(): number {
    return this.state === "inviting" ? 0 : this.next;
  }

  progress(now: number): TransferProgress {
    const bytes = Math.min(this.next * this.opts.chunkSize, this.file.bytes.length);
    const active = this.state === "transmitting" || this.state === "awaitResult";
    return transferProgress({
      chunks: active ? this.next : 0,
      totalChunks: this.chunkCount,
      bytes: active ? bytes : 0,
      totalBytes: this.file.bytes.length,
      startedAt: active ? this.transmitStart : null,
      endedAt: active ? this.transmitEnd : null,
      now,
    });
  }

  onFrameDecoded(bytes: Uint8Array, now: number): void {
    const r = decodeFrame(bytes);
    if (!r.ok) {
      if (r.error === "bad-version") this.versionMismatch = true;
      return;
    }
    const f = r.frame;
    if (f.sessionId !== this.sessionId) return;
    switch (this.state) {
      case "inviting":
        if (f.type === FrameType.Accept) {
          this.summary = null;
          this.outcome = null;
          this.stats = { acks: 0, badAcks: 0, dataShown: 0 };
          this.state = "transmitting";
          this.stateSince = this.lastProgress = this.transmitStart = now;
          this.transmitEnd = null;
          this.showChunk(0);
        }
        break;
      case "transmitting":
        if (f.type === FrameType.Ack && f.chunkIndex === this.next) {
          if (f.dataCrc !== this.frameCrc) {
            this.stats.badAcks++;
            break;
          }
          this.stats.acks++;
          this.lastProgress = now;
          if (this.next + 1 < this.chunkCount) this.showChunk(this.next + 1);
          else {
            this.next = this.chunkCount;
            this.transmitEnd = now;
            this.state = "awaitResult";
            this.stateSince = now;
            this.frame = null; // blank screen while the receiver verifies
          }
        } else this.onResultOrAbort(f.type === FrameType.Result || f.type === FrameType.Abort ? f : null, now);
        break;
      case "awaitResult":
        this.onResultOrAbort(f.type === FrameType.Result || f.type === FrameType.Abort ? f : null, now);
        break;
    }
  }

  tick(now: number): void {
    switch (this.state) {
      case "transmitting":
      case "awaitResult":
        if (now - this.lastProgress > this.t.timeoutMs) this.abort(AbortReason.Timeout, now);
        break;
      case "aborted":
        if (now - this.stateSince >= this.t.abortShowMs) this.invite(now);
        break;
      case "finished":
        if (now - this.stateSince >= this.t.finishShowMs) this.invite(now);
        break;
    }
  }

  /** User pressed cancel (FR-S8). In the invite phase there is nothing to tell the receiver. */
  cancel(now: number): void {
    if (this.state === "transmitting" || this.state === "awaitResult") this.abort(AbortReason.Cancelled, now);
  }

  /** Local abort (timeout, cancel, tab hidden, camera lost). Shows ABORT, then a fresh invite. */
  abort(reason: AbortReason, now: number): void {
    if (this.state !== "transmitting" && this.state !== "awaitResult") return;
    this.outcome = { kind: "aborted", reason, byPeer: false };
    this.freezeSummary(this.outcome, now);
    this.state = "aborted";
    this.stateSince = now;
    this.frame = encodeControl({ type: FrameType.Abort, sessionId: this.sessionId, reason });
  }

  private onResultOrAbort(
    f: { type: typeof FrameType.Result; ok: boolean } | { type: typeof FrameType.Abort; reason: AbortReason } | null,
    now: number,
  ): void {
    if (!f) return;
    this.stateSince = now;
    this.frame = null;
      if (f.type === FrameType.Result) {
        this.next = this.chunkCount;
        this.transmitEnd ??= now;
        this.state = "finished";
        this.outcome = f.ok ? { kind: "success" } : { kind: "failed" };
      } else {
        this.state = "aborted";
        this.outcome = { kind: "aborted", reason: f.reason, byPeer: true };
      }
      this.freezeSummary(this.outcome, now);
  }

  private invite(now: number): void {
    // A new session ID per invite, so stale frames from the last transfer are ignored (FR-S7).
    let id = this.opts.randomU32() >>> 0;
    if (id === this.sessionId) id = (id + 1) >>> 0;
    this.sessionId = id;
    this.state = "inviting";
    this.stateSince = now;
    this.next = 0;
    this.transmitStart = null;
    this.transmitEnd = null;
    this.frame = encodeControl({
      type: FrameType.Invite,
      sessionId: id,
      fileSize: this.file.bytes.length,
      chunkSize: this.opts.chunkSize,
      chunkCount: this.chunkCount,
      sha256: this.file.sha256,
      name: this.file.name,
    });
  }

  private showChunk(index: number): void {
    const start = index * this.opts.chunkSize;
    this.next = index;
    this.frame = encodeData({
      sessionId: this.sessionId,
      chunkIndex: index,
      payload: this.file.bytes.subarray(start, start + this.opts.chunkSize),
    });
    this.frameCrc = dataFrameCrc(this.frame);
    this.stats.dataShown++;
  }

  private freezeSummary(outcome: Outcome, now: number): void {
    const bytes = Math.min(this.next * this.opts.chunkSize, this.file.bytes.length);
    const end = this.transmitEnd ?? now;
    this.summary = transferSummary(outcome, transferProgress({
        chunks: this.next,
        totalChunks: this.chunkCount,
        bytes,
        totalBytes: this.file.bytes.length,
        startedAt: this.transmitStart,
        endedAt: end,
        now: end,
      }));
  }
}
