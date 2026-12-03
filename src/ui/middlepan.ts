/**
 * Middle-button pan: press and hold the mouse wheel and drag to move the view.
 * The pages follow the mouse like paper on a desk. It works in every tool,
 * leaves the active tool and selection alone, and replaces the browser's
 * own middle-click autoscroll.
 */
export function setupMiddlePan(viewer: HTMLElement): { active: () => boolean } {
  let pan: { id: number; x: number; y: number; left: number; top: number } | null = null;

  const end = () => {
    if (!pan) return;
    if (viewer.hasPointerCapture(pan.id)) viewer.releasePointerCapture(pan.id);
    pan = null;
    viewer.classList.remove("mpan");
  };

  // Capture phase, so no tool or form field below ever sees the middle press.
  viewer.addEventListener("pointerdown", (e) => {
    if (e.button !== 1 || e.pointerType !== "mouse") return;
    e.preventDefault();
    e.stopPropagation();
    end();
    pan = { id: e.pointerId, x: e.clientX, y: e.clientY, left: viewer.scrollLeft, top: viewer.scrollTop };
    viewer.setPointerCapture(e.pointerId);
    viewer.classList.add("mpan");
  }, true);

  viewer.addEventListener("pointermove", (e) => {
    if (!pan || e.pointerId !== pan.id) return;
    // Released outside the window, or another button took over.
    if (!(e.buttons & 4)) return end();
    e.stopPropagation();
    viewer.scrollLeft = pan.left - (e.clientX - pan.x);
    viewer.scrollTop = pan.top - (e.clientY - pan.y);
  }, true);

  const up = (e: PointerEvent) => {
    if (!pan || e.pointerId !== pan.id) return;
    e.stopPropagation();
    end();
  };
  viewer.addEventListener("pointerup", up, true);
  viewer.addEventListener("pointercancel", up, true);
  viewer.addEventListener("lostpointercapture", () => end());
  window.addEventListener("blur", end);

  // Stop Chromium's autoscroll circle, middle-click paste and link opening.
  viewer.addEventListener("mousedown", (e) => e.button === 1 && e.preventDefault(), true);
  viewer.addEventListener("auxclick", (e) => e.button === 1 && e.preventDefault(), true);

  return { active: () => pan !== null };
}
