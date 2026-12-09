import { AbortReason } from "../protocol/constants";

export interface Timings {
  /** Heartbeat timeout (FR-H1–H3): no progress for this long aborts the transfer. */
  timeoutMs: number;
  /** How long the aborting side shows ABORT before returning to its start screen. */
  abortShowMs: number;
  /** Sender: how long the result stays on screen before the next invite. */
  finishShowMs: number;
  /** Receiver: how long the RESULT QR stays on screen. */
  resultShowMs: number;
  /** Receiver: a declined invite is offered again once it has been out of sight this long. */
  declineForgetMs: number;
}

export const DEFAULT_TIMINGS: Timings = {
  timeoutMs: 5000,
  abortShowMs: 2000,
  finishShowMs: 2000,
  resultShowMs: 5000,
  declineForgetMs: 3000,
};

export type Outcome =
  | { kind: "success" }
  | { kind: "failed" }
  | { kind: "aborted"; reason: AbortReason; byPeer: boolean };

export interface Progress {
  chunks: number;
  totalChunks: number;
  bytes: number;
  totalBytes: number;
  /** Bytes per second since the transfer started. */
  bps: number;
  /** Seconds left at the current rate, or null before there is a rate. */
  etaS: number | null;
}

export function rateAndEta(bytes: number, total: number, elapsedMs: number): { bps: number; etaS: number | null } {
  const bps = elapsedMs > 0 ? (bytes * 1000) / elapsedMs : 0;
  return { bps, etaS: bps > 0 ? (total - bytes) / bps : null };
}

/** Plain-words abort message (FR-H4). */
export function describeOutcome(o: Outcome, role: "sender" | "receiver", timeoutMs = DEFAULT_TIMINGS.timeoutMs): string {
  if (o.kind === "success") return role === "sender" ? "Delivered. The receiver confirmed the checksum." : "File received and verified.";
  if (o.kind === "failed") return "Checksum mismatch: the file was not saved.";
  const other = role === "sender" ? "receiver" : "sender";
  const prefix = o.byPeer ? `The ${other} stopped the transfer` : "Transfer stopped";
  switch (o.reason) {
    case AbortReason.Timeout:
      return o.byPeer
        ? `${prefix}: it lost sight of this device.`
        : `Lost sight of the ${other} for ${Math.round(timeoutMs / 1000)} s.`;
    case AbortReason.Cancelled:
      return `${prefix}: cancelled.`;
    case AbortReason.TabHidden:
      return `${prefix}: the app went to the background.`;
    case AbortReason.CameraLost:
      return `${prefix}: camera access was lost.`;
    case AbortReason.ChecksumFailed:
      return `${prefix}: checksum failed.`;
    default:
      return `${prefix}.`;
  }
}
