import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import { AbortReason } from "../protocol/constants";
import { holdWakeLock } from "../io/wakelock";
import { PROFILES } from "../m0/profiles";
import { TIMEOUT_PRESETS, WARN_FILE_BYTES } from "../session/limits";
import { ReceiverSession } from "../session/receiver";
import { SessionQr } from "./SessionQr";
import { Diagnostics, TransferStats, decoderDetails } from "./TransferStats";
import { useCameraLink } from "./useCameraLink";


async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

function safeName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f-\u009f/\\<>:"|?*\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().replace(/^\.+|\.+$/g, "");
  return cleaned && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned) ? cleaned : "received-file";
}

export function ReceiverTest({ onBack }: { onBack: () => void }) {
  const [timeoutMs, setTimeoutMs] = useState(5000);
  const [session, setSession] = useState(() => new ReceiverSession({ timeoutMs }));
  const sessionRef = useRef(session);
  const [download, setDownload] = useState<string | null>(null);
  const [downloadName, setDownloadName] = useState("received-file");
  const [hashing, setHashing] = useState(false);
  const [, refresh] = useReducer((value: number) => value + 1, 0);
  const hashEpoch = useRef(0);
  sessionRef.current = session;
  const profile = PROFILES.find((candidate) => candidate.id === "balanced")!;

  const camera = useCameraLink(
    (bytes, now) => { sessionRef.current.onFrameDecoded(bytes, now); refresh(0); },
    () => { sessionRef.current.abort(AbortReason.TabHidden, performance.now()); refresh(0); },
    () => { sessionRef.current.abort(AbortReason.CameraLost, performance.now()); refresh(0); },
  );

  useEffect(() => {
    const release = holdWakeLock();
    let raf = 0;
    let lastUi = 0;
    const loop = (now: number) => {
      session.tick(now);
      if (session.state === "verifying" && !hashing) {
        const bytes = session.assembled();
        if (bytes) {
          const token = ++hashEpoch.current;
          setHashing(true);
          void sha256(bytes).then((digest) => {
            if (token === hashEpoch.current && sessionRef.current === session && session.state === "verifying") {
              session.onHashComputed(digest, performance.now());
              const saved = session.savedFile();
              if (saved) {
                setDownload((previous) => {
                  if (previous) URL.revokeObjectURL(previous);
                  return URL.createObjectURL(new Blob([saved as Uint8Array<ArrayBuffer>], { type: "application/octet-stream" }));
                });
                setDownloadName(safeName(session.offer?.name ?? "received-file"));
              }
              refresh(0);
            }
            if (token === hashEpoch.current) setHashing(false);
          }).catch(() => {
            if (token === hashEpoch.current && sessionRef.current === session) {
              session.abort(AbortReason.ChecksumFailed, performance.now());
              setHashing(false);
              refresh(0);
            }
          });
        }
      }
      if (now - lastUi >= 150) { lastUi = now; refresh(0); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); release(); };
  }, [session, hashing]);

  useEffect(() => () => { if (download) URL.revokeObjectURL(download); }, [download]);
  useEffect(() => () => { hashEpoch.current++; }, []);

  const reset = () => {
    hashEpoch.current++;
    setHashing(false);
    if (download) URL.revokeObjectURL(download);
    setDownload(null);
    session.reset();
    refresh(0);
  };
  const changeTimeout = (value: number) => {
    if (session.state !== "scanning") return;
    hashEpoch.current++;
    setTimeoutMs(value);
    setSession(new ReceiverSession({ timeoutMs: value }));
  };
  const now = performance.now();
  const progress = session.progress(now);
  const active = session.state !== "scanning" && session.state !== "confirming" && session.state !== "done" && session.state !== "aborted";
  return (
    <main class="transfer">
      <header class="transfer-header"><button class="link" onClick={() => {
        if (active || session.state === "confirming") {
          hashEpoch.current++;
          session.cancel(performance.now());
          refresh(0);
          return;
        }
        onBack();
      }}>← Back</button><div><h2>Receive file</h2><p class="muted">Point the front camera at the sender's QR code.</p></div></header>
      <section class="transfer-stage">
        <div class="qr-stage"><SessionQr frame={session.currentFrame()} profile={profile} className="transfer-qr" /></div>
        <div class={`camera-stage ${camera.locked ? "locked" : ""}`}><video ref={camera.videoRef} playsInline muted /><small>{camera.locked ? "QR detected" : "Looking for sender QR"}</small></div>
        <section class="transfer-status">
          <b>{session.state}{hashing ? " · verifying file…" : ""}</b>
          {session.state === "confirming" && session.offer && <div class="offer"><p>Receive <b>{safeName(session.offer.name)}</b> ({(session.offer.fileSize / 1024 / 1024).toFixed(2)} MB)?</p>{session.offer.fileSize > WARN_FILE_BYTES && <p class="muted">Large transfer: this may be slow.</p>}<div class="row"><button class="primary" onClick={() => { session.accept(performance.now()); refresh(0); }}>Accept</button><button onClick={() => { session.decline(performance.now()); refresh(0); }}>Decline</button></div></div>}
          <progress max={progress.totalChunks || 1} value={progress.chunks} />
          <TransferStats progress={progress} summary={session.summary} role="receiver" timeoutMs={timeoutMs} />
          <Diagnostics title="Receiver diagnostics" values={{ "DATA read": session.stats.dataRead, repeats: session.stats.repeats, "bad CRC": session.stats.badCrc }} />
          <Diagnostics title="Camera decoder diagnostics" values={decoderDetails(camera.decoderStats)} />
          {session.versionMismatch && <p class="error">The other device uses a different protocol version.</p>}
          {camera.error && <p class="error">{camera.error}</p>}
          <div class="row">{active && <button onClick={() => { session.cancel(performance.now()); refresh(0); }}>Cancel transfer</button>}{(session.state === "done" || session.state === "aborted") && <button onClick={reset}>Receive another</button>}{download && session.savedFile() && <a href={download} download={downloadName}>Save file</a>}<button onClick={camera.retry}>Retry camera</button></div>
        </section>
      </section>
      <section class="camera-settings"><label>Camera<select disabled={active} value={camera.cameraId ?? ""} onChange={(event) => camera.setCamera(event.currentTarget.value || undefined)}><option value="">Default front camera</option>{camera.cameras.map((item) => <option value={item.deviceId}>{item.label}</option>)}</select></label><label>Heartbeat timeout<select disabled={session.state !== "scanning"} value={timeoutMs} onChange={(event) => changeTimeout(Number(event.currentTarget.value))}>{TIMEOUT_PRESETS.map((value) => <option value={value}>{value / 1000} seconds</option>)}</select></label><label class="inline"><input type="checkbox" checked={camera.tryHarder} onChange={(event) => camera.setTryHarder(event.currentTarget.checked)} />Try harder</label></section>
    </main>
  );
}
