import { PixelDecoder, type PixelDecodeStats } from "../../io/pixel-decoder";
import { encodeQr, rasterizeQr, type RasterizedQr } from "../../io/qr-render";
import type { EndpointFrame, EndpointStats, TransferEndpoint } from "../../session/endpoint";

export interface DebugPane {
  frame: EndpointFrame;
  raster: RasterizedQr | null;
  error: string | null;
}

export interface LoopbackSnapshot {
  sender: DebugPane;
  receiver: DebugPane;
  senderStats: EndpointStats;
  receiverStats: EndpointStats;
  senderToReceiver: Readonly<PixelDecodeStats> | null;
  receiverToSender: Readonly<PixelDecodeStats> | null;
}

interface Lane {
  from: TransferEndpoint;
  to: TransferEndpoint;
  lastDisplayId: number | null;
  decoder: PixelDecoder | null;
}

interface IncomingFrame {
  endpoint: TransferEndpoint;
  bytes: Uint8Array;
  at: number;
}

/**
 * A two-way in-memory screen/camera replacement. It handles only pixels and
 * endpoint contracts, so session/protocol changes remain outside this runtime.
 */
export class LoopbackRuntime {
  private readonly lanes: [Lane, Lane];
  private readonly inbox: IncomingFrame[] = [];
  private senderPane: DebugPane;
  private receiverPane: DebugPane;
  private raf = 0;
  private running = false;
  private disposed = false;
  private dirty = true;
  private lastPublished = -Infinity;

  constructor(
    private sender: TransferEndpoint,
    private receiver: TransferEndpoint,
    private onChange: (snapshot: LoopbackSnapshot) => void,
  ) {
    this.senderPane = { frame: sender.currentFrame(), raster: null, error: null };
    this.receiverPane = { frame: receiver.currentFrame(), raster: null, error: null };
    this.lanes = [
      { from: sender, to: receiver, lastDisplayId: null, decoder: null },
      { from: receiver, to: sender, lastDisplayId: null, decoder: null },
    ];
  }

  start(): void {
    if (this.disposed || this.running) return;
    this.running = true;
    this.frame(performance.now());
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.inbox.length = 0;
    for (const lane of this.lanes) lane.decoder?.dispose();
    this.sender.dispose();
    this.receiver.dispose();
  }

  private frame = (now: number): void => {
    if (!this.running || this.disposed) return;
    this.drainInbox();
    this.safe(this.sender, () => this.sender.tick(now));
    this.safe(this.receiver, () => this.receiver.tick(now));
    this.syncLane(this.lanes[0], "sender");
    this.syncLane(this.lanes[1], "receiver");
    if (this.dirty || now - this.lastPublished >= 250) this.publish(now);
    this.raf = requestAnimationFrame(this.frame);
  };

  private drainInbox(): void {
    const messages = this.inbox.splice(0);
    if (messages.length) this.dirty = true;
    for (const message of messages) this.safe(message.endpoint, () => message.endpoint.onFrameDecoded(message.bytes, message.at));
  }

  private syncLane(lane: Lane, side: "sender" | "receiver"): void {
    let frame: EndpointFrame;
    try {
      frame = lane.from.currentFrame();
    } catch (error) {
      this.setError(side, String(error));
      return;
    }
    if (frame.displayId === lane.lastDisplayId) return;
    this.dirty = true;
    lane.lastDisplayId = frame.displayId;
    const pane: DebugPane = { frame, raster: null, error: null };
    if (frame.kind === "qr") {
      try {
        pane.raster = rasterizeQr(encodeQr(frame.bytes, frame.version, frame.ecl));
        const decoder = (lane.decoder ??= this.makeDecoder(lane, side));
        decoder.decode(pane.raster);
      } catch (error) {
        pane.error = String(error);
      }
    }
    if (side === "sender") this.senderPane = pane;
    else this.receiverPane = pane;
  }

  private makeDecoder(lane: Lane, side: "sender" | "receiver"): PixelDecoder {
    return new PixelDecoder({
      onDecoded: (bytes, at) => this.inbox.push({ endpoint: lane.to, bytes, at }),
      onAttempt: () => {},
      onError: (message) => this.setError(side, message),
    });
  }

  private safe(endpoint: TransferEndpoint, action: () => void): void {
    try {
      action();
    } catch (error) {
      this.setError(endpoint.role, String(error));
    }
  }

  private setError(side: "sender" | "receiver", error: string): void {
    this.dirty = true;
    if (side === "sender") this.senderPane = { ...this.senderPane, error };
    else this.receiverPane = { ...this.receiverPane, error };
  }

  private publish(now: number): void {
    this.dirty = false;
    this.lastPublished = now;
    this.onChange({
      sender: this.senderPane,
      receiver: this.receiverPane,
      senderStats: this.sender.stats(),
      receiverStats: this.receiver.stats(),
      senderToReceiver: this.lanes[0].decoder?.stats() ?? null,
      receiverToSender: this.lanes[1].decoder?.stats() ?? null,
    });
  }
}
