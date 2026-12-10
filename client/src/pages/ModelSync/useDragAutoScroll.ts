import { useEffect, useRef } from 'react';

export function dragScrollSpeed(pointer: number, top: number, bottom: number): number {
  const edge = Math.min(64, (bottom - top) / 3);
  if (edge <= 0) return 0;
  if (pointer < top + edge) return -Math.round(24 * Math.min(1, (top + edge - pointer) / edge));
  if (pointer > bottom - edge) return Math.round(24 * Math.min(1, (pointer - bottom + edge) / edge));
  return 0;
}

export function useDragAutoScroll() {
  const ref = useRef<HTMLDivElement>(null);
  const active = useRef(false);
  const pointer = useRef({ x: 0, y: 0 });
  const frame = useRef<number | null>(null);
  const stop = () => {
    active.current = false;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  };
  const tick = () => {
    const element = ref.current;
    if (!active.current || !element) { stop(); return; }
    const bounds = element.getBoundingClientRect();
    if (pointer.current.x >= bounds.left && pointer.current.x <= bounds.right) {
      const top = Math.max(0, bounds.top);
      const bottom = Math.min(window.innerHeight, bounds.bottom);
      element.scrollTop += dragScrollSpeed(pointer.current.y, top, bottom);
    }
    frame.current = requestAnimationFrame(tick);
  };
  const start = (x: number, y: number) => {
    stop();
    active.current = true;
    pointer.current = { x, y };
    frame.current = requestAnimationFrame(tick);
  };
  useEffect(() => {
    const track = (event: DragEvent) => { pointer.current = { x: event.clientX, y: event.clientY }; };
    window.addEventListener('dragover', track, true);
    window.addEventListener('drop', stop, true);
    window.addEventListener('dragend', stop, true);
    window.addEventListener('blur', stop);
    return () => {
      stop();
      window.removeEventListener('dragover', track, true);
      window.removeEventListener('drop', stop, true);
      window.removeEventListener('dragend', stop, true);
      window.removeEventListener('blur', stop);
    };
  }, []);
  return { ref, start, stop };
}
