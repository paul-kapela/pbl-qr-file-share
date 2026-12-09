import { describe, expect, it } from "vitest";
import { AbortReason, FrameType } from "../src/protocol/constants";
import { dataFrameCrc, encodeControl, encodeData } from "../src/protocol/frames";
import { SenderSession } from "../src/session/sender";
import { MAX_RECEIVE_BYTES, ReceiverSession } from "../src/session/receiver";
import { DEFAULT_LINK, SimLink, seededRandom, stepPair, type LinkOptions } from "../src/dev/sim";

const STEP = 1000 / 120;

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

function randomFile(size: number, seed: number): Uint8Array {
  const rand = seededRandom(seed);
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (rand() * 256) | 0;
  return out;
}

interface Setup {
  size?: number;
  chunkSize?: number;
  link?: Partial<LinkOptions>;
  seed?: number;
  autoAccept?: boolean;
  /** Hash as soon as the receiver is verifying. Off to feed a wrong digest by hand. */
  autoHash?: boolean;
}

async function setup({ size = 20_000, chunkSize = 1250, link = {}, seed = 1, autoAccept = true, autoHash = true }: Setup = {}) {
  const rand = seededRandom(seed);
  const bytes = randomFile(size, seed + 1);
  const sender = new SenderSession(
    { name: "test.bin", bytes, sha256: await sha256(bytes) },
    { chunkSize, randomU32: () => (rand() * 2 ** 32) >>> 0 },
    0,
  );
  const receiver = new ReceiverSession();
  const opts = { ...DEFAULT_LINK, ...link };
  const sToR = new SimLink({ ...opts }, rand);
  const rToS = new SimLink({ ...opts }, rand);
  let now = 0;
  let hashing = false;

  /** Runs until `done()` or `limitMs` of simulated time. */
  const run = async (done: () => boolean, limitMs: number) => {
    const end = now + limitMs;
    while (now < end && !done()) {
      now += STEP;
      stepPair(sender, receiver, sToR, rToS, now);
      if (autoAccept && receiver.state === "confirming") receiver.accept(now);
      if (autoHash && receiver.state === "verifying" && !hashing) {
        hashing = true;
        const digest = await sha256(receiver.assembled()!);
        receiver.onHashComputed(digest, now);
        hashing = false;
      }
    }
  };
  return { bytes, sender, receiver, sToR, rToS, run, now: () => now };
}

const finished = (s: SenderSession) => () => s.outcome !== null && s.state === "inviting";

