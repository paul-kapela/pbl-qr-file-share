import { decodeData, encodeData } from "../protocol/frames";
import { RxStats } from "./rx-stats";
import type { Profile } from "./profiles";
import type { EndpointFrame, EndpointStats, TransferEndpoint } from "../session/endpoint";

export interface M0RunConfig {
  data: Uint8Array;
  profile: Profile;
  fps: number;
  sessionId: number;
}

export class M0SenderEndpoint implements TransferEndpoint {
  readonly role = "sender" as const;
  private readonly chunkCount: number;
  private data: Uint8Array;
  private readonly profile: Profile;
  private readonly fps: number;
  private readonly sessionId: number;
  private index = -1;
  private displayId = 0;
  private lastShown = -Infinity;
  private frame: EndpointFrame = { kind: "placeholder", displayId: 0, label: "Preparing DATA QR…" };

  constructor({ data, profile, fps, sessionId }: M0RunConfig) {
    this.data = data;
    this.profile = profile;
    this.fps = fps;
    this.sessionId = sessionId;
    this.chunkCount = Math.ceil(data.length / profile.chunkSize);
  }

  tick(now: number): void {
    const interval = 1000 / this.fps;
    if (now - this.lastShown < interval - 1) return;
    this.lastShown = now;
    this.index = (this.index + 1) % this.chunkCount;
    const start = this.index * this.profile.chunkSize;
    const bytes = encodeData({
      sessionId: this.sessionId,
      chunkIndex: this.index,
      payload: this.data.subarray(start, start + this.profile.chunkSize),
    });
    this.frame = {
      kind: "qr",
      displayId: ++this.displayId,
      bytes,
      version: this.profile.version,
      ecl: this.profile.ecl,
      label: `DATA ${this.index + 1}/${this.chunkCount}`,
    };
  }

  currentFrame(): EndpointFrame {
    return this.frame;
  }

  onFrameDecoded(_bytes: Uint8Array, _now: number): boolean {
    // M0 has no receiver-to-sender frames. Future SenderSession handles them.
    return false;
  }

  stats(): EndpointStats {
    return {
      role: this.role,
      status: "running",
      detail: { chunk: Math.max(0, this.index + 1), chunks: this.chunkCount, fps: this.fps },
    };
  }

  dispose(): void {
    this.data = new Uint8Array(0);
  }
}

export class M0ReceiverEndpoint implements TransferEndpoint {
  readonly role = "receiver" as const;
  private readonly received = new RxStats();
  private payloadSize = 0;
  private readonly frame: EndpointFrame = {
    kind: "placeholder",
    displayId: 0,
    label: "No outgoing QR in M0 — future ACCEPT, STATUS, and RESULT frames appear here.",
  };

  tick(_now: number): void {}

  currentFrame(): EndpointFrame {
    return this.frame;
  }

  onFrameDecoded(bytes: Uint8Array, now: number): boolean {
    const result = decodeData(bytes);
    if (result.ok) {
      this.payloadSize = Math.max(this.payloadSize, result.frame.payload.length);
      this.received.onData(result.frame.sessionId, result.frame.chunkIndex, result.frame.payload.length, now);
      return true;
    } else if (result.error === "bad-crc") {
      this.received.onBadCrc();
    } else {
      this.received.onForeign();
    }
    return false;
  }

  stats(): EndpointStats {
    return {
      role: this.role,
      status: "waiting",
      detail: {
        uniqueChunks: this.received.uniqueChunks,
        decoded: this.received.decoded,
        repeats: this.received.repeats,
        goodputKBps: Number((this.received.goodputBps / 1024).toFixed(2)),
        lossPercent: Number((this.received.lossRatio * 100).toFixed(1)),
        payloadBytes: this.payloadSize,
        badCrc: this.received.badCrc,
        foreign: this.received.foreign,
        caught: this.received.caught,
        shown: this.received.shown,
      },
    };
  }

  dispose(): void {
    this.reset();
  }

  reset(): void {
    this.received.reset();
    this.payloadSize = 0;
  }
}
