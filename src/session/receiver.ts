import { AbortReason, FrameType } from "../protocol/constants";
import { decodeFrame, encodeControl, type InviteFrame } from "../protocol/frames";
import { DEFAULT_TIMINGS, rateAndEta, type Outcome, type Progress, type Timings } from "./common";

export type ReceiverState = "scanning" | "confirming" | "accepting" | "receiving" | "verifying" | "done" | "aborted";

export type Offer = Omit<InviteFrame, "type">;

export interface ReceiverStats {
  /** Valid DATA frames read, including repeats of a chunk we already have. */
  dataRead: number;
  /** DATA frames read again after we already stored that chunk (our ACK was not seen yet). */
  repeats: number;
  /** Frames of ours rejected by their CRC (blur, two QR codes mixed in one camera frame). */
  badCrc: number;
}

/**
 * Receiver side of the stop-and-wait protocol (docs/design.md §5, §6).
 *
 * Every valid DATA frame is answered with an ACK carrying its chunk index and
 * CRC. Once all chunks are in, the caller hashes `assembled()` and passes the
 * digest to `onHashComputed`, which leads to RESULT.
 * Pure: time comes in as `now`, frames come in as bytes.
 */
export class ReceiverSession {
  state: ReceiverState = "scanning";
  /** The invite being confirmed or transferred. */
  offer: Offer | null = null;
  outcome: Outcome | null = null;
  stats: ReceiverStats = { dataRead: 0, repeats: 0, badCrc: 0 };
  /** Set when the other device speaks a different protocol version (FR-C3). */
  versionMismatch = false;

  private readonly t: Timings;
  private frame: Uint8Array | null = null;
  private chunks: (Uint8Array | undefined)[] = [];
  private received = 0;
  private receivedBytes = 0;
  private stateSince = 0;
  private lastData = 0;
  private receiveStart = 0;
  private file: Uint8Array | null = null;
  /** Declined session IDs → when their invite was last seen. */
  private declined = new Map<number, number>();

  constructor(timings: Partial<Timings> = {}) {
    this.t = { ...DEFAULT_TIMINGS, ...timings };
  }

  /** Bytes to draw as a QR, or null for a blank screen. */
  currentFrame(): Uint8Array | null {
    return this.frame;
  }

  progress(now: number): Progress {
    const total = this.offer?.fileSize ?? 0;
    const bytes = this.receivedBytes;
    return {
      chunks: this.received,
      totalChunks: this.offer?.chunkCount ?? 0,
      bytes,
      totalBytes: total,
      ...rateAndEta(bytes, total, now - this.receiveStart),
    };
  }

  /** The verified file, available in the done state after a matching checksum (FR-R7). */
  savedFile(): Uint8Array | null {
    return this.file;
  }

