/** High nibble of byte 0 marks a frame of ours; low nibble is the protocol version. */
export const MAGIC = 0xa;
export const PROTOCOL_VERSION = 1;

export const FrameType = {
  Invite: 1,
  Accept: 2,
  Data: 3,
  Ack: 4,
  Result: 5,
  Abort: 6,
} as const;
export type FrameType = (typeof FrameType)[keyof typeof FrameType];

export const AbortReason = {
  Timeout: 1,
  Cancelled: 2,
  TabHidden: 3,
  CameraLost: 4,
  ChecksumFailed: 5,
} as const;
export type AbortReason = (typeof AbortReason)[keyof typeof AbortReason];

/** magic/version (1) + type (1) + sessionId (4) */
export const HEADER_SIZE = 6;
/** header + chunkIndex (4) + crc32 (4) */
export const DATA_HEADER_SIZE = HEADER_SIZE + 8;
/** Every frame except DATA ends with a CRC-32 over all bytes before it. */
export const TRAILER_SIZE = 4;
export const SHA256_SIZE = 32;
/** File names in INVITE are cut to this many UTF-8 bytes. */
export const MAX_NAME_BYTES = 100;
