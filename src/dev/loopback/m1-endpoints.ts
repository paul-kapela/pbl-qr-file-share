import { FrameType } from "../../protocol/constants";
import { decodeHeader } from "../../protocol/frames";
import { qrSpecForFrame } from "../../io/qr-spec";
import type { Profile } from "../../m0/profiles";
import { ReceiverSession } from "../../session/receiver";
import { SenderSession, type SenderFile } from "../../session/sender";
import type { EndpointFrame, EndpointStats, TransferEndpoint } from "../../session/endpoint";

const randomU32 = () => crypto.getRandomValues(new Uint32Array(1))[0];

function label(bytes: Uint8Array | null): string {
  if (!bytes) return "Blank display";
  switch (bytes[1]) {
    case FrameType.Invite: return "Invitation";
    case FrameType.Accept: return "Accept";
    case FrameType.Data: return "DATA";
    case FrameType.Ack: return "ACK";
    case FrameType.Result: return "Result";
    case FrameType.Abort: return "Stopped";
    default: return "Unknown frame";
  }
}

abstract class M1Endpoint implements TransferEndpoint {
  abstract readonly role: "sender" | "receiver";
  private last: Uint8Array | null | undefined;
  private displayId = 0;

  protected abstract bytes(): Uint8Array | null;
  protected abstract ingest(bytes: Uint8Array, now: number): void;
  abstract tick(now: number): void;
  abstract stats(): EndpointStats;

  currentFrame(): EndpointFrame {
    const bytes = this.bytes();
    if (bytes !== this.last) {
      this.last = bytes;
      this.displayId++;
    }
    if (!bytes) return { kind: "placeholder", displayId: this.displayId, label: label(bytes) };
    return {
      kind: "qr",
      displayId: this.displayId,
      bytes,
      ...qrSpecForFrame(bytes, this.profile!),
      label: label(bytes),
    };
  }

  protected profile: Profile | null = null;

  onFrameDecoded(bytes: Uint8Array, now: number): boolean {
    const ours = decodeHeader(bytes).ok;
    this.ingest(bytes, now);
    return ours;
  }

  dispose(): void {}
}

export class LoopbackSenderEndpoint extends M1Endpoint {
  readonly role = "sender" as const;
  readonly session: SenderSession;
  private now: number;

  constructor(file: SenderFile, profile: Profile, timeoutMs: number, now = performance.now()) {
    super();
    this.profile = profile;
    this.now = now;
    this.session = new SenderSession(file, { chunkSize: profile.chunkSize, randomU32, timeoutMs }, now);
  }

  protected bytes(): Uint8Array | null { return this.session.currentFrame(); }
  protected ingest(bytes: Uint8Array, now: number): void { this.session.onFrameDecoded(bytes, now); }
  tick(now: number): void { this.now = now; this.session.tick(now); }
  stats(): EndpointStats {
    const progress = this.session.progress(this.now);
    return { role: this.role, status: this.session.state === "finished" ? "done" : "running", progress, summary: this.session.summary, detail: { state: this.session.state, ACKs: this.session.stats.acks, "bad ACKs": this.session.stats.badAcks, "DATA shown": this.session.stats.dataShown } };
  }
}

export class LoopbackReceiverEndpoint extends M1Endpoint {
  readonly role = "receiver" as const;
  readonly session: ReceiverSession;
  private hashing = false;
  private disposed = false;
  private now: number;

  constructor(private autoAccept: boolean, timeoutMs: number, now = performance.now()) {
    super();
    this.session = new ReceiverSession({ timeoutMs });
    this.now = now;
  }

  protected bytes(): Uint8Array | null { return this.session.currentFrame(); }
  protected ingest(bytes: Uint8Array, now: number): void { this.session.onFrameDecoded(bytes, now); }
  tick(now: number): void {
    this.now = now;
    this.session.tick(now);
    if (this.autoAccept && this.session.state === "confirming") this.session.accept(now);
    if (this.session.state === "verifying" && !this.hashing) {
      const bytes = this.session.assembled();
      if (!bytes) return;
      this.hashing = true;
      void crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>).then((digest) => {
        if (!this.disposed) this.session.onHashComputed(new Uint8Array(digest), this.now);
        this.hashing = false;
      }).catch(() => { this.hashing = false; });
    }
  }
  stats(): EndpointStats {
    const progress = this.session.progress(this.now);
    return { role: this.role, status: this.session.state === "done" ? "done" : "waiting", progress, summary: this.session.summary, detail: { state: this.session.state, "DATA read": this.session.stats.dataRead, repeats: this.session.stats.repeats, "bad CRC": this.session.stats.badCrc } };
  }
  dispose(): void { this.disposed = true; }
  accept(now = this.now): void { this.session.accept(now); }
  decline(now = this.now): void { this.session.decline(now); }
  get confirming(): boolean { return this.session.state === "confirming"; }
  get offer() { return this.session.offer; }
}
