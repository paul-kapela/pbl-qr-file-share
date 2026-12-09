import { useState } from "preact/hooks";
import { lazy, Suspense } from "preact/compat";
import { SenderTest } from "./SenderTest";
import { ReceiverTest } from "./ReceiverTest";

const Loopback = import.meta.env.DEV ? lazy(() => import("../dev/loopback/Loopback")) : null;
type Mode = "home" | "send" | "receive" | "loopback";

export function App() {
  const [mode, setMode] = useState<Mode>("home");
  const back = () => setMode("home");

  if (mode === "send") return <SenderTest onBack={back} />;
  if (mode === "receive") return <ReceiverTest onBack={back} />;
  if (mode === "loopback" && Loopback) return <Suspense fallback={<main class="panel">Loading loopback…</main>}><Loopback onBack={back} /></Suspense>;
  return (
    <main class="home">
      <h1>QR Transfer</h1>
      <p class="muted">Transfer files with two screens and front cameras. Every data QR waits for a matching ACK.</p>
      <button class="big" onClick={() => setMode("send")}>
        Send
        <small>Shows an invitation, then waits for ACKs from the receiver</small>
      </button>
      <button class="big" onClick={() => setMode("receive")}>
        Receive
        <small>Scan an invitation, accept it, and save a verified file</small>
      </button>
      {Loopback && <button class="big" onClick={() => setMode("loopback")}>
        Loopback (dev)
        <small>Run the same protocol through in-memory QR rendering and decoding</small>
      </button>}
    </main>
  );
}
