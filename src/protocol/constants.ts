/** High nibble of byte 0 marks a frame of ours; low nibble is the protocol version. */
export const MAGIC = 0xa;
export const PROTOCOL_VERSION = 1;

export const FrameType = {
  Invite: 1,
  Accept: 2,
  Data: 3,
  Status: 4,
  Result: 5,
  Abort: 6,
} as const;
export type FrameType = (typeof FrameType)[keyof typeof FrameType];

/** magic/version (1) + type (1) + sessionId (4) */
export const HEADER_SIZE = 6;
/** header + chunkIndex (4) + crc32 (4) */
export const DATA_HEADER_SIZE = HEADER_SIZE + 8;
