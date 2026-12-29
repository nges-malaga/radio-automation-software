import { useEffect, useState } from "react";
import { monitorAlive, monitorServer, monitorThumbnail } from "../api";

/** Al quitar un <img> de MJPEG el navegador puede dejar la descarga abierta. */
const stopOnLeave = (el: HTMLImageElement | null) => {
  if (el) return () => el.removeAttribute("src");
};

/**
 * Retorno de una emisión monitorizada: una imagen por segundo o seguida (`live`).
 * Se pide por comando Tauri (base64), igual que la lee el móvil: un solo
 * camino, sin servidores HTTP de por medio. Mientras no hay imagen muestra
 * el motivo en el hueco, para no quedarse a ciegas.
 */
export function MonitorThumb({
  id,
  active,
  className = "stream-thumb",
  title = "Retorno de la salida",
  live = false,
  diag,
}: {
  id: string;
  active: boolean;
  /** Clase de tamaño/presentación (stream-thumb, deck-monitor-big…) */
  className?: string;
  title?: string;
  /** Imagen seguida (panel principal) en vez de una por segundo */
  live?: boolean;
  /** Diagnóstico del FFmpeg de miniatura (monitor_diag) */
  diag?: { attempts: number; frames: number; lastError: string | null } | null;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [state, setState] = useState<{ since: number; err: string | null }>({ since: Date.now(), err: null });
  useEffect(() => {
    if (!active) return;
    setSrc(null);
    setState({ since: Date.now(), err: null });
    let alive = true;
    let on = false;
    // Seguido: la imagen la pinta el navegador; aquí solo se vigila que siga
    // viva (una congelada no debe parecer buena) y que alguien la vea.
    const watch = async () => {
      const ok = !document.hidden && (await monitorAlive(id));
      if (!alive || ok === on) {
        if (alive && !ok && !document.hidden) setState((p) => ({ since: p.since, err: `sin imagen (${Math.round((Date.now() - p.since) / 1000)} s)` }));
        return;
      }
      if (ok) {
        const base = await monitorServer();
        if (!alive) return;
        setState({ since: Date.now(), err: null });
        setSrc(`${base}/s/${encodeURIComponent(id)}.mjpg?n=${Date.now()}`);
      } else {
        setState({ since: Date.now(), err: null });
        setSrc(null);
      }
      on = ok;
    };
    const pull = async () => {
      try {
        if (live) return await watch();
        const b64 = await monitorThumbnail(id);
        if (!alive) return;
        if (b64) {
          setSrc(`data:image/jpeg;base64,${b64}`);
          setState((p) => ({ since: p.since, err: null }));
        } else {
          setState((p) => ({
            since: p.since,
            err: `sin imagen (${Math.round((Date.now() - p.since) / 1000)} s)`,
          }));
        }
      } catch (e) {
        if (alive) setState((p) => ({ since: p.since, err: String(e instanceof Error ? e.message : e) }));
      }
    };
    void pull();
    const t = window.setInterval(() => void pull(), 1000);
    const vis = () => void pull();
    if (live) document.addEventListener("visibilitychange", vis);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", vis);
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, id, live]);
  if (!active) return null;
  const reason =
    state.err ??
    (diag
      ? diag.attempts === 0
        ? "El FFmpeg de miniatura no está en marcha (¿emisión arrancada? ¿«Monitorizar» activo?)"
        : diag.lastError
          ? `FFmpeg miniatura: ${diag.lastError}`
          : diag.frames === 0
            ? "FFmpeg corre pero no suelta imagen aún"
            : "sin imagen nueva"
      : "esperando…");
  return src ? (
    <img key={live ? src : "una"} ref={stopOnLeave} className={className} alt="" title={title} src={src} />
  ) : (
    <span className={`${className} mwait`}>{reason}</span>
  );
}
