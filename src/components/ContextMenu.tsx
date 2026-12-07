import { useEffect, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Menú emergente único para toda la app (clic derecho o pulsación larga).
 * - Va al final del documento (encima de todo, nada lo tapa).
 * - Siempre entero en la ventana: se mueve hacia dentro y, si es más alto
 *   que la ventana, se desplaza por dentro.
 * - Tocar fuera solo lo cierra: ese toque no llega a lo que hay debajo.
 * - Se cierra con Escape o al perder la ventana el foco.
 */
export function ContextMenu({
  x,
  y,
  onClose,
  className = "",
  title,
  children,
}: {
  x: number;
  y: number;
  onClose: () => void;
  className?: string;
  /** Cabecera (nombre de la canción…) */
  title?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Colocarlo dentro de la ventana antes de que se vea, y otra vez si cambia
  // de tamaño (listas que llegan, fuentes) o si cambia la ventana visible.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const m = 6;
    const place = () => {
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const vw = window.visualViewport?.width ?? window.innerWidth;
      el.style.maxHeight = `${vh - 2 * m}px`;
      const r = el.getBoundingClientRect();
      el.style.left = `${Math.max(m, Math.min(x, vw - r.width - m))}px`;
      el.style.top = `${Math.max(m, Math.min(y, vh - r.height - m))}px`;
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.visualViewport?.addEventListener("resize", place);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.visualViewport?.removeEventListener("resize", place);
      window.removeEventListener("resize", place);
    };
  }, [x, y]);

  useEffect(() => {
    const close = () => closeRef.current();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
    };
  }, []);

  // El fondo se queda hasta el «click»: si se cerrase al apoyar el dedo, el
  // click caería en lo que hay debajo y lo abriría.
  const swallow = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  return createPortal(
    <div
      className="ctx-backdrop"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        swallow(e);
        closeRef.current();
      }}
      onContextMenu={(e) => {
        swallow(e);
        closeRef.current();
      }}
    >
      <div
        ref={ref}
        className={`ctx-menu ${className}`}
        style={{ left: x, top: y }}
        role="menu"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        {title != null && <div className="ctx-title">{title}</div>}
        {children}
      </div>
    </div>,
    document.body,
  );
}
