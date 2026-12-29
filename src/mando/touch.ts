/** El mando en su ventana táctil del equipo de Studio (no en el navegador de otro). */
export const IS_TOUCH = new URLSearchParams(window.location.search).has("tactil");

type Ask = { text: string; ask: boolean; done: (ok: boolean) => void };
let show: ((a: Ask) => void) | null = null;
export const onAsk = (fn: ((a: Ask) => void) | null) => void (show = fn);
export type { Ask };

/** Pregunta en la propia página: los avisos del sistema quitarían el foco al otro técnico. */
export function askHere(text: string): Promise<boolean> {
  if (!IS_TOUCH || !show) return Promise.resolve(window.confirm(text));
  return new Promise((done) => show?.({ text, ask: true, done }));
}
export function tellHere(text: string): void {
  if (!IS_TOUCH || !show) window.alert(text);
  else show({ text, ask: false, done: () => undefined });
}
