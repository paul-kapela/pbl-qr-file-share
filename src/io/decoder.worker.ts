import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";

// Load the WASM from our own bundle instead of the default CDN, so the app works offline.
prepareZXingModule({
  overrides: {
    locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path),
  },
});

export interface DecodeRequest {
  requestId?: number;
  frameId?: number;
  epoch?: number;
  width: number;
  height: number;
  pixels: ArrayBuffer;
  tryHarder: boolean;
}

export interface DecodeResponse {
  requestId?: number;
  frameId?: number;
  epoch?: number;
  bytes: Uint8Array | null;
  ms: number;
}

self.onmessage = async (e: MessageEvent<DecodeRequest>) => {
  const { width, height, pixels, tryHarder, requestId, frameId, epoch } = e.data;
  const t0 = performance.now();
  let bytes: Uint8Array | null = null;
  try {
    const results = await readBarcodes(new ImageData(new Uint8ClampedArray(pixels), width, height), {
      formats: ["QRCode"],
      maxNumberOfSymbols: 1,
      tryHarder,
    });
    const hit = results.find((r) => r.isValid);
    if (hit) bytes = hit.bytes.slice();
  } catch (err) {
    console.error("[decoder]", err);
  }
  const msg: DecodeResponse = { requestId, frameId, epoch, bytes, ms: performance.now() - t0 };
  // Typed via the DOM lib; at runtime `self` is the worker scope.
  (self as unknown as Worker).postMessage(msg, bytes ? [bytes.buffer] : []);
};
