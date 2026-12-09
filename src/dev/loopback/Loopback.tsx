import { useEffect, useRef, useState } from "preact/hooks";
import { drawRaster } from "../../io/qr-render";
import { randomPayload } from "../../m0/payload";
import { PROFILES } from "../../m0/profiles";
import { MAX_FILE_BYTES, WARN_FILE_BYTES } from "../../session/limits";
import { LoopbackReceiverEndpoint, LoopbackSenderEndpoint } from "./m1-endpoints";
import { LoopbackRuntime, type DebugPane, type LoopbackSnapshot } from "./runtime";
import { Diagnostics, TransferStats, decoderDetails } from "../../ui/TransferStats";
import { DEFAULT_LOOPBACK_IMPAIRMENTS } from "../link-impairment";
import "./style.css";

const TEST_SIZE = 1024 * 1024;

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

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

export default function Loopback({ onBack }: { onBack: () => void }) {
  const runtime = useRef<LoopbackRuntime | null>(null);
  const [profileId, setProfileId] = useState("balanced");
  const [timeoutMs, setTimeoutMs] = useState(5000);
  const [file, setFile] = useState<File | null>(null);
  const [autoAccept, setAutoAccept] = useState(true);
  const [executionMode, setExecutionMode] = useState<"automatic" | "manual">("automatic");
  const impairmentsRef = useRef({ ...DEFAULT_LOOPBACK_IMPAIRMENTS });
  const [loss, setLoss] = useState(impairmentsRef.current.loss * 100);
  const [corrupt, setCorrupt] = useState(impairmentsRef.current.corrupt * 100);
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
      if (data.length > MAX_FILE_BYTES) throw new Error("Files larger than 64 MB are not supported.");
      const digest = await sha256(data);
      if (!mounted.current || epoch !== startEpoch.current) return;
      const sender = new LoopbackSenderEndpoint({ name: file?.name ?? "random.bin", bytes: data, sha256: digest }, profile, timeoutMs);
      const receiver = new LoopbackReceiverEndpoint(autoAccept, timeoutMs);
      const next = new LoopbackRuntime(sender, receiver, setSnapshot, impairmentsRef.current);
      runtime.current = next;
      next.start(executionMode);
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
  const changeLoss = (value: number) => {
    setLoss(value);
    impairmentsRef.current = { ...impairmentsRef.current, loss: value / 100 };
    runtime.current?.setImpairments(impairmentsRef.current);
  };
  const changeCorrupt = (value: number) => {
    setCorrupt(value);
    impairmentsRef.current = { ...impairmentsRef.current, corrupt: value / 100 };
    runtime.current?.setImpairments(impairmentsRef.current);
  };
  return (
    <main class="debug-loopback">
      <header class="debug-header">
        <button class="link" onClick={back}>
          ← Back
        </button>
        <div>
          <h2>Debug loopback</h2>
          <p class="muted">Uses the same M1 sessions as Send/Receive: QR pixels are rendered and decoded locally with ZXing.</p>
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
        <label>Heartbeat timeout<select disabled={active} value={timeoutMs} onChange={(event) => setTimeoutMs(Number(event.currentTarget.value))}><option value={3000}>3 seconds</option><option value={5000}>5 seconds</option><option value={10000}>10 seconds</option><option value={15000}>15 seconds</option></select></label>
        <label>
          File (optional; default is 1 MB random data)
          <input disabled={active} type="file" onChange={(event) => setFile(event.currentTarget.files?.[0] ?? null)} />
        </label>
        {file && file.size > WARN_FILE_BYTES && <p class="muted">Large file: transfers above 10 MB may be slow.</p>}
        <label class="inline">
          <input disabled={active} type="checkbox" checked={autoAccept} onChange={(event) => setAutoAccept(event.currentTarget.checked)} />
          Auto-accept invitation
        </label>
        <label>
          Execution
          <select disabled={active} value={executionMode} onChange={(event) => setExecutionMode(event.currentTarget.value as "automatic" | "manual")}>
            <option value="automatic">Automatic</option>
            <option value="manual">Manual stepping</option>
          </select>
        </label>
        <label>
          Camera frames lost: <b>{loss}%</b>
          <input type="range" min="0" max="90" value={loss} onInput={(event) => changeLoss(Number(event.currentTarget.value))} />
        </label>
        <label>
          Camera frames damaged: <b>{corrupt}%</b>
          <input type="range" min="0" max="30" value={corrupt} onInput={(event) => changeCorrupt(Number(event.currentTarget.value))} />
        </label>
        <div class="row">
          {active ? <button onClick={stop}>Stop and reset</button> : <button class="primary" onClick={start}>Start loopback</button>}
        </div>
      </section>
      {error && <p class="error">{error}</p>}

      {snapshot?.receiverOffer && (
        <section class="debug-confirm">
          <b>Receiver confirmation required</b>
          <span>{snapshot.receiverOffer.name} ({(snapshot.receiverOffer.size / 1024).toFixed(1)} KB)</span>
          <div class="row"><button class="primary" onClick={() => runtime.current?.acceptReceiver()}>Accept</button><button onClick={() => runtime.current?.declineReceiver()}>Decline</button></div>
        </section>
      )}
      {snapshot?.mode === "manual" && (
        <section class="debug-step">
          <p class="muted">Step {snapshot.step} · next: {snapshot.nextDirection} → {snapshot.nextDirection === "sender" ? "receiver" : "sender"}</p>
          <button class="primary" disabled={snapshot.stepPending} onClick={() => runtime.current?.step()}>
            {snapshot.stepPending ? "Decoding…" : `Step: ${snapshot.nextDirection} → ${snapshot.nextDirection === "sender" ? "receiver" : "sender"}`}
          </button>
        </section>
      )}

      <div class="debug-panes">
        <QrPane title="Sender display" pane={snapshot?.sender ?? null} />
        <QrPane title="Receiver display" pane={snapshot?.receiver ?? null} />
      </div>
      {snapshot && (
        <div class="debug-stats-grid">
          {snapshot.senderStats.progress && <TransferStats progress={snapshot.senderStats.progress} summary={snapshot.senderStats.summary ?? null} role="sender" timeoutMs={timeoutMs} simulated={snapshot.mode === "manual"} />}
          {snapshot.receiverStats.progress && <TransferStats progress={snapshot.receiverStats.progress} summary={snapshot.receiverStats.summary ?? null} role="receiver" timeoutMs={timeoutMs} simulated={snapshot.mode === "manual"} />}
          <Diagnostics title="Sender diagnostics" values={snapshot.senderStats.detail} />
          <Diagnostics title="Receiver diagnostics" values={snapshot.receiverStats.detail} />
          <Diagnostics title="Sender → receiver decoder" values={decoderDetails(snapshot.senderToReceiver)} />
          <Diagnostics title="Receiver → sender decoder" values={decoderDetails(snapshot.receiverToSender)} />
          <Diagnostics title="Sender → receiver simulated camera" values={impairmentDetails(snapshot.senderToReceiverImpairment)} />
          <Diagnostics title="Receiver → sender simulated camera" values={impairmentDetails(snapshot.receiverToSenderImpairment)} />
        </div>
      )}
    </main>
  );
}

function impairmentDetails(stats: { lost: number; damaged: number }): Record<string, number> {
  return { "frames lost": stats.lost, "frames damaged": stats.damaged };
}
