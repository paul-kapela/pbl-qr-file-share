import { PixelDecoder, type PixelDecodeStats } from "../../io/pixel-decoder";
import { encodeQr, rasterizeQr, type RasterizedQr } from "../../io/qr-render";
import type { EndpointFrame, EndpointStats, TransferEndpoint } from "../../session/endpoint";
import { DEFAULT_LOOPBACK_IMPAIRMENTS, LinkImpairment, type CapturePlan, type LinkImpairmentOptions, type LinkImpairmentStats } from "../link-impairment";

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
  senderToReceiverImpairment: Readonly<LinkImpairmentStats>;
  receiverToSenderImpairment: Readonly<LinkImpairmentStats>;
  mode: "automatic" | "manual";
  nextDirection: "sender" | "receiver";
  step: number;
  stepPending: boolean;
  receiverOffer: { name: string; size: number } | null;
}

interface Lane {
  from: TransferEndpoint;
  to: TransferEndpoint;
  lastDisplayId: number | null;
  decoder: PixelDecoder | null;
  impairment: LinkImpairment;
  pendingPlan: Exclude<CapturePlan, null> | null;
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
  private mode: "automatic" | "manual" = "automatic";
  private logicalNow = 0;
  private nextDirection: "sender" | "receiver" = "sender";
  private stepCount = 0;
  private stepPending = false;

  constructor(
    private sender: TransferEndpoint,
    private receiver: TransferEndpoint,
    private onChange: (snapshot: LoopbackSnapshot) => void,
    impairments: LinkImpairmentOptions = DEFAULT_LOOPBACK_IMPAIRMENTS,
    random: () => number = Math.random,
  ) {
    this.senderPane = { frame: sender.currentFrame(), raster: null, error: null };
    this.receiverPane = { frame: receiver.currentFrame(), raster: null, error: null };
    this.lanes = [
      { from: sender, to: receiver, lastDisplayId: null, decoder: null, impairment: new LinkImpairment(impairments, random), pendingPlan: null },
      { from: receiver, to: sender, lastDisplayId: null, decoder: null, impairment: new LinkImpairment(impairments, random), pendingPlan: null },
    ];
  }

  start(mode: "automatic" | "manual" = "automatic"): void {
    if (this.disposed || this.running) return;
    this.mode = mode;
    this.running = true;
    this.logicalNow = performance.now();
    this.refresh(this.logicalNow, false);
    if (mode === "automatic") this.frame(this.logicalNow);
  }

  /** One manual camera capture. Successful captures alternate directions. */
  step(): void {
    if (!this.running || this.disposed || this.mode !== "manual" || this.stepPending) return;
    this.logicalNow += 1000 / 30;
    this.drainInbox();
    this.safe(this.sender, () => this.sender.tick(this.logicalNow));
    this.safe(this.receiver, () => this.receiver.tick(this.logicalNow));
    let side = this.nextDirection;
    let lane = side === "sender" ? this.lanes[0] : this.lanes[1];
    // RESULT can follow the receiver's final ACK while the sender is blank.
    // Keep the single Step control useful by using the only side with a QR.
    if (lane.from.currentFrame().kind !== "qr") {
      const otherSide = side === "sender" ? "receiver" : "sender";
      const other = otherSide === "sender" ? this.lanes[0] : this.lanes[1];
      if (other.from.currentFrame().kind === "qr") {
        side = otherSide;
        lane = other;
        this.nextDirection = otherSide;
      } else {
        this.dirty = true;
        this.syncLane(this.lanes[0], "sender", false);
        this.syncLane(this.lanes[1], "receiver", false);
        this.publish(this.logicalNow);
        return;
      }
    }
    this.stepPending = true;
    const sampled = this.syncLane(lane, side, true);
    this.syncLane(side === "sender" ? this.lanes[1] : this.lanes[0], side === "sender" ? "receiver" : "sender", false);
    if (!sampled) this.finishStep(false);
    this.publish(this.logicalNow);
  }

  acceptReceiver(): void {
    const receiver = this.receiver as TransferEndpoint & { accept?(now: number): void };
    receiver.accept?.(this.logicalNow);
    this.refresh(this.logicalNow, false);
  }

  declineReceiver(): void {
    const receiver = this.receiver as TransferEndpoint & { decline?(now: number): void };
    receiver.decline?.(this.logicalNow);
    this.refresh(this.logicalNow, false);
  }

  /** Live debug controls affect subsequent camera captures in both directions. */
  setImpairments(options: LinkImpairmentOptions): void {
    for (const lane of this.lanes) lane.impairment.setOptions(options);
    this.dirty = true;
    this.publish(this.logicalNow);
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
    this.logicalNow = now;
    this.refresh(now, true);
    if (this.dirty || now - this.lastPublished >= 250) this.publish(now);
    this.raf = requestAnimationFrame(this.frame);
  };

