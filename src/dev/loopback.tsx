import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import { FrameType } from "../protocol/constants";
import { drawQr, encodeQr } from "../io/qr-render";
import { PROFILES, type Profile } from "../m0/profiles";
import { SenderSession } from "../session/sender";
import { ReceiverSession } from "../session/receiver";
import { describeOutcome, type Progress } from "../session/common";
import { DEFAULT_LINK, SimLink, stepPair } from "./sim";

/**
 * Sender and receiver on one page, joined by a simulated camera link instead of
 * real cameras (docs/design.md §10, M1). The QR codes are drawn exactly as a
 * device would show them, so the whole protocol can be watched end to end.
 */

const RANDOM_SIZE = 200 * 1024;

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}

const randomU32 = () => crypto.getRandomValues(new Uint32Array(1))[0];

interface Run {
  sender: SenderSession;
  receiver: ReceiverSession;
  sToR: SimLink;
  rToS: SimLink;
  profile: Profile;
}

function formatProgress(p: Progress): string {
  if (p.totalBytes === 0) return "";
  const pct = ((p.bytes / p.totalBytes) * 100).toFixed(1);
  const eta = p.etaS === null ? "" : ` · ${Math.ceil(p.etaS)} s left`;
  return `${p.chunks}/${p.totalChunks} chunks · ${pct}% · ${(p.bps / 1024).toFixed(2)} KB/s${eta}`;
}

function QrView({ frame, profile }: { frame: Uint8Array | null; profile: Profile }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    if (!frame) {
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return;
    }
    // DATA uses the profile's fixed version; control frames use the smallest QR that fits.
    const isData = frame[1] === FrameType.Data;
    drawQr(canvas, encodeQr(frame, isData ? profile.version : undefined, isData ? profile.ecl : "M"));
  }, [frame, profile]);
  return <canvas ref={ref} class="qr-box" />;
}

