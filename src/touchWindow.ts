import { invoke } from "@tauri-apps/api/core";
import { availableMonitors, currentMonitor, LogicalSize, PhysicalPosition, type Monitor } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";

// Ventana «Mando táctil»: el mando para un monitor táctil de este equipo.
// La página no tiene acceso a Tauri: la mueve y la cierra la ventana principal.
const LABEL = "touch";

export const monitorKey = (m: Monitor) => `${m.name ?? ""}|${m.position.x},${m.position.y}`;
const same = (a: Monitor, b: Monitor) => a.position.x === b.position.x && a.position.y === b.position.y;

export const getTouch = () => WebviewWindow.getByLabel(LABEL);

/** Abre la ventana (oculta a la activación: no le quita el teclado a nadie). */
export async function openTouch(): Promise<WebviewWindow> {
  await closing; // si se estaba cerrando (cambio de PIN), que acabe antes
  const old = await getTouch();
  if (old) return old;
  const url = await invoke<string>("touch_url");
  const main = await currentMonitor();
  const sf = main?.scaleFactor ?? 1;
  const win = new WebviewWindow(LABEL, {
    url,
    title: "OmniCaster · Mando táctil",
    width: Math.min(1180, main ? main.size.width / sf - 40 : 1180),
    height: Math.min(760, main ? main.size.height / sf - 80 : 760),
    minWidth: 360,
    minHeight: 480,
    center: true,
    decorations: true,
    focus: false,
    focusable: false,
    dragDropEnabled: false,
  });
  await new Promise<void>((ok, ko) => {
    void win.once("tauri://created", () => ok());
    void win.once("tauri://error", (e) => ko(new Error(String(e.payload))));
  });
  await invoke("touch_ready").catch(() => undefined);
  return win;
}

export function closeTouch(): Promise<void> {
  const go = async () => {
    await (await getTouch())?.destroy();
    for (let i = 0; i < 40 && (await getTouch()); i++) await new Promise((r) => window.setTimeout(r, 50));
  };
  closing = closing.then(go).catch(() => undefined);
  return closing;
}
let closing: Promise<void> = Promise.resolve();

/** Pantalla donde está ahora la ventana (por su centro). */
export async function touchMonitor(): Promise<Monitor | null> {
  const win = await getTouch();
  if (!win) return null;
  const [p, s, ms] = await Promise.all([win.outerPosition(), win.outerSize(), availableMonitors()]);
  const x = p.x + s.width / 2;
  const y = p.y + s.height / 2;
  return ms.find((m) => x >= m.position.x && x < m.position.x + m.size.width && y >= m.position.y && y < m.position.y + m.size.height) ?? null;
}

/** Pantalla completa en la pantalla elegida, o ventana normal. */
export async function placeTouch(key: string, full: boolean): Promise<void> {
  const win = await getTouch();
  if (!win) return;
  const [ms, main, here, isFull] = await Promise.all([availableMonitors(), currentMonitor(), touchMonitor(), win.isFullscreen()]);
  const target = ms.find((m) => monitorKey(m) === key);
  const move = !!target && (!here || !same(target, here));
  if (isFull && (!full || move)) await win.setFullscreen(false);
  if (move && target) {
    const sf = target.scaleFactor || 1;
    await win.setPosition(new PhysicalPosition(target.position.x + 40, target.position.y + 40));
    await win.setSize(new LogicalSize(Math.min(1180, target.size.width / sf - 80), Math.min(760, target.size.height / sf - 120)));
  }
  // Encima de la barra de tareas, pero nunca tapando la pantalla de Studio.
  const over = full && !!main && !!(target ?? here) && !same((target ?? here)!, main);
  await win.setAlwaysOnTop(over);
  if (full && (!isFull || move)) await win.setFullscreen(true);
}

/** Pantalla que llena el mando táctil, si es otra que la de Studio. */
export async function touchScreen(): Promise<Monitor | null> {
  const win = await getTouch();
  if (!win || !(await win.isFullscreen())) return null;
  const [here, main] = await Promise.all([touchMonitor(), currentMonitor()]);
  return here && main && !same(here, main) ? here : null;
}
