import { useEffect, useRef, useState } from "react";
import { ndiServer } from "../api";
import type { VideoCrop, VideoInput } from "../types";
import { cropStyle, openCamera } from "../videoSurface";
import { Help } from "./Help";

const WHOLE: VideoCrop = { zoom: 1, x: 0.5, y: 0.5 };
const MAX_ZOOM = 5;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

interface Props {
  input: VideoInput;
  onChange: (crop: VideoCrop) => void;
}

/**
 * Encuadre de una cámara o fuente NDI: se acerca (rueda o deslizador) y se
 * arrastra la imagen para centrarla. Lo que se ve en el recuadro es lo que
 * sale. Se guarda al soltar.
 */
export function CropEditor({ input, onChange }: Props) {
  const saved = { ...WHOLE, ...(input.crop ?? {}) };
  const [draft, setDraft] = useState<VideoCrop | null>(null);
  const crop = draft ?? saved;
  const latest = useRef(crop);
  latest.current = crop;
  const [error, setError] = useState("");
  const [ndiBase, setNdiBase] = useState("");
  const video = useRef<HTMLVideoElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; from: VideoCrop } | null>(null);
  const save = useRef(0);
  const change = useRef(onChange);
  change.current = onChange;

  useEffect(() => {
    let gone = false;
    let stream: MediaStream | null = null;
    setError("");
    if (input.kind === "ndi") {
      void ndiServer()
        .then((url) => !gone && setNdiBase(url))
        .catch((e) => !gone && setError(String(e)));
    } else {
      void openCamera(input.deviceId ?? "", input.source)
        .then((s) => {
          if (gone) {
            s.getTracks().forEach((t) => t.stop());
            return;
          }
          stream = s;
          if (video.current) video.current.srcObject = s;
        })
        .catch(() => !gone && setError("No se puede abrir la cámara aquí (¿la está usando otro programa?). Ajusta el PTZ mirando el PGM."));
    }
    return () => {
      gone = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [input.kind, input.source, input.deviceId]);

  // Se guarda un momento después del último cambio, no en cada paso.
  const flush = () => {
    window.clearTimeout(save.current);
    save.current = 0;
    change.current(latest.current);
    setDraft(null);
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const set = (next: VideoCrop, wait = true) => {
    const z = clamp(next.zoom, 1, MAX_ZOOM);
    const c = { zoom: Math.round(z * 100) / 100, x: clamp(next.x, 0, 1), y: clamp(next.y, 0, 1) };
    latest.current = c;
    setDraft(c);
    window.clearTimeout(save.current);
    save.current = wait ? window.setTimeout(() => flushRef.current(), 400) : 0;
  };
  // Al cerrar la ficha no se pierde lo último.
  useEffect(
    () => () => {
      if (save.current) flushRef.current();
    },
    [],
  );

  // La rueda acerca hacia donde está el ratón (sin mover la página).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const c = latest.current;
      const z = clamp(c.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08), 1, MAX_ZOOM);
      const r = el.getBoundingClientRect();
      const keep = (pos: number, at: number) => {
        // Punto de la imagen bajo el ratón: tiene que seguir en su sitio.
        const p = (pos * (c.zoom - 1) + at) / c.zoom;
        return z > 1.001 ? (p * z - at) / (z - 1) : 0.5;
      };
      set({ zoom: z, x: keep(c.x, (e.clientX - r.left) / r.width), y: keep(c.y, (e.clientY - r.top) / r.height) });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    const r = box.current?.getBoundingClientRect();
    if (!d || !r || d.from.zoom <= 1.001) return;
    const span = d.from.zoom - 1;
    set({ ...d.from, x: d.from.x - (e.clientX - d.x) / r.width / span, y: d.from.y - (e.clientY - d.y) / r.height / span }, false);
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    flush();
  };

  const zoomed = crop.zoom > 1.001;
  return (
    <div className="crop-ed">
      <div
        ref={box}
        className={`crop-box ${zoomed ? "crop-can-drag" : ""}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          window.clearTimeout(save.current);
          drag.current = { x: e.clientX, y: e.clientY, from: latest.current };
        }}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        {input.kind === "ndi" ? (
          ndiBase && <img src={`${ndiBase}/ndi?src=${encodeURIComponent(input.source)}`} alt="" draggable={false} style={cropStyle(crop)} />
        ) : (
          <video ref={video} muted playsInline autoPlay disablePictureInPicture style={cropStyle(crop)} />
        )}
        {error && <span className="crop-error">{error}</span>}
      </div>
      <div className="crop-side">
        <label className="field">
          <span className="field-label">Zoom · {Math.round(crop.zoom * 100)} %</span>
          <input
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={crop.zoom}
            onChange={(e) => set({ ...latest.current, zoom: Number(e.target.value) })}
          />
        </label>
        <label className="field">
          <span className="field-label">
              Pan <Help>Mueve el recorte a izquierda o derecha. Solo actúa con zoom.</Help>
            </span>
          <input type="range" min={0} max={1} step={0.005} value={crop.x} disabled={!zoomed} onChange={(e) => set({ ...latest.current, x: Number(e.target.value) })} />
        </label>
        <label className="field">
          <span className="field-label">
              Tilt <Help>Mueve el recorte arriba o abajo. Solo actúa con zoom.</Help>
            </span>
          <input type="range" min={0} max={1} step={0.005} value={crop.y} disabled={!zoomed} onChange={(e) => set({ ...latest.current, y: Number(e.target.value) })} />
        </label>
        <button type="button" className="btn btn-sm" disabled={!zoomed} onClick={() => set(WHOLE)}>
          Restablecer
        </button>
        <Help>
          PTZ digital: zoom con la rueda o el fader, pan y tilt arrastrando la imagen. Mantiene la relación de aspecto.
          En PGM se aplica en tiempo real, también en antena; una salida asignada directamente a esta cámara lo aplica al
          reiniciar la emisión.
        </Help>
      </div>
    </div>
  );
}
