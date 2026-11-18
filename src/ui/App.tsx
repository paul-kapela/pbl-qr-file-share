import { useState } from "preact/hooks";
import { SenderTest } from "./SenderTest";
import { ReceiverTest } from "./ReceiverTest";

type Mode = "home" | "send" | "receive";

export function App() {
  const [mode, setMode] = useState<Mode>("home");
  const back = () => setMode("home");

  if (mode === "send") return <SenderTest onBack={back} />;
  if (mode === "receive") return <ReceiverTest onBack={back} />;
  return (
    <main class="home">
      <h1>QR Transfer</h1>
      <p class="muted">Milestone 0: one-way speed test. Open this page on two devices.</p>
      <button class="big" onClick={() => setMode("send")}>
        Send
        <small>Shows a looping stream of QR codes</small>
      </button>
      <button class="big" onClick={() => setMode("receive")}>
        Receive
        <small>Reads the stream with the camera and measures speed</small>
      </button>
    </main>
  );
}
