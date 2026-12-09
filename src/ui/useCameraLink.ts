import { useEffect, useRef, useState } from "preact/hooks";
import { listCameras, openCamera, stopStream, type CameraInfo } from "../io/camera";
import { FrameDecoder } from "../io/decoder";
import type { PixelDecodeStats } from "../io/pixel-decoder";
import { decodeHeader } from "../protocol/frames";

const CAMERA_KEY = "qrt.cameraId";

function loadCamera(): string | undefined {
  try {
    return localStorage.getItem(CAMERA_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function saveCamera(id: string | undefined): void {
  try {
    if (id) localStorage.setItem(CAMERA_KEY, id);
    else localStorage.removeItem(CAMERA_KEY);
  } catch {
    // Storage is optional convenience only.
  }
}

export interface CameraLink {
  videoRef: { current: HTMLVideoElement | null };
  cameraId: string | undefined;
  cameras: CameraInfo[];
  tryHarder: boolean;
  setTryHarder(value: boolean): void;
  setCamera(id: string | undefined): void;
  retry(): void;
  locked: boolean;
  error: string | null;
  decoderStats: Readonly<PixelDecodeStats> | null;
}

/** Browser-only camera + ZXing lifecycle shared by the real sender and receiver. */
export function useCameraLink(
  onDecoded: (bytes: Uint8Array, now: number) => void,
  onHidden: () => void,
  onLost: () => void,
): CameraLink {
  const videoRef = useRef<HTMLVideoElement>(null);
  const decoderRef = useRef<FrameDecoder | null>(null);
  const decodedRef = useRef(onDecoded);
  const hiddenRef = useRef(onHidden);
  const lostRef = useRef(onLost);
  decodedRef.current = onDecoded;
  hiddenRef.current = onHidden;
  lostRef.current = onLost;
  const [cameraId, setCameraId] = useState(loadCamera);
  const [cameras, setCameras] = useState<CameraInfo[]>([]);
  const [tryHarder, setTryHarder] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [lastOurs, setLastOurs] = useState(0);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let decoder: FrameDecoder | null = null;
    let cancelled = false;
    let intentionalStop = false;
    const open = async () => {
      setError(null);
      try {
        stream = await openCamera(cameraId);
      } catch (cause) {
        if (!cancelled && cameraId) {
          saveCamera(undefined);
          setCameraId(undefined);
          return;
        }
        if (!cancelled) setError(`Camera unavailable: ${String(cause)}`);
        return;
      }
      if (cancelled) return stopStream(stream);
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play().catch(() => {});
      if (cancelled) return;
      setCameras(await listCameras().catch(() => []));
      const track = stream.getVideoTracks()[0];
      track?.addEventListener("ended", () => {
        if (!intentionalStop && !cancelled) {
          setError("Camera access was lost.");
          lostRef.current();
        }
      });
      decoder = new FrameDecoder(video, {
        onAttempt() {},
        onDecoded(bytes, now) {
          if (decodeHeader(bytes).ok) setLastOurs(now);
          decodedRef.current(bytes, now);
        },
        onError(message) {
          setError(message);
        },
      });
      decoder.tryHarder = tryHarder;
      decoder.start();
      decoderRef.current = decoder;
    };
    void open();
    return () => {
      cancelled = true;
      intentionalStop = true;
      decoder?.dispose();
      if (decoderRef.current === decoder) decoderRef.current = null;
      stopStream(stream);
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [cameraId, retryToken]);

  useEffect(() => {
    if (decoderRef.current) decoderRef.current.tryHarder = tryHarder;
  }, [tryHarder]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) hiddenRef.current();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  return {
    videoRef,
    cameraId,
    cameras,
    tryHarder,
    setTryHarder,
    setCamera(id) {
      saveCamera(id);
      setCameraId(id);
    },
    retry() {
      setRetryToken((value) => value + 1);
    },
    locked: performance.now() - lastOurs < 500,
    error,
    decoderStats: decoderRef.current?.stats() ?? null,
  };
}
