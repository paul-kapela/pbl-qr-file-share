import { describe, expect, it } from "vitest";
import { crc32 } from "../src/protocol/crc32";
import { decodeData, decodeHeader, encodeData } from "../src/protocol/frames";
import { DATA_HEADER_SIZE } from "../src/protocol/constants";
import { encodeQr } from "../src/io/qr-render";
import { PROFILES } from "../src/m0/profiles";

const ascii = (s: string) => new TextEncoder().encode(s);

describe("crc32", () => {
  it("matches the standard check value", () => {
    expect(crc32(ascii("123456789"))).toBe(0xcbf43926);
  });

  it("chains across ranges like one pass", () => {
    const b = ascii("hello world");
    expect(crc32(b, 5, b.length, crc32(b, 0, 5))).toBe(crc32(b));
  });
});

describe("DATA frame", () => {
  const frame = { sessionId: 0xdeadbeef, chunkIndex: 4242, payload: ascii("payload bytes") };

  it("round-trips", () => {
    const r = decodeData(encodeData(frame));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.frame.sessionId).toBe(frame.sessionId);
    expect(r.frame.chunkIndex).toBe(frame.chunkIndex);
    expect(Array.from(r.frame.payload)).toEqual(Array.from(frame.payload));
  });

  it("rejects a flipped payload bit", () => {
    const bytes = encodeData(frame);
    bytes[DATA_HEADER_SIZE + 3] ^= 0x01;
    expect(decodeData(bytes)).toEqual({ ok: false, error: "bad-crc" });
  });

  it("rejects a flipped chunk index bit", () => {
    const bytes = encodeData(frame);
    bytes[9] ^= 0x01;
    expect(decodeData(bytes)).toEqual({ ok: false, error: "bad-crc" });
  });

  it("ignores QR codes that are not ours", () => {
    expect(decodeHeader(ascii("https://example.com"))).toEqual({ ok: false, error: "not-ours" });
  });

  it("flags a different protocol version", () => {
    const bytes = encodeData(frame);
    bytes[0] = 0xa2;
    expect(decodeHeader(bytes)).toEqual({ ok: false, error: "bad-version" });
  });
});

describe("profiles", () => {
  it.each(PROFILES)("$id: a full DATA frame fits its QR version", (p) => {
    const bytes = encodeData({ sessionId: 1, chunkIndex: 1, payload: new Uint8Array(p.chunkSize).fill(0xff) });
    expect(encodeQr(bytes, p.version, p.ecl).size).toBe(17 + 4 * p.version);
  });
});
