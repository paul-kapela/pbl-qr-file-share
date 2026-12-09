import QRCode from "qrcode";
import type { QRCodeErrorCorrectionLevel } from "qrcode";

export interface QrMatrix {
  size: number;
  data: Uint8Array;
}

/** A device-independent, opaque RGBA raster of a QR code. */
export interface RasterizedQr {
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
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
 * Renders a QR matrix into canonical pixels. This is intentionally separate
 * from drawQr so an in-memory transport can decode exactly what it displays.
 */
export function rasterizeQr(qr: QrMatrix, targetPx = 512): RasterizedQr {
  const total = qr.size + QUIET_ZONE * 2;
  const scale = Math.max(1, Math.floor(targetPx / total));
  const width = total * scale;
  const rgba = new Uint8ClampedArray(width * width * 4).fill(255);

  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (!qr.data[r * qr.size + c]) continue;
      const x0 = (c + QUIET_ZONE) * scale;
      const y0 = (r + QUIET_ZONE) * scale;
      for (let y = y0; y < y0 + scale; y++) {
        for (let x = x0; x < x0 + scale; x++) {
          const offset = (y * width + x) * 4;
          rgba[offset] = 0;
          rgba[offset + 1] = 0;
          rgba[offset + 2] = 0;
        }
      }
    }
  }
  return { width, height: width, rgba };
}

/** Draws a canonical raster without changing its pixels through CSS scaling. */
export function drawRaster(canvas: HTMLCanvasElement, raster: RasterizedQr): void {
  if (canvas.width !== raster.width || canvas.height !== raster.height) {
    canvas.width = raster.width;
    canvas.height = raster.height;
  }
  canvas.getContext("2d")!.putImageData(new ImageData(raster.rgba, raster.width, raster.height), 0, 0);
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
