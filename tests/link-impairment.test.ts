import { describe, expect, it } from "vitest";
import { capturePlan, damageFrame, LinkImpairment } from "../src/dev/link-impairment";
import { decodeFrame, encodeControl } from "../src/protocol/frames";
import { FrameType } from "../src/protocol/constants";

describe("loopback camera impairments", () => {
  it("uses loss first, then damage, then a clean capture", () => {
    expect(capturePlan({ loss: 0.2, corrupt: 0.3 }, () => 0.19)).toBeNull();
    expect(capturePlan({ loss: 0.2, corrupt: 0.3 }, () => 0.49)).toEqual({ damaged: true });
    expect(capturePlan({ loss: 0.2, corrupt: 0.3 }, () => 0.5)).toEqual({ damaged: false });
  });

  it("flips exactly one bit without mutating ZXing's decoded bytes", () => {
    const source = encodeControl({ type: FrameType.Accept, sessionId: 7 });
    const original = source.slice();
    const damaged = damageFrame(source, () => 0.99); // flip the CRC trailer, not the header
    const changedBits = source.reduce((count, value, index) => count + bitCount(value ^ damaged[index]), 0);
    expect(source).toEqual(original);
    expect(changedBits).toBe(1);
    expect(decodeFrame(damaged)).toMatchObject({ ok: false, error: "bad-crc" });
  });

  it("counts live loss and damage outcomes", () => {
    const values = [0, 0, 0];
    const impairment = new LinkImpairment({ loss: 1, corrupt: 0 }, () => values.shift() ?? 0);
    expect(impairment.beginCapture()).toBeNull();
    impairment.setOptions({ loss: 0, corrupt: 1 });
    const plan = impairment.beginCapture();
    expect(plan).toEqual({ damaged: true });
    const source = new Uint8Array([0]);
    const delivered = impairment.deliver(source, plan!);
    expect(source).toEqual(new Uint8Array([0]));
    expect(delivered).not.toEqual(source);
    expect(impairment.stats()).toEqual({ lost: 1, damaged: 1 });
  });
});

function bitCount(value: number): number {
  let count = 0;
  for (let bits = value; bits; bits >>>= 1) count += bits & 1;
  return count;
}