  private drainInbox(): void {
    const messages = this.inbox.splice(0);
    if (messages.length) this.dirty = true;
    for (const message of messages) this.safe(message.endpoint, () => message.endpoint.onFrameDecoded(message.bytes, message.at));
  }

  private refresh(now: number, sample: boolean): void {
    this.drainInbox();
    this.safe(this.sender, () => this.sender.tick(now));
    this.safe(this.receiver, () => this.receiver.tick(now));
    this.syncLane(this.lanes[0], "sender", sample);
    this.syncLane(this.lanes[1], "receiver", sample);
    this.publish(now);
  }

  private syncLane(lane: Lane, side: "sender" | "receiver", sample: boolean): boolean {
    let frame: EndpointFrame;
    try {
      frame = lane.from.currentFrame();
    } catch (error) {
      this.setError(side, String(error));
      return false;
    }
    if (frame.displayId === lane.lastDisplayId) {
      // A real camera keeps sampling the unchanged display. Re-read this same
      // raster whenever the worker is idle so a missed ACK heals naturally.
      const pane = side === "sender" ? this.senderPane : this.receiverPane;
      if (!sample || !pane.raster) return false;
      return this.sampleRaster(lane, pane.raster);
    }
    this.dirty = true;
    lane.lastDisplayId = frame.displayId;
    const pane: DebugPane = { frame, raster: null, error: null };
    if (frame.kind === "qr") {
      try {
        pane.raster = rasterizeQr(encodeQr(frame.bytes, frame.version, frame.ecl));
        lane.decoder ??= this.makeDecoder(lane, side);
      } catch (error) {
        pane.error = String(error);
      }
    }
    if (side === "sender") this.senderPane = pane;
    else this.receiverPane = pane;
    return sample && frame.kind === "qr" && pane.raster ? this.sampleRaster(lane, pane.raster) : false;
  }

  /** A loss happens before ZXing; damage happens only after ZXing returns bytes. */
  private sampleRaster(lane: Lane, raster: RasterizedQr): boolean {
    const decoder = lane.decoder!;
    if (decoder.isBusy) return decoder.decode(raster); // counts a real worker back-pressure drop
    const plan = lane.impairment.beginCapture();
    if (!plan) return false;
    lane.pendingPlan = plan;
    const accepted = decoder.decode(raster);
    if (!accepted) lane.pendingPlan = null;
    return accepted;
  }

  private makeDecoder(lane: Lane, side: "sender" | "receiver"): PixelDecoder {
    return new PixelDecoder({
      onDecoded: (bytes, at) => {
        const plan = lane.pendingPlan ?? { damaged: false };
        lane.pendingPlan = null;
        this.inbox.push({ endpoint: lane.to, bytes: lane.impairment.deliver(bytes, plan), at: this.mode === "manual" ? this.logicalNow : at });
        if (this.mode === "manual" && this.stepPending) this.finishStep(true);
      },
      onAttempt: (_ms, hit) => {
        if (!hit) lane.pendingPlan = null;
        if (this.mode === "manual" && this.stepPending && !hit) this.finishStep(false);
      },
      onError: (message) => {
        lane.pendingPlan = null;
        this.setError(side, message);
        if (this.mode === "manual" && this.stepPending) this.finishStep(false);
      },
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
      senderToReceiverImpairment: this.lanes[0].impairment.stats(),
      receiverToSenderImpairment: this.lanes[1].impairment.stats(),
      mode: this.mode,
      nextDirection: this.nextDirection,
      step: this.stepCount,
      stepPending: this.stepPending,
      receiverOffer: this.receiverOffer(),
    });
  }

  private finishStep(success: boolean): void {
    if (!this.stepPending) return;
    this.stepPending = false;
    this.stepCount++;
    if (success) this.nextDirection = this.nextDirection === "sender" ? "receiver" : "sender";
    this.drainInbox();
    this.safe(this.sender, () => this.sender.tick(this.logicalNow));
    this.safe(this.receiver, () => this.receiver.tick(this.logicalNow));
    this.syncLane(this.lanes[0], "sender", false);
    this.syncLane(this.lanes[1], "receiver", false);
    this.dirty = true;
    this.publish(this.logicalNow);
  }

  private receiverOffer(): { name: string; size: number } | null {
    const receiver = this.receiver as TransferEndpoint & { confirming?: boolean; offer?: { name: string; fileSize: number } | null };
    return receiver.confirming && receiver.offer ? { name: receiver.offer.name, size: receiver.offer.fileSize } : null;
  }
}
