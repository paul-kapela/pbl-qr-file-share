import type { QRCodeErrorCorrectionLevel } from "qrcode";

export interface Profile {
  id: string;
  label: string;
  version: number;
  ecl: QRCodeErrorCorrectionLevel;
  /** Payload bytes per DATA frame; DATA header (14 B) + payload must fit the QR's byte capacity. */
  chunkSize: number;
}

// Values from docs/design.md §8. M0 exists to measure which of these actually work.
export const PROFILES: Profile[] = [
  { id: "fast", label: "Fast (v25-L, 1250 B)", version: 25, ecl: "L", chunkSize: 1250 },
  { id: "balanced", label: "Balanced (v20-L, 835 B)", version: 20, ecl: "L", chunkSize: 835 },
  { id: "robust", label: "Robust (v15-M, 390 B)", version: 15, ecl: "M", chunkSize: 390 },
];
