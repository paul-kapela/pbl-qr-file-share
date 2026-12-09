import { describe, expect, it } from "vitest";
import { crc32 } from "../src/protocol/crc32";
import { decodeData, decodeFrame, decodeHeader, encodeControl, encodeData, encodeName, type ControlFrame } from "../src/protocol/frames";
import { AbortReason, DATA_HEADER_SIZE, FrameType } from "../src/protocol/constants";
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

describe("control frames", () => {
  const sha256 = Uint8Array.from({ length: 32 }, (_, i) => i);
  const frames: ControlFrame[] = [
    { type: FrameType.Invite, sessionId: 7, fileSize: 10_000_000, chunkSize: 1250, chunkCount: 8000, sha256, name: "zdjęcie.jpg" },
    { type: FrameType.Accept, sessionId: 7 },
    { type: FrameType.Ack, sessionId: 7, chunkIndex: 4242, dataCrc: 0xcafebabe },
    { type: FrameType.Result, sessionId: 7, ok: true },
    { type: FrameType.Result, sessionId: 7, ok: false },
    { type: FrameType.Abort, sessionId: 7, reason: AbortReason.TabHidden },
  ];

  it.each(frames)("type $type round-trips", (f) => {
    expect(decodeFrame(encodeControl(f))).toEqual({ ok: true, frame: f });
  });

  it.each(frames)("type $type rejects any flipped bit", (f) => {
    const bytes = encodeControl(f);
    for (let bit = 8; bit < bytes.length * 8; bit++) {
      const damaged = bytes.slice();
      damaged[bit >> 3] ^= 1 << (bit & 7);
      expect(decodeFrame(damaged).ok).toBe(false);
    }
  });

  it("DATA decodes through decodeFrame with its CRC", () => {
    const bytes = encodeData({ sessionId: 3, chunkIndex: 9, payload: ascii("abc") });
    const r = decodeFrame(bytes);
    expect(r.ok && r.frame.type === FrameType.Data && r.frame.chunkIndex).toBe(9);
  });

  it("cuts long names without splitting a UTF-8 character", () => {
    const name = "ż".repeat(80); // 2 bytes each
    const cut = encodeName(name);
    expect(cut.length).toBe(100);
    expect(new TextDecoder("utf-8", { fatal: true }).decode(cut)).toBe("ż".repeat(50));
    const odd = encodeName("a" + "ż".repeat(80));
    expect(odd.length).toBe(99);
  });

  it("the largest INVITE fits QR 9-M and the other control frames fit 2-M", () => {
    const invite = encodeControl({ ...(frames[0] as Extract<ControlFrame, { type: 1 }>), name: "x".repeat(300) });
    expect(invite.length).toBe(153);
    expect(encodeQr(invite, 9, "M").size).toBe(17 + 4 * 9);
    for (const f of frames.slice(1)) expect(encodeQr(encodeControl(f), 2, "M").size).toBe(17 + 4 * 2);
  });
});
