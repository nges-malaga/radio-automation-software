/**
 * Un solo reloj para todos los medidores de la ventana. Cada barra tenía su
 * propio bucle a 60 imágenes por segundo, y en Linux cada una obliga a volver
 * a componer la ventana entera. Aquí van todas juntas, a 25 por segundo (los
 * datos llegan a 30), y nada mientras la ventana está escondida.
 */
type Fn = (now: number, dt: number) => void;

const fns = new Set<Fn>();
const EVERY = 40;
let timer = 0;
let last = 0;

function tick() {
  if (document.hidden) return;
  const now = performance.now();
  const dt = Math.min(200, now - last);
  last = now;
  for (const fn of fns) fn(now, dt);
}

export function onMeterTick(fn: Fn): () => void {
  fns.add(fn);
  if (!timer) {
    last = performance.now();
    timer = window.setInterval(tick, EVERY);
  }
  return () => {
    fns.delete(fn);
    if (!fns.size) {
      window.clearInterval(timer);
      timer = 0;
    }
  };
}

/** Escribe un estilo solo si cambia (sin cambio no hay repintado). */
export function setStyle(el: HTMLElement | null, prop: "transform" | "width" | "left" | "opacity", value: string) {
  if (el && el.style[prop] !== value) el.style[prop] = value;
}
export function setText(el: HTMLElement | null, value: string) {
  if (el && el.textContent !== value) el.textContent = value;
}
