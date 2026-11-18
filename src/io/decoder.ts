import type { DecodeRequest, DecodeResponse } from "./decoder.worker";

export interface DecoderCallbacks {
  onDecoded(bytes: Uint8Array, now: number): void;
  /** Called after every decode attempt, hit or miss. */
  onAttempt(ms: number, hit: boolean): void;
}

/**
 * Grabs camera frames and decodes them in a worker. At most one frame is in
 * the worker at a time; frames arriving while it is busy are dropped, so the
 * decoder never falls behind the camera.
 */
export class FrameDecoder {
  private worker = new Worker(new URL("./decoder.worker.ts", import.meta.url), { type: "module" });
  private canvas = document.createElement("canvas");
  private ctx = this.canvas.getContext("2d", { willReadFrequently: true })!;
  private busy = false;
  private running = false;
  tryHarder = true;

  constructor(
    private video: HTMLVideoElement,
    cb: DecoderCallbacks,
  ) {
    this.worker.onmessage = (e: MessageEvent<DecodeResponse>) => {
      this.busy = false;
      const { bytes, ms } = e.data;
      cb.onAttempt(ms, bytes !== null);
      if (bytes) cb.onDecoded(bytes, performance.now());
    };
  }

  start(): void {
    this.running = true;
    this.schedule();
  }

  stop(): void {
    this.running = false;
  }

  dispose(): void {
    this.stop();
    this.worker.terminate();
  }

  private schedule(): void {
    if (!this.running) return;
    if ("requestVideoFrameCallback" in this.video) this.video.requestVideoFrameCallback(() => this.grab());
    else requestAnimationFrame(() => this.grab());
  }

  private grab(): void {
    if (!this.running) return;
    const { videoWidth: w, videoHeight: h } = this.video;
    if (!this.busy && w > 0 && h > 0) {
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
      this.ctx.drawImage(this.video, 0, 0, w, h);
      const img = this.ctx.getImageData(0, 0, w, h);
      const req: DecodeRequest = { width: w, height: h, pixels: img.data.buffer, tryHarder: this.tryHarder };
      this.busy = true;
      this.worker.postMessage(req, [req.pixels]);
    }
    this.schedule();
  }
}