describe("stop-and-wait transfer", () => {
  it("delivers a small file over a clean link", async () => {
    const t = await setup();
    await t.run(finished(t.sender), 60_000);
    expect(t.sender.outcome).toEqual({ kind: "success" });
    expect(t.receiver.state).toBe("done");
    expect(t.receiver.savedFile()).toEqual(t.bytes);
    // Each chunk is shown once. The last ACK may be replaced by RESULT if the receiver verifies quickly.
    expect(t.sender.stats.dataShown).toBe(t.sender.chunkCount);
    expect(t.sender.stats.acks).toBeGreaterThanOrEqual(t.sender.chunkCount - 1);
  });

  it("delivers 10 MB intact at 30% loss in both directions", async () => {
    const t = await setup({ size: 10 * 1024 * 1024, link: { loss: 0.3, corrupt: 0.02 }, seed: 7 });
    await t.run(finished(t.sender), 3 * 3600_000);
    expect(t.sender.outcome).toEqual({ kind: "success" });
    expect(t.receiver.savedFile()).toEqual(t.bytes);
    expect(t.receiver.stats.badCrc).toBeGreaterThan(0);
    // Chunks only advance on a matching ACK, so each one was shown exactly once.
    expect(t.sender.stats.dataShown).toBe(t.sender.chunkCount);
  }, 120_000);

  it("works when the last chunk is shorter than chunkSize", async () => {
    const t = await setup({ size: 1250 * 3 + 7 });
    await t.run(finished(t.sender), 60_000);
    expect(t.receiver.savedFile()).toEqual(t.bytes);
  });

  it("resumes after the camera is covered for less than the timeout (US-3)", async () => {
    const t = await setup({ size: 50_000 });
    await t.run(() => t.sender.confirmed >= 10, 60_000);
    t.sToR.blocked = t.rToS.blocked = true;
    await t.run(() => false, 4000);
    expect(t.sender.state).toBe("transmitting");
    expect(t.receiver.state).toBe("receiving");
    t.sToR.blocked = t.rToS.blocked = false;
    await t.run(finished(t.sender), 60_000);
    expect(t.sender.outcome).toEqual({ kind: "success" });
    expect(t.receiver.savedFile()).toEqual(t.bytes);
  });

  it("aborts both sides when the camera is covered past the timeout (US-4)", async () => {
    const t = await setup({ size: 50_000 });
    await t.run(() => t.sender.confirmed >= 10, 60_000);
    t.sToR.blocked = t.rToS.blocked = true;
    const firstSession = t.sender.sessionId;
    await t.run(() => t.sender.state === "aborted" && t.receiver.state === "aborted", 6000);
    expect(t.sender.outcome).toEqual({ kind: "aborted", reason: AbortReason.Timeout, byPeer: false });
    expect(t.receiver.outcome).toEqual({ kind: "aborted", reason: AbortReason.Timeout, byPeer: false });
    expect(t.receiver.progress(t.now()).chunks).toBe(0); // partial data dropped (FR-C6)
    // Both go back to their start screens; the sender has a fresh invite.
    await t.run(() => t.sender.state === "inviting" && t.receiver.state === "scanning", 3000);
    expect(t.sender.state).toBe("inviting");
    expect(t.sender.sessionId).not.toBe(firstSession);
    expect(t.receiver.state).toBe("scanning");
  });

  it("a one-way blackout aborts the blind side, then the other reads ABORT", async () => {
    const t = await setup({ size: 50_000 });
    await t.run(() => t.sender.confirmed >= 5, 60_000);
    t.rToS.blocked = true; // sender can't see ACKs, receiver still sees DATA
    await t.run(() => t.sender.state === "aborted", 6000);
    expect(t.sender.outcome).toMatchObject({ reason: AbortReason.Timeout, byPeer: false });
    t.rToS.blocked = false;
    // The receiver now sees ABORT on the sender's screen.
    await t.run(() => t.receiver.state === "aborted", 1000);
    expect(t.receiver.outcome).toEqual({ kind: "aborted", reason: AbortReason.Timeout, byPeer: true });
  });

  it("sender cancel is seen by the receiver", async () => {
    const t = await setup({ size: 50_000 });
    await t.run(() => t.sender.confirmed >= 3, 60_000);
    t.sender.cancel(t.now());
    await t.run(() => t.receiver.state === "aborted", 1000);
    expect(t.receiver.outcome).toEqual({ kind: "aborted", reason: AbortReason.Cancelled, byPeer: true });
  });

  it("receiver cancel is seen by the sender", async () => {
    const t = await setup({ size: 50_000 });
    await t.run(() => t.sender.confirmed >= 3, 60_000);
    t.receiver.cancel(t.now());
    await t.run(() => t.sender.state === "aborted", 1000);
    expect(t.sender.outcome).toEqual({ kind: "aborted", reason: AbortReason.Cancelled, byPeer: true });
  });

  it("reports a checksum mismatch and saves nothing (US-5)", async () => {
    const t = await setup({ autoHash: false });
    await t.run(() => t.receiver.state === "verifying", 60_000);
    t.receiver.onHashComputed(new Uint8Array(32), t.now());
    expect(t.receiver.outcome).toEqual({ kind: "failed" });
    expect(t.receiver.savedFile()).toBeNull();
    await t.run(finished(t.sender), 10_000);
    expect(t.sender.outcome).toEqual({ kind: "failed" });
  });
});

