import type { PixelDecodeStats } from "../io/pixel-decoder";
import { describeOutcome, type TransferProgress, type TransferSummary } from "../session/common";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function formatEta(seconds: number | null): string {
  return seconds === null || !Number.isFinite(seconds) ? "—" : formatDuration(seconds * 1000);
}

export function decoderDetails(stats: Readonly<PixelDecodeStats> | null): Record<string, string | number> | null {
  if (!stats) return null;
  const hitRate = stats.attempts ? (stats.hits / stats.attempts) * 100 : 0;
  return {
    attempts: stats.attempts,
    hits: stats.hits,
    misses: stats.misses,
    "hit rate": `${hitRate.toFixed(1)}%`,
    "busy drops": stats.droppedBusy,
    errors: stats.errors,
    "average decode": stats.attempts ? `${(stats.totalMs / stats.attempts).toFixed(1)} ms` : "—",
  };
}

export function TransferStats({
  progress,
  summary,
  role,
  timeoutMs,
  simulated = false,
}: {
  progress: TransferProgress;
  summary: TransferSummary | null;
  role: "sender" | "receiver";
  timeoutMs: number;
  simulated?: boolean;
}) {
  const shown = summary?.progress ?? progress;
  return (
    <section class="transfer-metrics" aria-label="Transfer statistics">
      <b>{summary ? "Final transfer summary" : "Transfer statistics"}</b>
      {summary && <p>{describeOutcome(summary.outcome, role, timeoutMs)}</p>}
      <dl class="stats">
        <dt>Progress</dt><dd>{shown.chunks}/{shown.totalChunks} chunks ({shown.percent.toFixed(1)}%)</dd>
        <dt>Payload</dt><dd>{formatBytes(shown.bytes)} / {formatBytes(shown.totalBytes)}</dd>
        <dt>Elapsed</dt><dd>{formatDuration(shown.elapsedMs)}</dd>
        <dt>Average speed</dt><dd>{(shown.averageBps / 1024).toFixed(2)} KB/s</dd>
        <dt>ETA</dt><dd>{summary ? "—" : formatEta(shown.etaS)}</dd>
      </dl>
      {simulated && <p class="muted">Simulated time — one step is 33 ms.</p>}
    </section>
  );
}

export function Diagnostics({ title, values }: { title: string; values: Record<string, string | number> | null }) {
  if (!values) return null;
  return (
    <details class="transfer-diagnostics">
      <summary>{title}</summary>
      <dl class="stats">{Object.entries(values).map(([key, value]) => <><dt>{key}</dt><dd>{value}</dd></>)}</dl>
    </details>
  );
}
