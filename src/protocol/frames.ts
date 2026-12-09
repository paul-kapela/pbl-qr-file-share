import {
  DATA_HEADER_SIZE,
  FrameType,
  HEADER_SIZE,
  MAGIC,
  MAX_NAME_BYTES,
  PROTOCOL_VERSION,
  SHA256_SIZE,
  TRAILER_SIZE,
  type AbortReason,
} from "./constants";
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

/** A decoded DATA frame also carries its CRC field, which the receiver echoes back in ACK. */
export interface ReceivedDataFrame extends DataFrame {
  crc: number;
}

export interface InviteFrame {
  type: typeof FrameType.Invite;
  sessionId: number;
  fileSize: number;
  chunkSize: number;
  chunkCount: number;
  sha256: Uint8Array;
  name: string;
}

export interface AcceptFrame {
  type: typeof FrameType.Accept;
  sessionId: number;
}

export interface AckFrame {
  type: typeof FrameType.Ack;
  sessionId: number;
  chunkIndex: number;
  /** CRC field of the DATA frame being acknowledged. */
  dataCrc: number;
}

export interface ResultFrame {
  type: typeof FrameType.Result;
  sessionId: number;
  ok: boolean;
}

export interface AbortFrame {
  type: typeof FrameType.Abort;
  sessionId: number;
  reason: AbortReason;
}

export type ControlFrame = InviteFrame | AcceptFrame | AckFrame | ResultFrame | AbortFrame;
export type Frame = ControlFrame | ({ type: typeof FrameType.Data } & ReceivedDataFrame);

export type DecodeError = "not-ours" | "bad-version" | "too-short" | "bad-crc" | "malformed";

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

// ---------------------------------------------------------------- DATA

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

export function decodeData(bytes: Uint8Array): Decoded<ReceivedDataFrame> {
  const header = decodeHeader(bytes);
  if (!header.ok) return header;
  if (header.frame.type !== FrameType.Data) return { ok: false, error: "not-ours" };
  return decodeDataBody(bytes, header.frame.sessionId);
}

/** The CRC field of an encoded DATA frame. */
export function dataFrameCrc(bytes: Uint8Array): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(HEADER_SIZE + 4);
}

