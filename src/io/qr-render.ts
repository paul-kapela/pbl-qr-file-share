import QRCode from "qrcode";
import type { QRCodeErrorCorrectionLevel } from "qrcode";

export interface QrMatrix {
  size: number;
  data: Uint8Array;
}

const QUIET_ZONE = 4;

/**
 * Encodes raw bytes as a byte-mode QR. With a version it is fixed (throws if the data does not fit);
 * without one the smallest version that fits is used.
 */
export function encodeQr(bytes: Uint8Array, version: number | undefined, ecl: QRCodeErrorCorrectionLevel): QrMatrix {
  const qr = QRCode.create([{ mode: "byte", data: bytes }], {
    version,
    errorCorrectionLevel: ecl,
  });
  return { size: qr.modules.size, data: qr.modules.data };
}

/**
 * Draws the matrix at an integer number of device pixels per module so module
 * edges stay sharp, filling the largest square that fits the canvas's CSS box.
 */
export function drawQr(canvas: HTMLCanvasElement, qr: QrMatrix): void {
  const dpr = window.devicePixelRatio || 1;
  const box = Math.floor(Math.min(canvas.clientWidth, canvas.clientHeight) * dpr);
  const total = qr.size + QUIET_ZONE * 2;
  const scale = Math.max(1, Math.floor(box / total));
  const px = total * scale;
  if (canvas.width !== px || canvas.height !== px) {
    canvas.width = px;
    canvas.height = px;
  }
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = "#000";
  for (let r = 0; r < qr.size; r++) {
    const row = r * qr.size;
    for (let c = 0; c < qr.size; c++) {
      if (qr.data[row + c]) ctx.fillRect((c + QUIET_ZONE) * scale, (r + QUIET_ZONE) * scale, scale, scale);
    }
  }
}
