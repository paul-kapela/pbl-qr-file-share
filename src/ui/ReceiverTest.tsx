import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import { listCameras, openCamera, stopStream, type CameraInfo } from "../io/camera";
import { FrameDecoder } from "../io/decoder";
import { holdWakeLock } from "../io/wakelock";
import { M0ReceiverEndpoint } from "../m0/endpoints";

const CAMERA_KEY = "qrt.cameraId";

function loadCameraId(): string | undefined {
  try {
    return localStorage.getItem(CAMERA_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function saveCameraId(id: string): void {
  try {
    localStorage.setItem(CAMERA_KEY, id);
  } catch {
    /* storage unavailable: just don't remember */
  }
}

interface DecodeLoad {
  attempts: number[];
  totalMs: number;
  count: number;
}

export function ReceiverTest({ onBack }: { onBack: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const decoderRef = useRef<FrameDecoder | null>(null);
  const receiverRef = useRef<M0ReceiverEndpoint | null>(null);
  const receiver = (receiverRef.current ??= new M0ReceiverEndpoint());
  const load = useRef<DecodeLoad>({ attempts: [], totalMs: 0, count: 0 }).current;
  const lastHit = useRef(0);
  const [cameraId, setCameraId] = useState(loadCameraId);
  const [cameras, setCameras] = useState<CameraInfo[]>([]);
  const [tryHarder, setTryHarder] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    const releaseWakeLock = holdWakeLock();
    (async () => {
      try {
        stream = await openCamera(cameraId);
      } catch (err) {
        if (cameraId) return setCameraId(undefined); // remembered camera is gone, fall back to default
        return setError(`Camera unavailable: ${err}`);
      }
      if (cancelled) return stopStream(stream);
      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play().catch(() => {});
      setCameras(await listCameras());
      const decoder = new FrameDecoder(video, {
        onAttempt(ms) {
          load.attempts.push(performance.now());
          load.totalMs += ms;
          load.count++;
        },
        onDecoded(bytes, now) {
          if (receiver.onFrameDecoded(bytes, now)) lastHit.current = now;
        },
      });
      decoder.tryHarder = tryHarder;
      decoder.start();
      decoderRef.current = decoder;
    })();
    return () => {
      cancelled = true;
      decoderRef.current?.dispose();
      decoderRef.current = null;
      stopStream(stream);
      releaseWakeLock();
    };
  }, [cameraId, receiver]);

  useEffect(() => () => receiver.dispose(), [receiver]);

  useEffect(() => {
    if (decoderRef.current) decoderRef.current.tryHarder = tryHarder;
  }, [tryHarder]);

  useEffect(() => {
    const t = setInterval(rerender, 500);
    return () => clearInterval(t);
  }, []);

  const now = performance.now();
  load.attempts = load.attempts.filter((t) => now - t < 1000);
  const decodeMs = load.count ? load.totalMs / load.count : 0;
  const locked = now - lastHit.current < 500;
  const receiverStats = receiver.stats().detail;

  const summary = [
    `QR Transfer M0 result`,
    `device: ${navigator.userAgent}`,
    `camera: ${cameras.find((c) => c.deviceId === cameraId)?.label ?? "default"}`,
    `payload/frame: ${receiverStats.payloadBytes} B, tryHarder: ${tryHarder}`,
    `goodput: ${receiverStats.goodputKBps} KB/s`,
    `frame loss: ${receiverStats.lossPercent}% (${receiverStats.caught}/${receiverStats.shown} caught)`,
    `unique chunks: ${receiverStats.uniqueChunks}, decoded: ${receiverStats.decoded}, repeats: ${receiverStats.repeats}, bad CRC: ${receiverStats.badCrc}, foreign: ${receiverStats.foreign}`,
    `decoder: ${load.attempts.length} attempts/s, ${decodeMs.toFixed(1)} ms avg`,
  ].join("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Clipboard not available. Select the text below and copy it.");
    }
  };

  const reset = () => {
    receiver.reset();
    load.totalMs = 0;
    load.count = 0;
    rerender(0);
  };

  return (
    <main class="panel receiver">
      <button class="link" onClick={onBack}>
        ← Back
      </button>
      <div class={`preview ${locked ? "locked" : ""}`}>
        <video ref={videoRef} playsInline muted />
      </div>
      <div class="row">
        <select
          value={cameraId ?? ""}
          onChange={(e) => {
            const id = e.currentTarget.value;
            saveCameraId(id);
            setCameraId(id || undefined);
          }}
        >
          <option value="">Default camera</option>
          {cameras.map((c) => (
            <option value={c.deviceId}>{c.label}</option>
          ))}
        </select>
        <label class="inline">
          <input type="checkbox" checked={tryHarder} onChange={(e) => setTryHarder(e.currentTarget.checked)} />
          tryHarder
        </label>
      </div>
      {error && <p class="error">{error}</p>}
      <dl class="stats">
        <dt>Goodput</dt>
        <dd class="hero">{receiverStats.goodputKBps} KB/s</dd>
        <dt>Frame loss</dt>
        <dd>{receiverStats.lossPercent}%</dd>
        <dt>Unique chunks</dt>
        <dd>
          {receiverStats.uniqueChunks} ({receiverStats.payloadBytes} B each)
        </dd>
        <dt>Decoder</dt>
        <dd>
          {load.attempts.length}/s, {decodeMs.toFixed(1)} ms
        </dd>
        <dt>Bad CRC / foreign</dt>
        <dd>
          {receiverStats.badCrc} / {receiverStats.foreign}
        </dd>
      </dl>
      <div class="row">
        <button onClick={reset}>Reset</button>
        <button class="primary" onClick={copy}>
          {copied ? "Copied" : "Copy results"}
        </button>
      </div>
      <pre class="summary">{summary}</pre>
    </main>
  );
}
