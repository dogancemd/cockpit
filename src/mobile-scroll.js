/**
 * Enables smooth mobile touch scrolling for terminal panes across all modes:
 * 1. Normal scrollback (native pan-y + fallback when touch starts on the hidden input textarea).
 * 2. TUI apps with mouse tracking (tmux, vim, htop, etc.) via synthetic WheelEvents.
 * 3. Alternate-screen pagers without mouse tracking (less, man, git log) via Up/Down keys.
 */
export function attachMobileTouchScroll(paneEl, getTerm, sendInput) {
  let tracking = false;
  let mode = null; // "native" | "textarea" | "wheel" | "alt-keys"
  let startX = 0;
  let startY = 0;
  let lastY = 0;
  let lastTime = 0;
  let velocityY = 0;
  let accumulatedY = 0;
  let startedOnTextarea = false;
  let momentumRaf = 0;

  function stopMomentum() {
    if (momentumRaf) {
      cancelAnimationFrame(momentumRaf);
      momentumRaf = 0;
    }
  }

  function getStepPx() {
    const raw = parseFloat(getComputedStyle(paneEl).getPropertyValue("--term-row-height"));
    return Number.isFinite(raw) && raw >= 12 ? raw : 18;
  }

  function decideMode() {
    const term = getTerm();
    const bridge = term?.bridge;
    const maxScrollTop = Math.max(0, paneEl.scrollHeight - paneEl.clientHeight);
    const atBottom = maxScrollTop - paneEl.scrollTop <= 5;
    const inAltScreen = Boolean(bridge?.usingAltScreen?.());
    const mouseMode = bridge?.mouseTracking?.() ?? 0;

    if (mouseMode > 0 && (inAltScreen || atBottom || maxScrollTop === 0)) {
      return "wheel";
    }
    if (inAltScreen && maxScrollTop <= 2) {
      return "alt-keys";
    }
    if (maxScrollTop > 0) {
      return startedOnTextarea ? "textarea" : "native";
    }
    return "native";
  }

  paneEl.addEventListener(
    "touchstart",
    (event) => {
      stopMomentum();
      if (event.touches.length !== 1) {
        tracking = false;
        mode = null;
        return;
      }
      const touch = event.touches[0];
      tracking = true;
      mode = null;
      startX = touch.clientX;
      startY = touch.clientY;
      lastY = touch.clientY;
      lastTime = performance.now();
      velocityY = 0;
      accumulatedY = 0;
      startedOnTextarea = event.target instanceof HTMLTextAreaElement;
    },
    { passive: true }
  );

  paneEl.addEventListener(
    "touchmove",
    (event) => {
      if (!tracking || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = touch.clientX - startX;
      const dyTotal = touch.clientY - startY;

      if (!mode) {
        if (Math.abs(dx) < 6 && Math.abs(dyTotal) < 6) return;
        if (Math.abs(dx) > Math.abs(dyTotal)) {
          // Horizontal gesture — do not hijack.
          tracking = false;
          return;
        }
        mode = decideMode();
        if (mode === "native") {
          tracking = false;
          return;
        }
      }

      const now = performance.now();
      const dy = lastY - touch.clientY; // positive when dragging finger up (scroll down)
      const dt = Math.max(1, now - lastTime);
      velocityY = 0.65 * (dy / dt) + 0.35 * velocityY;
      lastY = touch.clientY;
      lastTime = now;

      if (mode === "textarea") {
        event.preventDefault();
        paneEl.scrollTop += dy;
        return;
      }

      if (mode === "wheel") {
        event.preventDefault();
        const step = getStepPx();
        accumulatedY += dy;
        while (Math.abs(accumulatedY) >= step) {
          const dir = accumulatedY > 0 ? 1 : -1;
          accumulatedY -= dir * step;
          paneEl.dispatchEvent(
            new WheelEvent("wheel", {
              deltaY: dir * 120,
              clientX: touch.clientX,
              clientY: touch.clientY,
              bubbles: true,
              cancelable: true,
            })
          );
        }
        return;
      }

      if (mode === "alt-keys") {
        event.preventDefault();
        const step = getStepPx();
        accumulatedY += dy;
        while (Math.abs(accumulatedY) >= step) {
          const dir = accumulatedY > 0 ? 1 : -1;
          accumulatedY -= dir * step;
          sendInput(dir > 0 ? "\x1b[B" : "\x1b[A");
        }
      }
    },
    { passive: false }
  );

  function finishTouch() {
    if (!tracking) return;
    const endedMode = mode;
    tracking = false;
    mode = null;

    if (endedMode === "textarea" && Math.abs(velocityY) > 0.15) {
      let v = velocityY * 16; // px per ~16ms frame
      const step = () => {
        paneEl.scrollTop += v;
        v *= 0.92;
        if (Math.abs(v) > 0.4) {
          momentumRaf = requestAnimationFrame(step);
        } else {
          momentumRaf = 0;
        }
      };
      momentumRaf = requestAnimationFrame(step);
    }
  }

  paneEl.addEventListener("touchend", finishTouch, { passive: true });
  paneEl.addEventListener("touchcancel", finishTouch, { passive: true });

  return { destroy: stopMomentum };
}
