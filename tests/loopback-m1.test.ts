import { describe, expect, it } from "vitest";
import { decodeFrame } from "../src/protocol/frames";
import { LoopbackReceiverEndpoint, LoopbackSenderEndpoint } from "../src/dev/loopback/m1-endpoints";
import { PROFILES } from "../src/m0/profiles";

describe("M1 loopback endpoints", () => {
  it("uses the same INVITE, ACCEPT, and DATA session transitions as the real transfer", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
    const sender = new LoopbackSenderEndpoint({ name: "a.bin", bytes, sha256: digest }, PROFILES[1], 5000);
    const receiver = new LoopbackReceiverEndpoint(true, 5000);

    const invite = sender.currentFrame();
    expect(invite.kind).toBe("qr");
    if (invite.kind !== "qr") return;
    expect(decodeFrame(invite.bytes)).toMatchObject({ ok: true });
    receiver.onFrameDecoded(invite.bytes, 1);
    receiver.tick(2); // auto-accept invokes ReceiverSession.accept()

    const accept = receiver.currentFrame();
    expect(accept).toMatchObject({ kind: "qr", label: "Accept" });
    if (accept.kind !== "qr") return;
    sender.onFrameDecoded(accept.bytes, 3);
    const data = sender.currentFrame();
    expect(data).toMatchObject({ kind: "qr", label: "DATA" });
    if (data.kind === "qr") expect(data.version).toBe(PROFILES[1].version);
  });

  it("delegates transfer progress directly to its sessions", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
    const sender = new LoopbackSenderEndpoint({ name: "a.bin", bytes, sha256: digest }, PROFILES[1], 5000, 100);
    const receiver = new LoopbackReceiverEndpoint(false, 5000, 100);
    sender.tick(200);
    receiver.tick(200);
    expect(sender.stats().progress).toEqual(sender.session.progress(200));
    expect(receiver.stats().progress).toEqual(receiver.session.progress(200));
  });
});
