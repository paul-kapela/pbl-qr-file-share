import { useEffect, useRef } from "preact/hooks";
import { drawQr, encodeQr } from "../io/qr-render";
import { qrSpecForFrame } from "../io/qr-spec";
import type { Profile } from "../m0/profiles";

export function SessionQr({ frame, profile, className = "qr-box" }: { frame: Uint8Array | null; profile: Profile; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (!frame) {
      const ctx = canvas.getContext("2d")!;
      canvas.width = Math.max(1, canvas.clientWidth);
      canvas.height = Math.max(1, canvas.clientHeight);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return;
    }
    const spec = qrSpecForFrame(frame, profile);
    drawQr(canvas, encodeQr(frame, spec.version, spec.ecl));
  }, [frame, profile]);
  return <canvas ref={ref} class={className} />;
}
