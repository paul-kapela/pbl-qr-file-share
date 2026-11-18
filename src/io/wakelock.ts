/** Keeps the screen on while held (FR-C4). Re-acquires after the tab becomes visible again. */
export function holdWakeLock(): () => void {
  let lock: WakeLockSentinel | null = null;
  let released = false;
  const acquire = async () => {
    try {
      lock = await navigator.wakeLock?.request("screen");
    } catch {
      lock = null;
    }
  };
  const onVisible = () => {
    if (!released && document.visibilityState === "visible") void acquire();
  };
  void acquire();
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    released = true;
    document.removeEventListener("visibilitychange", onVisible);
    void lock?.release();
  };
}
