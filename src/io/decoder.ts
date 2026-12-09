import { PixelDecoder } from "./pixel-decoder";
import type { PixelDecodeStats } from "./pixel-decoder";

export interface DecoderCallbacks {
  onDecoded(bytes: Uint8Array, now: number): void;
  /** Called after every decode attempt, hit or miss. */
  onAttempt(ms: number, hit: boolean): void;
  onError?(message: string): void;
}

/**
 * Captures bounded video frames and feeds them to PixelDecoder. Loopback feeds
 * the same decoder with QR rasters, so both transports share the ZXing worker,
 * one-frame back-pressure, and error behavior.
 */
export class FrameDecoder {
  private canvas = document.createElement("canvas");
  private ctx = this.canvas.getContext("2d", { willReadFrequently: true })!;
  private running = false;
  private readonly decoder: PixelDecoder;

  constructor(private video: HTMLVideoElement, callbacks: DecoderCallbacks) {
    this.decoder = new PixelDecoder({
      onDecoded: callbacks.onDecoded,
      onAttempt: callbacks.onAttempt,
      onError: (message) => callbacks.onError?.(message),
    });
  }

  get tryHarder(): boolean { return this.decoder.tryHarder; }
  set tryHarder(value: boolean) { this.decoder.tryHarder = value; }

  start(): void {
    this.running = true;
    this.schedule();
  }

  stop(): void { this.running = false; }

  dispose(): void {
    this.stop();
    this.decoder.dispose();
  }

  stats(): Readonly<PixelDecodeStats> {
    return this.decoder.stats();
  }

  private schedule(): void {
    if (!this.running) return;
    if ("requestVideoFrameCallback" in this.video) this.video.requestVideoFrameCallback(() => this.grab());
    else requestAnimationFrame(() => this.grab());
  }

  private grab(): void {
    if (!this.running) return;
    const { videoWidth, videoHeight } = this.video;
    const scale = Math.min(1, Math.sqrt((1280 * 720) / Math.max(1, videoWidth * videoHeight)));
    const width = Math.max(1, Math.floor(videoWidth * scale));
    const height = Math.max(1, Math.floor(videoHeight * scale));
    if (videoWidth > 0 && videoHeight > 0) {
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      this.ctx.drawImage(this.video, 0, 0, width, height);
      const image = this.ctx.getImageData(0, 0, width, height);
      this.decoder.decodePixels(width, height, image.data);
    }
    this.schedule();
  }
}
