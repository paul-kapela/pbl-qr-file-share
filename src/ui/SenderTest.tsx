import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import { AbortReason } from "../protocol/constants";
import { holdWakeLock } from "../io/wakelock";
import { PROFILES } from "../m0/profiles";
import { MAX_FILE_BYTES, TIMEOUT_PRESETS, WARN_FILE_BYTES } from "../session/limits";
import { SenderSession } from "../session/sender";
import { SessionQr } from "./SessionQr";
import { Diagnostics, TransferStats, decoderDetails } from "./TransferStats";
import { useCameraLink } from "./useCameraLink";

function randomU32(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

export function SenderTest({ onBack }: { onBack: () => void }) {
  const [profileId, setProfileId] = useState("balanced");
  const [timeoutMs, setTimeoutMs] = useState(5000);
  const [file, setFile] = useState<File | null>(null);
  const [session, setSession] = useState<SenderSession | null>(null);
  const sessionRef = useRef<SenderSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, refresh] = useReducer((value: number) => value + 1, 0);
  const epoch = useRef(0);
  sessionRef.current = session;
  const profile = PROFILES.find((candidate) => candidate.id === profileId)!;

  const camera = useCameraLink(
    (bytes, now) => {
      sessionRef.current?.onFrameDecoded(bytes, now);
      refresh(0);
    },
    () => {
      sessionRef.current?.abort(AbortReason.TabHidden, performance.now());
      refresh(0);
    },
    () => {
      sessionRef.current?.abort(AbortReason.CameraLost, performance.now());
      refresh(0);
    },
  );

  useEffect(() => {
    if (!session) return;
    const release = holdWakeLock();
    let raf = 0;
    let lastUi = 0;
    const loop = (now: number) => {
      session.tick(now);
      if (now - lastUi >= 150) {
        lastUi = now;
        refresh(0);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      release();
    };
  }, [session]);

  const start = async () => {
    if (!file) return setError("Choose a file first.");
    if (file.size === 0) return setError("The file is empty.");
    if (file.size > MAX_FILE_BYTES) return setError("Files larger than 64 MB are not supported.");
    const token = ++epoch.current;
    setBusy(true);
    setError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const digest = await sha256(bytes);
      if (token !== epoch.current) return;
      setSession(new SenderSession({ name: file.name, bytes, sha256: digest }, { chunkSize: profile.chunkSize, randomU32, timeoutMs }, performance.now()));
    } catch (cause) {
      if (token === epoch.current) setError(`Could not prepare file: ${String(cause)}`);
    } finally {
      if (token === epoch.current) setBusy(false);
    }
  };

  const stop = () => {
    epoch.current++;
    setSession(null);
    setError(null);
  };

  const now = performance.now();
  const progress = session?.progress(now);
  const active = session?.state === "transmitting" || session?.state === "awaitResult";
  return (
    <main class="transfer">
      <header class="transfer-header">
        <button class="link" onClick={() => {
          if (session && (session.state === "transmitting" || session.state === "awaitResult")) {
            session.cancel(performance.now());
            refresh(0);
            return;
          }
          stop();
          onBack();
        }}>← Back</button>
        <div><h2>Send file</h2><p class="muted">Keep both screens and front cameras facing each other.</p></div>
      </header>
      <div class={`camera-stage persistent-camera ${camera.locked ? "locked" : ""}`}><video ref={camera.videoRef} playsInline muted /><small>{camera.locked ? "QR detected" : "Aim camera at receiver QR"}</small></div>
      {!session ? (
        <section class="transfer-setup">
          <label>File<input type="file" onChange={(event) => setFile(event.currentTarget.files?.[0] ?? null)} /></label>
          {file && file.size > WARN_FILE_BYTES && <p class="muted">Large file: transfers above 10 MB may be slow.</p>}
          <label>Heartbeat timeout<select value={timeoutMs} onChange={(event) => setTimeoutMs(Number(event.currentTarget.value))}>{TIMEOUT_PRESETS.map((value) => <option value={value}>{value / 1000} seconds</option>)}</select></label>
          <details><summary>Advanced QR settings</summary><label>Profile<select value={profileId} onChange={(event) => setProfileId(event.currentTarget.value)}>{PROFILES.map((item) => <option value={item.id}>{item.label}</option>)}</select></label></details>
          {camera.error && <p class="error">{camera.error}</p>}
          <button onClick={camera.retry}>Retry camera</button>
          {error && <p class="error">{error}</p>}
          <button class="primary" disabled={busy || !!camera.error} onClick={start}>{busy ? "Preparing…" : "Show invitation"}</button>
        </section>
      ) : (
        <section class="transfer-stage">
          <div class="qr-stage"><SessionQr frame={session.currentFrame()} profile={profile} className="transfer-qr" /></div>
          <section class="transfer-status">
            <b>{session.state}</b>
            {progress && <><progress max={session.chunkCount} value={session.confirmed} /><TransferStats progress={progress} summary={session.summary} role="sender" timeoutMs={timeoutMs} /></>}
            <Diagnostics title="Sender diagnostics" values={{ "ACKs received": session.stats.acks, "bad ACKs": session.stats.badAcks, "DATA shown": session.stats.dataShown }} />
            <Diagnostics title="Camera decoder diagnostics" values={decoderDetails(camera.decoderStats)} />
            {session.versionMismatch && <p class="error">The other device uses a different protocol version.</p>}
            {camera.error && <p class="error">{camera.error}</p>}
            <div class="row"><button onClick={() => active ? session.cancel(performance.now()) : stop()}>{active ? "Cancel transfer" : "Choose another file"}</button><button onClick={camera.retry}>Retry camera</button></div>
          </section>
        </section>
      )}
      <CameraSettings camera={camera} disabled={!!session} />
    </main>
  );
}

function CameraSettings({ camera, disabled }: { camera: ReturnType<typeof useCameraLink>; disabled: boolean }) {
  return <section class="camera-settings"><label>Camera<select disabled={disabled} value={camera.cameraId ?? ""} onChange={(event) => camera.setCamera(event.currentTarget.value || undefined)}><option value="">Default front camera</option>{camera.cameras.map((item) => <option value={item.deviceId}>{item.label}</option>)}</select></label><label class="inline"><input disabled={disabled} type="checkbox" checked={camera.tryHarder} onChange={(event) => camera.setTryHarder(event.currentTarget.checked)} />Try harder</label></section>;
}