function decodeDataBody(bytes: Uint8Array, sessionId: number): Decoded<ReceivedDataFrame> {
  if (bytes.length < DATA_HEADER_SIZE) return { ok: false, error: "too-short" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const crc = view.getUint32(HEADER_SIZE + 4);
  if (crc !== dataCrc(bytes)) return { ok: false, error: "bad-crc" };
  return {
    ok: true,
    frame: { sessionId, chunkIndex: view.getUint32(HEADER_SIZE), payload: bytes.subarray(DATA_HEADER_SIZE), crc },
  };
}

function dataCrc(bytes: Uint8Array): number {
  const c = crc32(bytes, 0, HEADER_SIZE + 4);
  return crc32(bytes, DATA_HEADER_SIZE, bytes.length, c);
}

// ---------------------------------------------------------- control frames

/** Cuts a name to MAX_NAME_BYTES of UTF-8 without splitting a multi-byte character. */
export function encodeName(name: string): Uint8Array {
  const bytes = new TextEncoder().encode(name);
  if (bytes.length <= MAX_NAME_BYTES) return bytes;
  let end = MAX_NAME_BYTES;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--; // bytes[end] is a continuation byte
  return bytes.slice(0, end);
}

/** Body size (between header and CRC trailer) of each fixed-size control frame. */
const BODY_SIZE = {
  [FrameType.Accept]: 0,
  [FrameType.Ack]: 8,
  [FrameType.Result]: 1,
  [FrameType.Abort]: 1,
} as const;

/** Invite body without the name: fileSize u32, chunkSize u16, chunkCount u32, sha256, nameLen u8. */
const INVITE_FIXED = 4 + 2 + 4 + SHA256_SIZE + 1;

/** Control frame: header, body, then CRC-32 over header + body. */
export function encodeControl(frame: ControlFrame): Uint8Array {
  const name = frame.type === FrameType.Invite ? encodeName(frame.name) : null;
  const bodySize = name ? INVITE_FIXED + name.length : BODY_SIZE[frame.type as keyof typeof BODY_SIZE];
  const out = new Uint8Array(HEADER_SIZE + bodySize + TRAILER_SIZE);
  const view = new DataView(out.buffer);
  writeHeader(view, frame.type, frame.sessionId);
  const b = HEADER_SIZE;
  switch (frame.type) {
    case FrameType.Invite:
      if (frame.sha256.length !== SHA256_SIZE) throw new Error("sha256 must be 32 bytes");
      view.setUint32(b, frame.fileSize);
      view.setUint16(b + 4, frame.chunkSize);
      view.setUint32(b + 6, frame.chunkCount);
      out.set(frame.sha256, b + 10);
      view.setUint8(b + 10 + SHA256_SIZE, name!.length);
      out.set(name!, b + INVITE_FIXED);
      break;
    case FrameType.Ack:
      view.setUint32(b, frame.chunkIndex);
      view.setUint32(b + 4, frame.dataCrc >>> 0);
      break;
    case FrameType.Result:
      view.setUint8(b, frame.ok ? 1 : 0);
      break;
    case FrameType.Abort:
      view.setUint8(b, frame.reason);
      break;
  }
  view.setUint32(out.length - TRAILER_SIZE, crc32(out, 0, out.length - TRAILER_SIZE));
  return out;
}

/** Decodes any frame of ours. CRC is checked first, so a mixed or damaged read never yields a frame. */
export function decodeFrame(bytes: Uint8Array): Decoded<Frame> {
  const header = decodeHeader(bytes);
  if (!header.ok) return header;
  const { type, sessionId } = header.frame;
  if (type === FrameType.Data) {
    const r = decodeDataBody(bytes, sessionId);
    return r.ok ? { ok: true, frame: { type: FrameType.Data, ...r.frame } } : r;
  }

  if (bytes.length < HEADER_SIZE + TRAILER_SIZE) return { ok: false, error: "too-short" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - TRAILER_SIZE;
  if (view.getUint32(end) !== crc32(bytes, 0, end)) return { ok: false, error: "bad-crc" };
  const b = HEADER_SIZE;
  const bodySize = end - b;
  const malformed = { ok: false, error: "malformed" } as const;

  switch (type) {
    case FrameType.Invite: {
      if (bodySize < INVITE_FIXED) return malformed;
      const nameLen = view.getUint8(b + 10 + SHA256_SIZE);
      if (bodySize !== INVITE_FIXED + nameLen) return malformed;
      return {
        ok: true,
        frame: {
          type,
          sessionId,
          fileSize: view.getUint32(b),
          chunkSize: view.getUint16(b + 4),
          chunkCount: view.getUint32(b + 6),
          sha256: bytes.slice(b + 10, b + 10 + SHA256_SIZE),
          name: new TextDecoder().decode(bytes.subarray(b + INVITE_FIXED, end)),
        },
      };
    }
    case FrameType.Accept:
    case FrameType.Ack:
    case FrameType.Result:
    case FrameType.Abort:
      if (bodySize !== BODY_SIZE[type]) return malformed;
      if (type === FrameType.Accept) return { ok: true, frame: { type, sessionId } };
      if (type === FrameType.Ack)
        return { ok: true, frame: { type, sessionId, chunkIndex: view.getUint32(b), dataCrc: view.getUint32(b + 4) } };
      if (type === FrameType.Result) return { ok: true, frame: { type, sessionId, ok: view.getUint8(b) === 1 } };
      return { ok: true, frame: { type, sessionId, reason: view.getUint8(b) as AbortReason } };
    default:
      return malformed;
  }
}
