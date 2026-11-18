import { describe, expect, it } from "vitest";
import { RxStats } from "../src/m0/rx-stats";

describe("RxStats", () => {
  it("counts every second frame missed as 50% loss", () => {
    const s = new RxStats();
    [0, 2, 4, 6, 8].forEach((i, n) => s.onData(7, i, 100, n * 200));
    expect(s.shown).toBe(8);
    expect(s.caught).toBe(4);
    expect(s.lossRatio).toBe(0.5);
  });

  it("treats repeats as neither shown nor caught", () => {
    const s = new RxStats();
    [0, 0, 1, 1, 2].forEach((i, n) => s.onData(7, i, 100, n * 100));
    expect(s.repeats).toBe(2);
    expect(s.lossRatio).toBe(0);
    expect(s.uniqueChunks).toBe(3);
  });

  it("skips the wrap-around interval", () => {
    const s = new RxStats();
    [8, 9, 0, 1].forEach((i, n) => s.onData(7, i, 100, n * 100));
    expect(s.shown).toBe(2);
    expect(s.caught).toBe(2);
  });

  it("computes goodput from unique bytes only", () => {
    const s = new RxStats();
    s.onData(7, 0, 1000, 0);
    s.onData(7, 1, 1000, 500);
    s.onData(7, 1, 1000, 1000);
    expect(s.goodputBps).toBe(2000);
  });

  it("starts over when the sender restarts with a new session", () => {
    const s = new RxStats();
    s.onData(7, 0, 100, 0);
    s.onData(7, 5, 100, 100);
    s.onData(8, 0, 100, 200);
    expect(s.sessionId).toBe(8);
    expect(s.uniqueChunks).toBe(1);
    expect(s.shown).toBe(0);
  });
});
