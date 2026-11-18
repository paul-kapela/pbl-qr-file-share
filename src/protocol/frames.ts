import { DATA_HEADER_SIZE, FrameType, HEADER_SIZE, MAGIC, PROTOCOL_VERSION } from "./constants";
import { crc32 } from "./crc32";

export interface FrameHeader {
  version: number;
  type: number;
  sessionId: number;
}

export interface DataFrame {
  sessionId: number;
  chunkIndex: number;
  payload: Uint8Array;
}

export type DecodeError = "not-ours" | "bad-version" | "too-short" | "bad-crc";

export type Decoded<T> = { ok: true; frame: T } | { ok: false; error: DecodeError };

function writeHeader(view: DataView, type: FrameType, sessionId: number): void {
  view.setUint8(0, (MAGIC << 4) | PROTOCOL_VERSION);
  view.setUint8(1, type);
  view.setUint32(2, sessionId >>> 0);
}

export function decodeHeader(bytes: Uint8Array): Decoded<FrameHeader> {
  if (bytes.length < HEADER_SIZE) return { ok: false, error: "too-short" };
  if (bytes[0] >> 4 !== MAGIC) return { ok: false, error: "not-ours" };
  const version = bytes[0] & 0x0f;
  if (version !== PROTOCOL_VERSION) return { ok: false, error: "bad-version" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { ok: true, frame: { version, type: bytes[1], sessionId: view.getUint32(2) } };
}

/** DATA frame: header, chunkIndex u32, crc32 u32, payload. CRC covers everything except the CRC field. */
export function encodeData(frame: DataFrame): Uint8Array {
  const out = new Uint8Array(DATA_HEADER_SIZE + frame.payload.length);
  const view = new DataView(out.buffer);
  writeHeader(view, FrameType.Data, frame.sessionId);
  view.setUint32(HEADER_SIZE, frame.chunkIndex >>> 0);
  out.set(frame.payload, DATA_HEADER_SIZE);
  view.setUint32(HEADER_SIZE + 4, dataCrc(out));
  return out;
}

export function decodeData(bytes: Uint8Array): Decoded<DataFrame> {
  const header = decodeHeader(bytes);
  if (!header.ok) return header;
  if (header.frame.type !== FrameType.Data) return { ok: false, error: "not-ours" };
  if (bytes.length < DATA_HEADER_SIZE) return { ok: false, error: "too-short" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(HEADER_SIZE + 4) !== dataCrc(bytes)) return { ok: false, error: "bad-crc" };
  return {
    ok: true,
    frame: {
      sessionId: header.frame.sessionId,
      chunkIndex: view.getUint32(HEADER_SIZE),
      payload: bytes.subarray(DATA_HEADER_SIZE),
    },
  };
}

function dataCrc(bytes: Uint8Array): number {
  const c = crc32(bytes, 0, HEADER_SIZE + 4);
  return crc32(bytes, DATA_HEADER_SIZE, bytes.length, c);
}
