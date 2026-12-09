import type { QRCodeErrorCorrectionLevel } from "qrcode";
import type { TransferProgress, TransferSummary } from "./common";

/** A screen-independent QR frame exposed by an M0 stream or future session. */
export interface QrFrame {
  kind: "qr";
  /** Changes only when the pixels to show change. */
  displayId: number;
  bytes: Uint8Array;
  version: number | undefined;
  ecl: QRCodeErrorCorrectionLevel;
  label: string;
}

export interface PlaceholderFrame {
  kind: "placeholder";
  displayId: number;
  label: string;
}

export type EndpointFrame = QrFrame | PlaceholderFrame;
export type EndpointRole = "sender" | "receiver";

export interface EndpointStats {
  role: EndpointRole;
  status: "idle" | "running" | "waiting" | "done" | "error";
  detail: Readonly<Record<string, string | number>>;
  progress?: TransferProgress;
  summary?: TransferSummary | null;
}

/**
 * Shared transport seam. Future pure sessions implement this directly, while
 * camera and loopback transports only supply decoded frames and a clock.
 */
export interface TransferEndpoint {
  readonly role: EndpointRole;
  tick(now: number): void;
  currentFrame(): EndpointFrame;
  /** Returns true when the endpoint accepted this frame as one of its own. */
  onFrameDecoded(bytes: Uint8Array, now: number): boolean;
  stats(): EndpointStats;
  dispose(): void;
}
