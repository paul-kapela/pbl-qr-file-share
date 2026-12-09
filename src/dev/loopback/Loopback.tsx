import { Fragment } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { drawRaster } from "../../io/qr-render";
import { M0ReceiverEndpoint, M0SenderEndpoint } from "../../m0/endpoints";
import { randomPayload } from "../../m0/payload";
import { PROFILES } from "../../m0/profiles";
import { LoopbackRuntime, type DebugPane, type LoopbackSnapshot } from "./runtime";
import "./style.css";

const TEST_SIZE = 1024 * 1024;

function QrPane({ title, pane }: { title: string; pane: DebugPane | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current && pane?.raster) drawRaster(canvas.current, pane.raster);
  }, [pane?.raster]);

  return (
    <section class="debug-pane">
      <h3>{title}</h3>
      {pane?.raster ? (
        <>
          <canvas ref={canvas} class="debug-qr" />
          <p class="muted debug-label">{pane.frame.label}</p>
        </>
      ) : (
        <div class="debug-placeholder">{pane?.frame.label ?? "Waiting to start"}</div>
      )}
      {pane?.error && <p class="error">{pane.error}</p>}
    </section>
  );
}

function Details({ title, values }: { title: string; values: Readonly<Record<string, string | number>> | null }) {
  if (!values) return null;
  return (
    <section class="debug-details">
      <h3>{title}</h3>
      <dl class="stats">
        {Object.entries(values).map(([key, value]) => (
          <Fragment key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

export default function Loopback({ onBack }: { onBack: () => void }) {
  const runtime = useRef<LoopbackRuntime | null>(null);
  const [profileId, setProfileId] = useState("fast");
  const [fps, setFps] = useState(10);
  const [file, setFile] = useState<File | null>(null);
  const [autoAccept, setAutoAccept] = useState(true);
  const [snapshot, setSnapshot] = useState<LoopbackSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const mounted = useRef(true);
  const startEpoch = useRef(0);
  const startingRef = useRef(false);
  const profile = PROFILES.find((candidate) => candidate.id === profileId)!;

  const stop = () => {
    startEpoch.current++;
    runtime.current?.dispose();
    runtime.current = null;
    startingRef.current = false;
    setStarting(false);
    setRunning(false);
    setSnapshot(null);
  };

  useEffect(() => {
    return () => {
      mounted.current = false;
      startEpoch.current++;
      runtime.current?.dispose();
      runtime.current = null;
    };
  }, []);

  const start = async () => {
    if (startingRef.current) return;
    runtime.current?.dispose();
    runtime.current = null;
    const epoch = ++startEpoch.current;
    startingRef.current = true;
    setStarting(true);
    setRunning(false);
    setError(null);
    setSnapshot(null);
    try {
      const data = file ? new Uint8Array(await file.arrayBuffer()) : randomPayload(TEST_SIZE);
      if (!mounted.current || epoch !== startEpoch.current) return;
      if (!data.length) throw new Error("The file is empty.");
      const sessionId = crypto.getRandomValues(new Uint32Array(1))[0];
      const sender = new M0SenderEndpoint({ data, profile, fps, sessionId });
      const receiver = new M0ReceiverEndpoint();
      const next = new LoopbackRuntime(sender, receiver, setSnapshot);
      runtime.current = next;
      next.start();
      setRunning(true);
    } catch (cause) {
      if (mounted.current && epoch === startEpoch.current) setError(String(cause));
    } finally {
      if (mounted.current && epoch === startEpoch.current) {
        startingRef.current = false;
        setStarting(false);
      }
    }
  };

  const back = () => {
    stop();
    onBack();
  };

  const active = running || starting;
  return (
    <main class="debug-loopback">
      <header class="debug-header">
        <button class="link" onClick={back}>
          ← Back
        </button>
        <div>
          <h2>Debug loopback</h2>
          <p class="muted">Renders QR pixels and decodes them with ZXing locally. No camera, network, or QR files.</p>
        </div>
      </header>

      <section class="debug-controls">
        <label>
          Profile
          <select disabled={active} value={profileId} onChange={(event) => setProfileId(event.currentTarget.value)}>
            {PROFILES.map((item) => (
              <option value={item.id}>{item.label}</option>
            ))}
          </select>
        </label>
        <label>
          Frames per second: <b>{fps}</b>
          <input disabled={active} type="range" min={2} max={20} value={fps} onInput={(event) => setFps(Number(event.currentTarget.value))} />
        </label>
        <label>
          File (optional; default is 1 MB random data)
          <input disabled={active} type="file" onChange={(event) => setFile(event.currentTarget.files?.[0] ?? null)} />
        </label>
        <label class="inline">
          <input disabled={active} type="checkbox" checked={autoAccept} onChange={(event) => setAutoAccept(event.currentTarget.checked)} />
          Auto-accept future invitations
        </label>
        <div class="row">
          {active ? <button onClick={stop}>Stop and reset</button> : <button class="primary" onClick={start}>Start loopback</button>}
        </div>
      </section>
      {!autoAccept && <p class="muted">Manual accept will apply when the shared receiver session gains INVITE support.</p>}
      {error && <p class="error">{error}</p>}

      <div class="debug-panes">
        <QrPane title="Sender display" pane={snapshot?.sender ?? null} />
        <QrPane title="Receiver display" pane={snapshot?.receiver ?? null} />
      </div>
      {snapshot && (
        <div class="debug-stats-grid">
          <Details title="Sender" values={snapshot.senderStats.detail} />
          <Details title="Receiver" values={snapshot.receiverStats.detail} />
          <Details title="Sender → receiver decoder" values={snapshot.senderToReceiver} />
          <Details title="Receiver → sender decoder" values={snapshot.receiverToSender} />
        </div>
      )}
    </main>
  );
}
