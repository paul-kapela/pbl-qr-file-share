import { useState } from "preact/hooks";
import { SenderTest } from "./SenderTest";
import { ReceiverTest } from "./ReceiverTest";
import { Loopback } from "../dev/loopback";

type Mode = "home" | "send" | "receive" | "loopback";

export function App() {
  const [mode, setMode] = useState<Mode>("home");
  const back = () => setMode("home");

  if (mode === "send") return <SenderTest onBack={back} />;
  if (mode === "receive") return <ReceiverTest onBack={back} />;
  if (mode === "loopback") return <Loopback onBack={back} />;
  return (
    <main class="home">
      <h1>QR Transfer</h1>
      <p class="muted">Send / Receive: one-way speed test (M0), open on two devices. Loopback: full protocol in simulation (M1).</p>
      <button class="big" onClick={() => setMode("send")}>
        Send
        <small>Shows a looping stream of QR codes</small>
      </button>
      <button class="big" onClick={() => setMode("receive")}>
        Receive
        <small>Reads the stream with the camera and measures speed</small>
      </button>
      <button class="big" onClick={() => setMode("loopback")}>
        Loopback (dev)
        <small>Full protocol on one page over a simulated camera link</small>
      </button>
    </main>
  );
}
