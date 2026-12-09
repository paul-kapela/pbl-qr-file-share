/**
 * Simulated screen → camera link for tests and the loopback page. Pure: time
 * comes in as `now`, randomness from an injected seeded generator.
 */

export interface LinkOptions {
  /** Chance a camera frame decodes nothing (blur, glare, missed frame). */
  loss: number;
  /** Chance a camera frame decodes damaged bytes (one bit flipped), which CRC must reject. */
  corrupt: number;
  /** Display + camera + decode delay: the camera sees what the screen showed this long ago. */
  latencyMs: number;
  cameraFps: number;
}

export const DEFAULT_LINK: LinkOptions = { loss: 0, corrupt: 0, latencyMs: 120, cameraFps: 30 };

/** Seeded PRNG (mulberry32), so failures can be replayed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One direction: the screen of one device seen by the camera of the other. */
export class SimLink {
  /** True while the camera is covered or turned away. */
  blocked = false;
  /** Screen contents over time, oldest first. */
  private history: { at: number; frame: Uint8Array | null }[] = [];
  private nextCapture = 0;

  constructor(
    public opts: LinkOptions,
    private readonly rand: () => number,
  ) {}

  /** Record what the screen shows now (call every step; only changes are stored). */
  show(frame: Uint8Array | null, now: number): void {
    const last = this.history[this.history.length - 1];
    if (!last || last.frame !== frame) this.history.push({ at: now, frame });
  }

  /** Returns bytes the camera decoded at `now`, or null if no frame was captured or nothing was read. */
  capture(now: number): Uint8Array | null {
    if (now < this.nextCapture) return null;
    this.nextCapture = Math.max(this.nextCapture + 1000 / this.opts.cameraFps, now);
    const seen = this.shownAt(now - this.opts.latencyMs);
    if (!seen || this.blocked) return null;
    const roll = this.rand();
    if (roll < this.opts.loss) return null;
    const out = seen.slice();
    if (roll < this.opts.loss + this.opts.corrupt) {
      const bit = Math.floor(this.rand() * out.length * 8);
      out[bit >> 3] ^= 1 << (bit & 7);
    }
    return out;
  }

  private shownAt(t: number): Uint8Array | null {
    // Drop entries that can no longer be seen, keeping the one in effect at t.
    while (this.history.length > 1 && this.history[1].at <= t) this.history.shift();
    const first = this.history[0];
    return first && first.at <= t ? first.frame : null;
  }
}

export interface Endpoint {
  currentFrame(): Uint8Array | null;
  onFrameDecoded(bytes: Uint8Array, now: number): void;
  tick(now: number): void;
}

/** Advances both devices by one step: tick, update screens, let each camera read the other screen. */
export function stepPair(a: Endpoint, b: Endpoint, aToB: SimLink, bToA: SimLink, now: number): void {
  a.tick(now);
  b.tick(now);
  aToB.show(a.currentFrame(), now);
  bToA.show(b.currentFrame(), now);
  const toB = aToB.capture(now);
  if (toB) b.onFrameDecoded(toB, now);
  const toA = bToA.capture(now);
  if (toA) a.onFrameDecoded(toA, now);
}
