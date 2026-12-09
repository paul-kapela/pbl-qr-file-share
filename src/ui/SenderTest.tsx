import { useEffect, useRef, useState } from "preact/hooks";
import { drawQr, encodeQr } from "../io/qr-render";
import { holdWakeLock } from "../io/wakelock";
import { PROFILES } from "../m0/profiles";
import { M0SenderEndpoint } from "../m0/endpoints";
import { randomPayload } from "../m0/payload";

const TEST_SIZE = 1024 * 1024;

interface Running {
  chunkCount: number;
  endpoint: M0SenderEndpoint;
}

interface LiveStats {
  index: number;
  loops: number;
  fps: number;
  renderMs: number;
}

export function SenderTest({ onBack }: { onBack: () => void }) {
  const [profileId, setProfileId] = useState("fast");
  const [fps, setFps] = useState(10);
  const [file, setFile] = useState<File | null>(null);
  const [run, setRun] = useState<Running | null>(null);
  const [live, setLive] = useState<LiveStats>({ index: 0, loops: 0, fps: 0, renderMs: 0 });
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const profile = PROFILES.find((p) => p.id === profileId)!;

  const start = async () => {
    setError(null);
    const data = file ? new Uint8Array(await file.arrayBuffer()) : randomPayload(TEST_SIZE);
    if (data.length === 0) return setError("The file is empty.");
    const sessionId = crypto.getRandomValues(new Uint32Array(1))[0];
    setRun({
      chunkCount: Math.ceil(data.length / profile.chunkSize),
      endpoint: new M0SenderEndpoint({ data, profile, fps, sessionId }),
    });
  };

  useEffect(() => {
    if (!run) return;
    const releaseWakeLock = holdWakeLock();
    let index = 0;
    let loops = 0;
    let lastDisplayId = -1;
    let shownTimes: number[] = [];
    let renderTotal = 0;
    let renders = 0;
    let raf = 0;

    const show = (now: number) => {
      run.endpoint.tick(now);
      const frame = run.endpoint.currentFrame();
      if (frame.kind !== "qr" || frame.displayId === lastDisplayId) return true;
      const next = Number(run.endpoint.stats().detail.chunk) - 1;
      if (next === 0 && lastDisplayId >= 0) loops++;
      index = next;
      lastDisplayId = frame.displayId;
      const t0 = performance.now();
      try {
        drawQr(canvasRef.current!, encodeQr(frame.bytes, frame.version, frame.ecl));
      } catch (err) {
        setError(String(err));
        run.endpoint.dispose();
        setRun(null);
        return false;
      }
      renderTotal += performance.now() - t0;
      renders++;
      shownTimes.push(now);
      return true;
    };

    const loop = (now: number) => {
      if (!show(now)) return;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    const statsTimer = setInterval(() => {
      const now = performance.now();
      shownTimes = shownTimes.filter((t) => now - t < 1000);
      setLive({ index, loops, fps: shownTimes.length, renderMs: renders ? renderTotal / renders : 0 });
      renderTotal = 0;
      renders = 0;
    }, 500);

    return () => {
      cancelAnimationFrame(raf);
      clearInterval(statsTimer);
      releaseWakeLock();
      run.endpoint.dispose();
    };
  }, [run]);

  if (run) {
    return (
      <main class="sender-run">
        <canvas ref={canvasRef} class="qr" />
        <div class="bar">
          <span>
            chunk {live.index + 1}/{run.chunkCount} · loop {live.loops} · {live.fps} fps (target {fps}) · render{" "}
            {live.renderMs.toFixed(1)} ms
          </span>
          <button onClick={() => { run.endpoint.dispose(); setRun(null); }}>Stop</button>
        </div>
      </main>
    );
  }

  return (
    <main class="panel">
      <button class="link" onClick={onBack}>
        ← Back
      </button>
      <h2>Send test stream</h2>
      <label>
        Profile
        <select value={profileId} onChange={(e) => setProfileId(e.currentTarget.value)}>
          {PROFILES.map((p) => (
            <option value={p.id}>{p.label}</option>
          ))}
        </select>
      </label>
      <label>
        Frames per second: <b>{fps}</b>
        <input type="range" min={2} max={20} value={fps} onInput={(e) => setFps(Number(e.currentTarget.value))} />
      </label>
      <label>
        File (optional, default is 1 MB of random data)
        <input type="file" onChange={(e) => setFile(e.currentTarget.files?.[0] ?? null)} />
      </label>
      <p class="muted">
        Raw rate at this setting: {((profile.chunkSize * fps) / 1024).toFixed(1)} KB/s
      </p>
      {error && <p class="error">{error}</p>}
      <button class="primary" onClick={start}>
        Start
      </button>
    </main>
  );
}
