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

/** Payload-only transfer measurements. QR and ACK bytes never count as data. */
export interface TransferProgress {
  chunks: number;
  totalChunks: number;
  bytes: number;
  totalBytes: number;
  percent: number;
  /** Frozen at the last unique payload chunk for a completed transfer. */
  elapsedMs: number;
  /** Unique payload bytes per second. */
  averageBps: number;
  /** Seconds left at the current rate, or null before there is a rate. */
  etaS: number | null;
  complete: boolean;
}

/** Kept after a terminal state even when session data must be discarded. */
export interface TransferSummary {
  readonly outcome: Outcome;
  readonly progress: TransferProgress;
}

export interface ProgressInput {
  chunks: number;
  totalChunks: number;
  bytes: number;
  totalBytes: number;
  startedAt: number | null;
  endedAt: number | null;
  now: number;
  complete?: boolean;
}

/** One accounting rule shared by sender and receiver. */
export function transferProgress(input: ProgressInput): TransferProgress {
  const complete = input.complete ?? (input.bytes === input.totalBytes && input.totalBytes > 0);
  const end = input.endedAt ?? input.now;
  const elapsedMs = input.startedAt === null ? 0 : Math.max(0, end - input.startedAt);
  const averageBps = elapsedMs > 0 ? (input.bytes * 1000) / elapsedMs : 0;
  return {
    chunks: input.chunks,
    totalChunks: input.totalChunks,
    bytes: input.bytes,
    totalBytes: input.totalBytes,
    percent: input.totalBytes > 0 ? (input.bytes / input.totalBytes) * 100 : 0,
    elapsedMs,
    averageBps,
    etaS: !complete && averageBps > 0 ? (input.totalBytes - input.bytes) / averageBps : null,
    complete,
  };
}

/** Snapshot values cannot drift while a terminal message remains on screen. */
export function transferSummary(outcome: Outcome, progress: TransferProgress): TransferSummary {
  return Object.freeze({
    outcome: Object.freeze({ ...outcome }) as Outcome,
    progress: Object.freeze({ ...progress }),
  });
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
