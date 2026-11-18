/**
 * Receiver-side measurements for the one-way speed test.
 *
 * The sender loops chunks 0..N-1 in order, so the gap between two consecutive
 * decoded chunk indices tells how many frames were shown in between. Intervals
 * that wrap around the end of the file are skipped since N is unknown here.
 */
export class RxStats {
  sessionId: number | null = null;
  firstAt = 0;
  lastAt = 0;
  /** Valid frames decoded, including repeats of the same frame. */
  decoded = 0;
  /** Same chunk decoded twice in a row (camera faster than display). */
  repeats = 0;
  badCrc = 0;
  foreign = 0;
  uniqueBytes = 0;
  /** Frames the sender showed / frames we caught, over non-wrapping intervals. */
  shown = 0;
  caught = 0;
  private seen = new Set<number>();
  private prevIndex = -1;

  get uniqueChunks(): number {
    return this.seen.size;
  }

  /** Unique payload bytes per second since the first decoded frame. */
  get goodputBps(): number {
    const s = (this.lastAt - this.firstAt) / 1000;
    return s > 0 ? this.uniqueBytes / s : 0;
  }

  get lossRatio(): number {
    return this.shown > 0 ? 1 - this.caught / this.shown : 0;
  }

  onData(sessionId: number, chunkIndex: number, payloadLen: number, now: number): void {
    if (sessionId !== this.sessionId) this.reset(sessionId, now);
    this.decoded++;
    this.lastAt = now;
    if (!this.seen.has(chunkIndex)) {
      this.seen.add(chunkIndex);
      this.uniqueBytes += payloadLen;
    }
    const prev = this.prevIndex;
    this.prevIndex = chunkIndex;
    if (prev < 0) return;
    if (chunkIndex === prev) this.repeats++;
    else if (chunkIndex > prev) {
      this.shown += chunkIndex - prev;
      this.caught++;
    }
  }

  onBadCrc(): void {
    this.badCrc++;
  }

  onForeign(): void {
    this.foreign++;
  }

  reset(sessionId: number | null = null, now = 0): void {
    Object.assign(this, new RxStats());
    this.sessionId = sessionId;
    this.firstAt = now;
    this.lastAt = now;
  }
}