  /** All chunks joined, for hashing while verifying. */
  assembled(): Uint8Array | null {
    if (this.state !== "verifying" || !this.offer) return null;
    const out = new Uint8Array(this.offer.fileSize);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c!, at);
      at += c!.length;
    }
    return out;
  }

  onFrameDecoded(bytes: Uint8Array, now: number): void {
    const r = decodeFrame(bytes);
    if (!r.ok) {
      if (r.error === "bad-version") this.versionMismatch = true;
      if (r.error === "bad-crc") this.stats.badCrc++;
      return;
    }
    const f = r.frame;

    if (f.type === FrameType.Invite) {
      if (this.declined.has(f.sessionId)) this.declined.set(f.sessionId, now);
      else if (this.state === "scanning" && isConsistent(f)) {
        const { type: _, ...offer } = f;
        this.offer = offer;
        this.outcome = null;
        this.state = "confirming";
        this.stateSince = now;
      } else if (this.state === "done" && f.sessionId !== this.offer?.sessionId) {
        this.frame = null; // the sender moved on to a new invite, so it has read our RESULT
      }
      return;
    }

    if (!this.offer || f.sessionId !== this.offer.sessionId) return;
    if (this.state !== "accepting" && this.state !== "receiving" && this.state !== "verifying") return;

    if (f.type === FrameType.Abort) {
      this.toAborted({ kind: "aborted", reason: f.reason, byPeer: true }, now, null);
      return;
    }
    if (f.type !== FrameType.Data || this.state === "verifying") return;

    const { chunkIndex: i, payload } = f;
    if (i >= this.offer.chunkCount || payload.length !== this.expectedLength(i)) return;
    this.stats.dataRead++;
    this.lastData = now;
    if (this.state === "accepting") {
      this.state = "receiving";
      this.stateSince = this.receiveStart = now;
    }
    if (this.chunks[i]) this.stats.repeats++;
    else {
      this.chunks[i] = payload.slice(); // the decoder may reuse its buffer
      this.received++;
      this.receivedBytes += payload.length;
    }
    this.frame = encodeControl({ type: FrameType.Ack, sessionId: f.sessionId, chunkIndex: i, dataCrc: f.crc });
    if (this.received === this.offer.chunkCount) {
      // Keep showing the last ACK while the caller hashes, so the sender leaves this chunk.
      this.state = "verifying";
      this.stateSince = now;
    }
  }

  tick(now: number): void {
    for (const [id, seen] of this.declined) if (now - seen > this.t.declineForgetMs) this.declined.delete(id);
    switch (this.state) {
      case "accepting":
      case "receiving":
        if (now - this.lastData > this.t.timeoutMs) this.abort(AbortReason.Timeout, now);
        break;
      case "done":
        if (now - this.stateSince >= this.t.resultShowMs) this.frame = null;
        break;
      case "aborted":
        if (now - this.stateSince >= this.t.abortShowMs) this.toScanning();
        break;
    }
  }

  accept(now: number): void {
    if (this.state !== "confirming" || !this.offer) return;
    this.state = "accepting";
    this.stateSince = this.lastData = now;
    this.chunks = new Array(this.offer.chunkCount);
    this.received = this.receivedBytes = 0;
    this.frame = encodeControl({ type: FrameType.Accept, sessionId: this.offer.sessionId });
  }

  /** Declining is silent (FR-R2): no QR. The invite is ignored until it has been out of sight for a while. */
  decline(now: number): void {
    if (this.state !== "confirming" || !this.offer) return;
    this.declined.set(this.offer.sessionId, now);
    this.toScanning();
  }

  /** User pressed cancel. Before accepting this is the same as declining. */
  cancel(now: number): void {
    if (this.state === "confirming") this.decline(now);
    else this.abort(AbortReason.Cancelled, now);
  }

  /** Local abort (timeout, cancel, tab hidden, camera lost). Shows ABORT, drops all data (FR-C6). */
  abort(reason: AbortReason, now: number): void {
    if (this.state !== "accepting" && this.state !== "receiving" && this.state !== "verifying") return;
    const frame = encodeControl({ type: FrameType.Abort, sessionId: this.offer!.sessionId, reason });
    this.toAborted({ kind: "aborted", reason, byPeer: false }, now, frame);
  }

  /** Called with SHA-256 of `assembled()`. Shows RESULT; keeps the file only if it matches (US-5). */
  onHashComputed(sha256: Uint8Array, now: number): void {
    if (this.state !== "verifying" || !this.offer) return;
    const ok = equalBytes(sha256, this.offer.sha256);
    this.file = ok ? this.assembled() : null;
    this.chunks = [];
    this.outcome = ok ? { kind: "success" } : { kind: "failed" };
    this.state = "done";
    this.stateSince = now;
    this.frame = encodeControl({ type: FrameType.Result, sessionId: this.offer.sessionId, ok });
  }

  /** Leave the done state (after saving) and wait for the next invite. */
  reset(): void {
    if (this.state === "done" || this.state === "aborted") this.toScanning();
  }

  private expectedLength(i: number): number {
    const { chunkSize, chunkCount, fileSize } = this.offer!;
    return i < chunkCount - 1 ? chunkSize : fileSize - chunkSize * (chunkCount - 1);
  }

  private toAborted(outcome: Outcome, now: number, frame: Uint8Array | null): void {
    this.outcome = outcome;
    this.state = "aborted";
    this.stateSince = now;
    this.frame = frame;
    this.chunks = [];
    this.received = this.receivedBytes = 0;
  }

  private toScanning(): void {
    this.state = "scanning";
    this.offer = null;
    this.frame = null;
    this.chunks = [];
    this.received = this.receivedBytes = 0;
    this.file = null;
  }
}

function isConsistent(f: InviteFrame): boolean {
  return f.fileSize > 0 && f.chunkSize > 0 && f.chunkCount === Math.ceil(f.fileSize / f.chunkSize);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
