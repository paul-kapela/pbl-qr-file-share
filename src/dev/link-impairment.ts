/** Imperfections applied by the development-only simulated camera link. */
export interface LinkImpairmentOptions {
  /** Fraction of capture attempts that produce no decoded frame. */
  loss: number;
  /** Fraction of capture attempts that deliver a one-bit-damaged decoded frame. */
  corrupt: number;
}

export interface LinkImpairmentStats {
  lost: number;
  damaged: number;
}

export const DEFAULT_LOOPBACK_IMPAIRMENTS: LinkImpairmentOptions = { loss: 0.2, corrupt: 0.02 };

export type CapturePlan = { damaged: boolean } | null;

/**
 * Chooses a simulated camera outcome. A single roll preserves the old link
 * semantics: loss takes precedence, then damage, then a clean capture.
 */
export function capturePlan(options: LinkImpairmentOptions, random: () => number): CapturePlan {
  const loss = chance(options.loss);
  const corrupt = chance(options.corrupt);
  const roll = random();
  if (roll < loss) return null;
  return { damaged: roll < loss + corrupt };
}

/** Returns a copied frame with exactly one random bit flipped. */
export function damageFrame(bytes: Uint8Array, random: () => number): Uint8Array {
  const damaged = bytes.slice();
  if (damaged.length === 0) return damaged;
  const bit = Math.floor(random() * damaged.length * 8);
  damaged[bit >> 3] ^= 1 << (bit & 7);
  return damaged;
}

/** Mutable per-direction accounting for Loopback's live controls. */
export class LinkImpairment {
  private options: LinkImpairmentOptions;
  private values: LinkImpairmentStats = { lost: 0, damaged: 0 };

  constructor(options: LinkImpairmentOptions, private readonly random: () => number = Math.random) {
    this.options = cleanOptions(options);
  }

  setOptions(options: LinkImpairmentOptions): void {
    this.options = cleanOptions(options);
  }

  /** Returns null for a lost camera capture, otherwise its later decode plan. */
  beginCapture(): CapturePlan {
    const plan = capturePlan(this.options, this.random);
    if (!plan) this.values.lost++;
    return plan;
  }

  deliver(bytes: Uint8Array, plan: Exclude<CapturePlan, null>): Uint8Array {
    if (!plan.damaged) return bytes;
    this.values.damaged++;
    return damageFrame(bytes, this.random);
  }

  stats(): Readonly<LinkImpairmentStats> {
    return { ...this.values };
  }
}

function chance(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function cleanOptions(options: LinkImpairmentOptions): LinkImpairmentOptions {
  return { loss: chance(options.loss), corrupt: chance(options.corrupt) };
}