describe("handshake", () => {
  it("invite stays up until accepted and never times out (US-1)", async () => {
    const t = await setup({ autoAccept: false });
    await t.run(() => false, 30_000);
    expect(t.sender.state).toBe("inviting");
    expect(t.receiver.state).toBe("confirming");
    expect(t.receiver.offer).toMatchObject({ name: "test.bin", fileSize: 20_000 });
  });

  it("declining is silent and forgotten once the invite is out of sight (FR-R2)", async () => {
    const t = await setup({ autoAccept: false });
    await t.run(() => t.receiver.state === "confirming", 5000);
    t.receiver.decline(t.now());
    await t.run(() => false, 10_000);
    // Invite still in view: no new prompt, sender still waiting.
    expect(t.receiver.state).toBe("scanning");
    expect(t.sender.state).toBe("inviting");
    t.sToR.blocked = true;
    await t.run(() => false, 3500);
    t.sToR.blocked = false;
    await t.run(() => t.receiver.state === "confirming", 2000);
    expect(t.receiver.state).toBe("confirming");
  });

  it("ignores frames from another session", () => {
    const r = new ReceiverSession();
    const invite = encodeControl({
      type: FrameType.Invite,
      sessionId: 1,
      fileSize: 10,
      chunkSize: 10,
      chunkCount: 1,
      sha256: new Uint8Array(32),
      name: "a",
    });
    r.onFrameDecoded(invite, 0);
    r.accept(0);
    r.onFrameDecoded(encodeData({ sessionId: 2, chunkIndex: 0, payload: new Uint8Array(10) }), 10);
    expect(r.state).toBe("accepting");
    r.onFrameDecoded(encodeData({ sessionId: 1, chunkIndex: 0, payload: new Uint8Array(10) }), 20);
    expect(r.state).toBe("verifying");
  });

  it("sender does not advance on an ACK with the wrong CRC", async () => {
    const bytes = new Uint8Array(3000);
    const s = new SenderSession({ name: "x", bytes, sha256: await sha256(bytes) }, { chunkSize: 1000, randomU32: () => 5 }, 0);
    s.onFrameDecoded(encodeControl({ type: FrameType.Accept, sessionId: 5 }), 1);
    expect(s.state).toBe("transmitting");
    s.onFrameDecoded(encodeControl({ type: FrameType.Ack, sessionId: 5, chunkIndex: 0, dataCrc: 123 }), 2);
    expect(s.confirmed).toBe(0);
    expect(s.stats.badAcks).toBe(1);
  });

  it("flags a peer with another protocol version (FR-C3)", () => {
    const r = new ReceiverSession();
    const frame = encodeControl({ type: FrameType.Accept, sessionId: 1 });
    frame[0] = 0xa2;
    r.onFrameDecoded(frame, 0);
    expect(r.versionMismatch).toBe(true);
  });

  it("rejects empty files", () => {
    expect(() => new SenderSession({ name: "e", bytes: new Uint8Array(0), sha256: new Uint8Array(32) }, { chunkSize: 100, randomU32: () => 1 }, 0)).toThrow();
  });

  it("rejects an oversized invite before allocating receiver storage", () => {
    const r = new ReceiverSession();
    r.onFrameDecoded(encodeControl({
      type: FrameType.Invite,
      sessionId: 1,
      fileSize: MAX_RECEIVE_BYTES + 1,
      chunkSize: 1250,
      chunkCount: Math.ceil((MAX_RECEIVE_BYTES + 1) / 1250),
      sha256: new Uint8Array(32),
      name: "too-large.bin",
    }), 0);
    expect(r.state).toBe("scanning");
  });
});

