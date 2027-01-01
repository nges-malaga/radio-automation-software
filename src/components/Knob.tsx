import { useEffect, useRef, type ReactNode } from "react";
import { Help } from "./Help";

const A = 135;
const pt = (r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return `${(28 + r * Math.sin(a)).toFixed(2)} ${(28 - r * Math.cos(a)).toFixed(2)}`;
};
const arc = (r: number, a: number, b: number) => `M${pt(r, a)} A${r} ${r} 0 ${Math.abs(b - a) > 180 ? 1 : 0} ${b > a ? 1 : 0} ${pt(r, b)}`;

/**
 * Mando giratorio: se arrastra arriba o abajo (con Mayús, fino), rueda del ratón o flechas; doble clic, valor de fábrica.
 * `log`: escala logarítmica (tiempos, ratio). `zero`: el arco sale de ese valor (ganancias).
 */
export function Knob({ text, help, min, max, step, value, reset, log = false, zero, show, onPreview, onCommit }: {
  text: string;
  help?: ReactNode;
  min: number;
  max: number;
  step: number;
  value: number;
  reset: number;
  log?: boolean;
  zero?: number;
  show: (v: number) => string;
  onPreview: (v: number) => void;
  onCommit: (v: number) => void;
}) {
  const toPos = (v: number) => (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min));
  const toVal = (p: number) => {
    const q = Math.max(0, Math.min(1, p));
    const v = log ? min * (max / min) ** q : min + q * (max - min);
    return Math.max(min, Math.min(max, Number((Math.round(v / step) * step).toFixed(3))));
  };
  const drag = useRef<{ y: number; pos: number; v: number; moved: boolean } | null>(null);
  const wheel = useRef<{ v: number; id: number } | null>(null);
  const el = useRef<HTMLDivElement | null>(null);
  const live = { value, onPreview, onCommit, toPos, toVal };
  const ref = useRef(live);
  ref.current = live;
  // Un paso de rueda o de flecha: 2 % del recorrido, y al menos un escalón.
  const nudge = (v: number, dir: number) => {
    const n = ref.current.toVal(ref.current.toPos(v) + dir * 0.02);
    return n !== v ? n : Math.max(min, Math.min(max, Number((v + dir * step).toFixed(3))));
  };
  const nudgeRef = useRef(nudge);
  nudgeRef.current = nudge;
  useEffect(() => {
    const n = el.current;
    if (!n) return;
    const flush = () => {
      const w = wheel.current;
      wheel.current = null;
      if (!w) return;
      window.clearTimeout(w.id);
      ref.current.onCommit(w.v);
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = nudgeRef.current(wheel.current?.v ?? ref.current.value, e.deltaY < 0 ? 1 : -1);
      window.clearTimeout(wheel.current?.id);
      wheel.current = { v, id: window.setTimeout(flush, 250) };
      ref.current.onPreview(v);
    };
    n.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      n.removeEventListener("wheel", onWheel);
      flush();
    };
  }, []);
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) onCommit(d.v);
  };
  const ang = -A + 2 * A * toPos(value);
  const from = zero === undefined ? -A : -A + 2 * A * toPos(zero);
  return (
    <div className="kn">
      <span className="kn-name">
        {text}
        {help && <Help>{help}</Help>}
      </span>
      <div
        ref={el}
        className="kn-dial"
        role="slider"
        tabIndex={0}
        aria-label={text}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={show(value)}
        title="Arrastra arriba o abajo. Con Mayús, fino. Doble clic: valor de fábrica"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { y: e.clientY, pos: toPos(value), v: value, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          d.pos = Math.max(0, Math.min(1, d.pos + (d.y - e.clientY) / (e.shiftKey ? 900 : 180)));
          d.y = e.clientY;
          const v = toVal(d.pos);
          if (v === d.v) return;
          d.v = v;
          d.moved = true;
          onPreview(v);
        }}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={() => onCommit(reset)}
        onKeyDown={(e) => {
          const dir = e.key === "ArrowUp" || e.key === "ArrowRight" ? 1 : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -1 : 0;
          if (!dir) return;
          e.preventDefault();
          onCommit(nudge(value, dir));
        }}
      >
        <svg viewBox="0 0 56 56" width="56" height="56" aria-hidden="true">
          <path className="kn-track" d={arc(24, -A, A)} />
          {Math.abs(ang - from) > 0.5 && <path className="kn-arc" d={arc(24, from, ang)} />}
          <circle className="kn-body" cx="28" cy="28" r="18" />
          <path className="kn-line" d={`M${pt(8, ang)} L${pt(16, ang)}`} />
        </svg>
      </div>
      <span className="kn-val">{show(value)}</span>
    </div>
  );
}
