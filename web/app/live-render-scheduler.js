/**
 * Coalesce bursts of streaming events into one visual update per animation
 * frame. The scheduler is intentionally tiny and injectable so the browser
 * behavior can be tested without a DOM or a real clock.
 */
export function createFrameScheduler(render, requestFrame, cancelFrame, options = {}) {
  let pending = null;
  let disposed = false;
  let lastRenderAt = Number.NEGATIVE_INFINITY;
  const minIntervalMs = Math.max(0, Number(options.minIntervalMs) || 0);
  const now = typeof options.now === 'function' ? options.now : Date.now;

  return {
    schedule() {
      if (disposed || pending !== null) return;
      const tick = () => {
        pending = requestFrame(() => {
          pending = null;
          if (disposed) return;
          const current = now();
          if (current - lastRenderAt < minIntervalMs) {
            tick();
            return;
          }
          lastRenderAt = current;
          render();
        });
      };
      tick();
    },
    flush() {
      if (disposed) return;
      if (pending !== null) cancelFrame(pending);
      pending = null;
      lastRenderAt = now();
      render();
    },
    cancel() {
      if (pending !== null) cancelFrame(pending);
      pending = null;
    },
    dispose() {
      if (pending !== null) cancelFrame(pending);
      pending = null;
      disposed = true;
    },
    get pending() {
      return pending !== null;
    },
  };
}