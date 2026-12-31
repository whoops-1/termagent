/**
 * Coalesce bursts of streaming events into one visual update per animation
 * frame. The scheduler is intentionally tiny and injectable so the browser
 * behavior can be tested without a DOM or a real clock.
 */
export function createFrameScheduler(render, requestFrame, cancelFrame, options = {}) {
  let pending = null;
  let delayHandle = null;
  let disposed = false;
  let lastRenderAt = Number.NEGATIVE_INFINITY;
  const minIntervalMs = Math.max(0, Number(options.minIntervalMs) || 0);
  const hasCustomClock = typeof options.now === 'function';
  const now = hasCustomClock ? options.now : Date.now;
  const scheduleDelay = typeof options.setTimer === 'function'
    ? options.setTimer
    : (!hasCustomClock && typeof setTimeout === 'function' ? setTimeout : null);
  const cancelDelay = typeof options.clearTimer === 'function'
    ? options.clearTimer
    : (!hasCustomClock && typeof clearTimeout === 'function' ? clearTimeout : null);

  const clearPending = () => {
    if (delayHandle !== null && cancelDelay) cancelDelay(delayHandle);
    delayHandle = null;
    if (pending !== null) cancelFrame(pending);
    pending = null;
  };

  return {
    schedule() {
      if (disposed || pending !== null || delayHandle !== null) return;
      const runFrame = () => {
        pending = requestFrame(() => {
          pending = null;
          if (disposed) return;
          const current = now();
          const remaining = minIntervalMs - (current - lastRenderAt);
          if (remaining > 0) {
            if (scheduleDelay) {
              delayHandle = scheduleDelay(() => {
                delayHandle = null;
                if (!disposed) runFrame();
              }, Math.max(1, remaining));
              return;
            }
            runFrame();
            return;
          }
          lastRenderAt = current;
          render();
        });
      };
      const initialRemaining = minIntervalMs - (now() - lastRenderAt);
      if (initialRemaining > 0 && scheduleDelay) {
        delayHandle = scheduleDelay(() => {
          delayHandle = null;
          if (!disposed) runFrame();
        }, Math.max(1, initialRemaining));
        return;
      }
      runFrame();
    },
    flush() {
      if (disposed) return;
      clearPending();
      lastRenderAt = now();
      render();
    },
    cancel() {
      clearPending();
    },
    dispose() {
      clearPending();
      disposed = true;
    },
    get pending() {
      return pending !== null || delayHandle !== null;
    },
  };
}