export function Loopback({ onBack }: { onBack: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [profileId, setProfileId] = useState("balanced");
  const [loss, setLoss] = useState(20);
  const [corrupt, setCorrupt] = useState(2);
  const [latency, setLatency] = useState(DEFAULT_LINK.latencyMs);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [download, setDownload] = useState<string | null>(null);
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  const linkOpts = { ...DEFAULT_LINK, loss: loss / 100, corrupt: corrupt / 100, latencyMs: latency };

  const start = async () => {
    setError(null);
    const profile = PROFILES.find((p) => p.id === profileId)!;
    const bytes = file ? new Uint8Array(await file.arrayBuffer()) : randomBytes(RANDOM_SIZE);
    if (bytes.length === 0) return setError("The file is empty.");
    const name = file?.name ?? "random.bin";
    const now = performance.now();
    const sender = new SenderSession({ name, bytes, sha256: await sha256(bytes) }, { chunkSize: profile.chunkSize, randomU32 }, now);
    setRun({
      sender,
      receiver: new ReceiverSession(),
      sToR: new SimLink({ ...linkOpts }, Math.random),
      rToS: new SimLink({ ...linkOpts }, Math.random),
      profile,
    });
  };

  // Sliders apply to a running transfer too.
  useEffect(() => {
    if (!run) return;
    run.sToR.opts = { ...linkOpts };
    run.rToS.opts = { ...linkOpts };
  }, [run, loss, corrupt, latency]);

  useEffect(() => {
    if (!run) return;
    let raf = 0;
    let hashing = false;
    const loop = () => {
      const now = performance.now();
      stepPair(run.sender, run.receiver, run.sToR, run.rToS, now);
      const { receiver } = run;
      if (receiver.state === "verifying" && !hashing) {
        hashing = true;
        void sha256(receiver.assembled()!).then((digest) => {
          receiver.onHashComputed(digest, performance.now());
          const saved = receiver.savedFile();
          if (saved) setDownload(URL.createObjectURL(new Blob([saved as Uint8Array<ArrayBuffer>])));
          hashing = false;
        });
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const ui = setInterval(rerender, 100);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(ui);
    };
  }, [run]);

  useEffect(() => () => void (download && URL.revokeObjectURL(download)), [download]);

  const now = performance.now();
  const s = run?.sender;
  const r = run?.receiver;

  return (
    <main class="loopback">
      <header class="row">
        <button class="link" onClick={onBack}>
          ← Back
        </button>
        <h2>Loopback (dev)</h2>
      </header>
      <section class="controls">
        <label>
          File (default: {RANDOM_SIZE / 1024} KB of random data)
          <input type="file" onChange={(e) => setFile(e.currentTarget.files?.[0] ?? null)} />
        </label>
        <label>
          Profile
          <select value={profileId} onChange={(e) => setProfileId(e.currentTarget.value)} disabled={!!run}>
            {PROFILES.map((p) => (
              <option value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        <label>
          Camera frames lost: <b>{loss}%</b>
          <input type="range" min={0} max={90} value={loss} onInput={(e) => setLoss(Number(e.currentTarget.value))} />
        </label>
        <label>
          Camera frames damaged: <b>{corrupt}%</b>
          <input type="range" min={0} max={30} value={corrupt} onInput={(e) => setCorrupt(Number(e.currentTarget.value))} />
        </label>
        <label>
          Screen → camera delay: <b>{latency} ms</b>
          <input type="range" min={0} max={600} step={10} value={latency} onInput={(e) => setLatency(Number(e.currentTarget.value))} />
        </label>
        <div class="row">
          <button class="primary" onClick={start}>
            {run ? "Restart" : "Start"}
          </button>
          {run && <button onClick={() => setRun(null)}>Stop</button>}
        </div>
        {error && <p class="error">{error}</p>}
      </section>

      {run && s && r && (
        <div class="devices">
          <section class="device">
            <h3>Sender</h3>
            <QrView frame={s.currentFrame()} profile={run.profile} />
            <p class="state">{s.state}</p>
            <progress max={s.chunkCount} value={s.confirmed} />
            <p class="muted">{formatProgress(s.progress(now))}</p>
            {s.outcome && <p>{describeOutcome(s.outcome, "sender")}</p>}
            <p class="muted small">
              acks {s.stats.acks} · bad acks {s.stats.badAcks} · session {s.sessionId.toString(16)}
            </p>
            <div class="row">
              <button onClick={() => s.cancel(performance.now())}>Cancel</button>
              <label class="inline">
                <input type="checkbox" checked={run.rToS.blocked} onChange={(e) => (run.rToS.blocked = e.currentTarget.checked)} />
                Cover camera
              </label>
            </div>
          </section>

          <section class="device">
            <h3>Receiver</h3>
            <QrView frame={r.currentFrame()} profile={run.profile} />
            <p class="state">{r.state}</p>
            {r.state === "confirming" && r.offer && (
              <div class="offer">
                <p>
                  Receive <b>{r.offer.name}</b> ({(r.offer.fileSize / 1024).toFixed(1)} KB)?
                </p>
                <div class="row">
                  <button class="primary" onClick={() => r.accept(performance.now())}>
                    Accept
                  </button>
                  <button onClick={() => r.decline(performance.now())}>Decline</button>
                </div>
              </div>
            )}
            <progress max={r.offer?.chunkCount ?? 1} value={r.progress(now).chunks} />
            <p class="muted">{formatProgress(r.progress(now))}</p>
            {r.outcome && <p>{describeOutcome(r.outcome, "receiver")}</p>}
            {r.versionMismatch && <p class="error">The other device uses a different protocol version.</p>}
            <p class="muted small">
              data read {r.stats.dataRead} · repeats {r.stats.repeats} · bad CRC {r.stats.badCrc}
            </p>
            <div class="row">
              <button onClick={() => r.cancel(performance.now())}>Cancel</button>
              <label class="inline">
                <input type="checkbox" checked={run.sToR.blocked} onChange={(e) => (run.sToR.blocked = e.currentTarget.checked)} />
                Cover camera
              </label>
              {r.state === "done" && r.savedFile() && download && (
                <a href={download} download={r.offer?.name ?? "file"}>
                  Save file
                </a>
              )}
              {(r.state === "done" || r.state === "aborted") && (
                <button
                  onClick={() => {
                    r.reset();
                    setDownload(null);
                  }}
                >
                  Receive another
                </button>
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
