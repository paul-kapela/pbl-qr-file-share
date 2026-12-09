/** Guaranteed transfer target is 10 MiB; larger transfers are allowed up to this safety cap. */
export const WARN_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_QR_PAYLOAD_BYTES = 2953;
export const MAX_RECEIVE_CHUNKS = 200_000;
export const TIMEOUT_PRESETS = [3000, 5000, 10000, 15000] as const;