describe("transfer statistics", () => {
  it("uses payload-only sender timing and freezes it after the final ACK", async () => {
    const bytes = new Uint8Array(20);
    const sender = new SenderSession(
      { name: "stats.bin", bytes, sha256: await sha256(bytes) },
      { chunkSize: 10, randomU32: () => 9 },
      0,
    );
    sender.onFrameDecoded(encodeControl({ type: FrameType.Accept, sessionId: 9 }), 100);
    sender.onFrameDecoded(encodeControl({ type: FrameType.Ack, sessionId: 9, chunkIndex: 0, dataCrc: dataFrameCrc(sender.currentFrame()!) }), 200);
    expect(sender.progress(200)).toMatchObject({ chunks: 1, bytes: 10, elapsedMs: 100, averageBps: 100, percent: 50, etaS: 0.1 });
    sender.onFrameDecoded(encodeControl({ type: FrameType.Ack, sessionId: 9, chunkIndex: 1, dataCrc: dataFrameCrc(sender.currentFrame()!) }), 300);
    expect(sender.progress(10_000)).toMatchObject({ chunks: 2, bytes: 20, elapsedMs: 200, averageBps: 100, complete: true, etaS: null });
    sender.onFrameDecoded(encodeControl({ type: FrameType.Result, sessionId: 9, ok: true }), 10_000);
    expect(sender.summary?.progress).toMatchObject({ bytes: 20, elapsedMs: 200, averageBps: 100, complete: true });
  });

  it("starts receiver timing at acceptance and preserves an aborted partial summary", () => {
    const receiver = new ReceiverSession();
    receiver.onFrameDecoded(encodeControl({
      type: FrameType.Invite,
      sessionId: 1,
      fileSize: 20,
      chunkSize: 10,
      chunkCount: 2,
      sha256: new Uint8Array(32),
      name: "stats.bin",
    }), 0);
    receiver.accept(100);
    receiver.onFrameDecoded(encodeData({ sessionId: 1, chunkIndex: 0, payload: new Uint8Array(10) }), 200);
    expect(receiver.progress(200)).toMatchObject({ chunks: 1, bytes: 10, elapsedMs: 100, averageBps: 100, percent: 50, etaS: 0.1 });
    receiver.abort(AbortReason.Cancelled, 250);
    expect(receiver.progress(250).bytes).toBe(0); // FR-C6 data was discarded
    expect(receiver.summary).toMatchObject({ outcome: { kind: "aborted", reason: AbortReason.Cancelled, byPeer: false }, progress: { chunks: 1, bytes: 10, elapsedMs: 150, averageBps: 66.66666666666667 } });
  });

  it("freezes receiver speed when the final unique DATA chunk arrives", () => {
    const receiver = new ReceiverSession();
    receiver.onFrameDecoded(encodeControl({
      type: FrameType.Invite,
      sessionId: 1,
      fileSize: 10,
      chunkSize: 10,
      chunkCount: 1,
      sha256: new Uint8Array(32),
      name: "stats.bin",
    }), 0);
    receiver.accept(100);
    receiver.onFrameDecoded(encodeData({ sessionId: 1, chunkIndex: 0, payload: new Uint8Array(10) }), 300);
    expect(receiver.progress(10_000)).toMatchObject({ bytes: 10, elapsedMs: 200, averageBps: 50, complete: true, etaS: null });
  });

  it("resets sender diagnostics and the previous summary at the next ACCEPT", async () => {
    const bytes = new Uint8Array(20);
    const sender = new SenderSession(
      { name: "stats.bin", bytes, sha256: await sha256(bytes) },
      { chunkSize: 10, randomU32: () => 9, abortShowMs: 0 },
      0,
    );
    sender.onFrameDecoded(encodeControl({ type: FrameType.Accept, sessionId: 9 }), 10);
    sender.onFrameDecoded(encodeControl({ type: FrameType.Ack, sessionId: 9, chunkIndex: 0, dataCrc: 0 }), 20);
    expect(sender.stats.badAcks).toBe(1);
    sender.abort(AbortReason.Cancelled, 30);
    expect(sender.summary).not.toBeNull();
    sender.tick(30);
    sender.onFrameDecoded(encodeControl({ type: FrameType.Accept, sessionId: sender.sessionId }), 40);
    expect(sender.stats).toEqual({ acks: 0, badAcks: 0, dataShown: 1 });
    expect(sender.summary).toBeNull();
  });

  it("resets receiver diagnostics and the previous summary at the next acceptance", () => {
    const receiver = new ReceiverSession();
    const invite = (sessionId: number) => encodeControl({
      type: FrameType.Invite,
      sessionId,
      fileSize: 10,
      chunkSize: 10,
      chunkCount: 1,
      sha256: new Uint8Array(32),
      name: "stats.bin",
    });
    receiver.onFrameDecoded(invite(1), 0);
    receiver.accept(1);
    receiver.onFrameDecoded(encodeData({ sessionId: 1, chunkIndex: 0, payload: new Uint8Array(10) }), 2);
    expect(receiver.stats.dataRead).toBe(1);
    receiver.abort(AbortReason.Cancelled, 3);
    receiver.reset();
    receiver.onFrameDecoded(invite(2), 4);
    receiver.accept(5);
    expect(receiver.stats).toEqual({ dataRead: 0, repeats: 0, badCrc: 0 });
    expect(receiver.summary).toBeNull();
  });
});
