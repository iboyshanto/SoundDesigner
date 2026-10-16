export const afterPanelPaint = (start: () => void | (() => void)) => {
  let cleanup: void | (() => void);
  let frame = 0;
  let timer = 0;
  let cancelled = false;
  let scheduled = false;
  let observer: PerformanceObserver | undefined;
  const schedule = () => {
    if (cancelled || scheduled) return;
    scheduled = true;
    frame = window.requestAnimationFrame(() => { if (!cancelled) cleanup = start(); });
  };
  // Wait for an actual paint; busy hosts can run consecutive animation frames before painting.
  try {
    if (!window.PerformanceObserver?.supportedEntryTypes?.includes("paint")) throw new Error("Paint timing is unavailable.");
    observer = new window.PerformanceObserver(entries => {
      if (cancelled) return;
      if (!entries.getEntries().some(entry => entry.name === "first-contentful-paint")) return;
      observer?.disconnect();
      window.clearTimeout(timer);
      schedule();
    });
    observer.observe({ type: "paint", buffered: true });
    // Some embedded hosts advertise paint timing without delivering records.
    timer = window.setTimeout(() => { observer?.disconnect(); schedule(); }, 1000);
  } catch (_error) {
    observer?.disconnect();
    frame = window.requestAnimationFrame(schedule);
  }
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
    observer?.disconnect();
    window.cancelAnimationFrame(frame);
    cleanup?.();
  };
};
