import { describe, expect, it } from "vitest";
import { rasterizeQr, encodeQr } from "../src/io/qr-render";
import { M0ReceiverEndpoint, M0SenderEndpoint } from "../src/m0/endpoints";
import { PROFILES } from "../src/m0/profiles";

describe("M0 loopback endpoints", () => {
  it("produces DATA frames on its configured cadence and feeds the receiver", () => {
    const profile = PROFILES.find((candidate) => candidate.id === "robust")!;
    const sender = new M0SenderEndpoint({ data: new Uint8Array(profile.chunkSize + 1).fill(9), profile, fps: 10, sessionId: 17 });
    const receiver = new M0ReceiverEndpoint();

    sender.tick(0);
    const first = sender.currentFrame();
    expect(first.kind).toBe("qr");
    if (first.kind !== "qr") return;
    expect(receiver.onFrameDecoded(first.bytes, 5)).toBe(true);
    expect(sender.stats().detail).toMatchObject({ chunk: 1, chunks: 2 });
    expect(receiver.stats().detail).toMatchObject({ uniqueChunks: 1, decoded: 1, payloadBytes: profile.chunkSize });

    sender.tick(50);
    expect(sender.currentFrame().displayId).toBe(first.displayId);
    sender.tick(100);
    expect(sender.currentFrame().displayId).toBe(first.displayId + 1);
    sender.tick(200);
    expect(sender.stats().detail.chunk).toBe(1);

    receiver.reset();
    expect(receiver.stats().detail).toMatchObject({ uniqueChunks: 0, decoded: 0, payloadBytes: 0 });
  });

  it("keeps the M0 receiver output as an honest placeholder", () => {
    const receiver = new M0ReceiverEndpoint();
    expect(receiver.currentFrame()).toMatchObject({ kind: "placeholder" });
  });
});

describe("canonical QR raster", () => {
  it("includes an opaque white four-module quiet zone", () => {
    const qr = encodeQr(new Uint8Array([1, 2, 3]), 1, "L");
    const raster = rasterizeQr(qr, 210);
    const scale = raster.width / (qr.size + 8);
    expect(Number.isInteger(scale)).toBe(true);
    expect(Array.from(raster.rgba.subarray(0, 4))).toEqual([255, 255, 255, 255]);
    const firstModule = (4 * scale * raster.width + 4 * scale) * 4;
    expect(Array.from(raster.rgba.subarray(firstModule, firstModule + 4))).toEqual([0, 0, 0, 255]);
  });
});
