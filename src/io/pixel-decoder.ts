import type { RasterizedQr } from "./qr-render";
import type { DecodeRequest, DecodeResponse } from "./decoder.worker";

export interface PixelDecodeStats {
  attempts: number;
  hits: number;
  misses: number;
  droppedBusy: number;
  errors: number;
  totalMs: number;
}

export interface PixelDecoderCallbacks {
  onDecoded(bytes: Uint8Array, now: number): void;
  onAttempt(ms: number, hit: boolean): void;
  onError(error: string): void;
}

/** Decodes canonical QR pixels in the same ZXing worker used by the camera. */
export class PixelDecoder {
  private worker = new Worker(new URL("./decoder.worker.ts", import.meta.url), { type: "module" });
  private busy = false;
  private disposed = false;
  private failed = false;
  private requestId = 0;
  private activeId = 0;
  private readonly values: PixelDecodeStats = { attempts: 0, hits: 0, misses: 0, droppedBusy: 0, errors: 0, totalMs: 0 };
  tryHarder = true;

  constructor(private callbacks: PixelDecoderCallbacks) {
    this.worker.onmessage = (event: MessageEvent<DecodeResponse>) => {
      const response = event.data;
      if (this.disposed || response.requestId !== this.activeId) return;
      this.busy = false;
      this.values.attempts++;
      this.values.totalMs += response.ms;
      const hit = response.bytes !== null;
      if (hit) this.values.hits++;
      else this.values.misses++;
      this.callbacks.onAttempt(response.ms, hit);
      if (response.bytes) this.callbacks.onDecoded(response.bytes, performance.now());
    };
    this.worker.onerror = (event) => this.fail(event.message || "QR decoder worker failed");
    this.worker.onmessageerror = () => this.fail("QR decoder worker returned an invalid message");
  }

  /** Returns false when the previous QR is still being decoded. */
  decode(raster: RasterizedQr): boolean {
    return this.decodePixels(raster.width, raster.height, raster.rgba);
  }

  /** Returns false when the previous image is still being decoded. */
  decodePixels(width: number, height: number, rgba: Uint8ClampedArray): boolean {
    if (this.disposed || this.failed) return false;
    if (this.busy) {
      this.values.droppedBusy++;
      return false;
    }
    this.busy = true;
    this.activeId = ++this.requestId;
    // Transfer a copy: the UI keeps the original pixels for the visible QR.
    const pixels = rgba.slice().buffer;
    const request: DecodeRequest = {
      requestId: this.activeId,
      frameId: this.activeId,
      epoch: 0,
      width,
      height,
      pixels,
      tryHarder: this.tryHarder,
    };
    try {
      this.worker.postMessage(request, [pixels]);
      return true;
    } catch (error) {
      this.busy = false;
      this.fail(String(error));
      return false;
    }
  }

  stats(): Readonly<PixelDecodeStats> {
    return { ...this.values };
  }

  get isBusy(): boolean {
    return this.busy;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.worker.terminate();
  }

  private fail(message: string): void {
    if (this.disposed) return;
    this.busy = false;
    this.activeId = 0;
    this.failed = true;
    this.values.errors++;
    this.callbacks.onError(message);
  }
}
