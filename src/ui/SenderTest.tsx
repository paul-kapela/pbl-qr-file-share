import { useEffect, useRef, useState } from "preact/hooks";
import { encodeData } from "../protocol/frames";
import { drawQr, encodeQr } from "../io/qr-render";
import { holdWakeLock } from "../io/wakelock";
import { PROFILES } from "../m0/profiles";

const TEST_SIZE = 1024 * 1024;

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  // getRandomValues fills at most 64 KiB per call.
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}

interface Running {
  data: Uint8Array;
  chunkSize: number;
  chunkCount: number;
  sessionId: number;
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
    const data = file ? new Uint8Array(await file.arrayBuffer()) : randomBytes(TEST_SIZE);
    if (data.length === 0) return setError("The file is empty.");
    const sessionId = crypto.getRandomValues(new Uint32Array(1))[0];
    setRun({ data, chunkSize: profile.chunkSize, chunkCount: Math.ceil(data.length / profile.chunkSize), sessionId });
  };

  useEffect(() => {
    if (!run) return;
    const releaseWakeLock = holdWakeLock();
    const interval = 1000 / fps;
    let index = -1;
    let loops = 0;
    let lastSwitch = -Infinity;
    let shownTimes: number[] = [];
    let renderTotal = 0;
    let renders = 0;
    let raf = 0;

    const show = (now: number) => {
      const next = (index + 1) % run.chunkCount;
      if (next === 0 && index >= 0) loops++;
      index = next;
      const t0 = performance.now();
      const start = index * run.chunkSize;
      const bytes = encodeData({
        sessionId: run.sessionId,
        chunkIndex: index,
        payload: run.data.subarray(start, start + run.chunkSize),
      });
      try {
        drawQr(canvasRef.current!, encodeQr(bytes, profile.version, profile.ecl));
      } catch (err) {
        setError(String(err));
        setRun(null);
        return false;
      }
      renderTotal += performance.now() - t0;
      renders++;
      shownTimes.push(now);
      return true;
    };

    const loop = (now: number) => {
      // 1 ms tolerance absorbs vsync jitter; resync instead of bursting if we fell far behind.
      if (now - lastSwitch >= interval - 1) {
        lastSwitch = now - lastSwitch > 2 * interval ? now : lastSwitch + interval;
        if (!show(now)) return;
      }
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
    };
  }, [run, fps, profile]);

  if (run) {
    return (
      <main class="sender-run">
        <canvas ref={canvasRef} class="qr" />
        <div class="bar">
          <span>
            chunk {live.index + 1}/{run.chunkCount} · loop {live.loops} · {live.fps} fps (target {fps}) · render{" "}
            {live.renderMs.toFixed(1)} ms
          </span>
          <button onClick={() => setRun(null)}>Stop</button>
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
