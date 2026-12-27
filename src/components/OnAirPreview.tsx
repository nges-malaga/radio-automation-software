import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { VideoSurface, type VideoState } from "../videoSurface";

/**
 * Lo que está saliendo en la pantalla de emisión, en pequeño: cámara, vídeo
 * musical, fondo del programa o canción. Se dibuja al tamaño de una pantalla
 * y se reduce, para que los rótulos guarden la misma proporción.
 */
export function OnAirPreview({ source }: { source: () => VideoState | null }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState({ k: 0, h: 720 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setFit({ k: Math.max(el.clientHeight, (el.clientWidth * 9) / 16) / Math.max(1, window.innerHeight), h: window.innerHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  // El espejo es solo del monitor de los locutores: aquí, como se emite.
  const src = useCallback(() => {
    const s = source();
    return s ? { ...s, mirror: false } : null;
  }, [source]);
  return (
    <div ref={box} className="deck-monitor-big deck-onair" title="Lo que se está viendo en la emisión de vídeo">
      {fit.k > 0 && (
        <div className="deck-onair-full" style={{ height: fit.h, width: (fit.h * 16) / 9, transform: `scale(${fit.k})` }}>
          <VideoSurface source={src} output />
        </div>
      )}
    </div>
  );
}
