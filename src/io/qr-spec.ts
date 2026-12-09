import type { QRCodeErrorCorrectionLevel } from "qrcode";
import { FrameType } from "../protocol/constants";
import type { Profile } from "../m0/profiles";

export interface QrSpec {
  version: number | undefined;
  ecl: QRCodeErrorCorrectionLevel;
}

/** DATA uses the negotiated profile; every control frame uses compact M-level QR. */
export function qrSpecForFrame(bytes: Uint8Array, profile: Profile): QrSpec {
  return bytes[1] === FrameType.Data ? { version: profile.version, ecl: profile.ecl } : { version: undefined, ecl: "M" };
}
