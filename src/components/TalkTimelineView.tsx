import { useEffect, useRef, useState } from "react";
import type { ActionStep, TalkSettings } from "../types";
import { axisStep, duckOf, talkTimeline } from "../talkTimeline";

const LABEL = 54;
/** Antes de pulsar: cómo estaba todo */
const PRE = 50;
const AXIS = 20;
const LANE = 30;
const GAP = 6;
const secsText = (v: number) => `${(Math.round(v * 100) / 100).toLocaleString("es-ES", { maximumFractionDigits: 2 })} s`;

/** La secuencia de HABLAR dibujada en el tiempo: luz, micros y música. Las esperas se cambian arrastrando su borde. */
export function TalkTimelineView({ steps, talk, on, voiceGap, onWait }: { steps: ActionStep[]; talk: TalkSettings; on: boolean; voiceGap: boolean; onWait: (index: number, secs: number) => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [w, setW] = useState(400);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(240, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Mientras se arrastra, la escala no cambia: el borde va debajo del puntero.
  const [drag, setDrag] = useState<{ index: number; x: number; start: number; secs: number; span: number } | null>(null);
  const shown = drag ? steps.map((s, i) => (i === drag.index && s.kind === "wait" ? { ...s, secs: drag.secs } : s)) : steps;
  const tl = talkTimeline(shown, talk, on);
  const span = drag?.span ?? Math.max(1, tl.total * 1.25);
  const width = w - LABEL - PRE - 8;
  const zero = LABEL + PRE;
  const x = (s: number) => zero + (Math.min(s, span) / span) * width;
  const end = zero + width;

  const lanes = [...(tl.light.length ? ["light"] : []), "mics", "music", ...(tl.others.length ? ["others"] : [])];
  const y = (lane: string) => AXIS + GAP + lanes.indexOf(lane) * (LANE + GAP);
  const height = AXIS + GAP + lanes.length * (LANE + GAP);
  const step = axisStep(span);
  const ticks = Array.from({ length: Math.floor(span / step + 1e-6) + 1 }, (_, i) => i * step);

  const duck = duckOf(talk);
  const lvl = (db: number) => Math.max(0.16, Math.min(1, 1 + db / 30)) * LANE;
  const [hi, lo] = duck <= 0 ? [LANE, lvl(duck)] : [lvl(-duck), LANE];
  const [h0, h1] = on ? [hi, lo] : [lo, hi];
  const base = y("music") + LANE;
  const [m0, m1] = [x(tl.music[0]), x(tl.music[1])];
  const duckText = `${duck > 0 ? "+" : duck < 0 ? "−" : ""}${Math.abs(Math.round(duck))} dB`;
  const gapX = on ? [m0, end] : [LABEL, m0];

  const bars: [number, number][] = [];
  let from: number | null = on ? null : -1;
  for (const l of tl.light) {
    if (l.on && from === null) from = l.at;
    if (!l.on && from !== null) {
      bars.push([from, l.at]);
      from = null;
    }
  }
  if (from !== null) bars.push([from, span]);
  const micBar: [number, number] = on ? [x(tl.mics), end] : [LABEL, x(tl.mics)];

  return (
    <div className="tl" ref={box}>
      <svg width={w} height={height} role="img" aria-label={`${on ? "Al abrir" : "Al cerrar"}: micros a los ${secsText(tl.mics)}, música de ${secsText(tl.music[0])} a ${secsText(tl.music[1])}`}>
        {ticks.map((s) => (
          <g key={s}>
            <line className="tl-grid" x1={x(s)} x2={x(s)} y1={AXIS - 4} y2={height} />
            <text className="tl-tick" x={x(s)} y={11} textAnchor={s > span * 0.95 ? "end" : "middle"}>
              {s === 0 ? "0" : secsText(s)}
            </text>
          </g>
        ))}
        {lanes.map((l) => (
          <g key={l}>
            <rect className="tl-lane" x={LABEL} y={y(l)} width={PRE + width} height={LANE} rx={3} />
            <text className="tl-name" x={0} y={y(l) + LANE / 2 + 4}>
              {{ light: "Luz", mics: "Micros", music: "Música", others: "Otras" }[l]}
            </text>
          </g>
        ))}
        {bars.map(([a, b], i) => (
          <rect key={i} className="tl-light" x={a < 0 ? LABEL : x(a)} y={y("light") + 9} width={Math.max(2, x(b) - (a < 0 ? LABEL : x(a)))} height={LANE - 18} rx={2} />
        ))}
        <rect className="tl-mics" x={micBar[0]} y={y("mics") + 3} width={Math.max(0, micBar[1] - micBar[0])} height={LANE - 6} rx={2} />
        {micBar[1] - Math.max(zero, micBar[0]) > 64 && (
          <text className="tl-in" x={Math.max(zero, micBar[0]) + 8} y={y("mics") + LANE / 2 + 4}>
            Abiertos
          </text>
        )}
        <path className="tl-music" d={`M${LABEL} ${base} V${base - h0} H${m0} L${m1} ${base - h1} H${end} V${base} Z`} />
        <path className="tl-level" d={`M${LABEL} ${base - h0} H${m0} L${m1} ${base - h1} H${end}`} />
        {voiceGap && <line className="tl-gap" x1={gapX[0]} x2={gapX[1]} y1={base - 1.5} y2={base - 1.5} />}
        <text className="tl-db" x={on ? end - 6 : LABEL + 6} y={y("music") + 12} textAnchor={on ? "end" : "start"}>
          {duckText}
          {voiceGap && on && end - m1 > 90 ? " y hueco" : ""}
        </text>
        <line className="tl-press" x1={zero} x2={zero} y1={AXIS - 4} y2={height} />
        {tl.others.map((o) => (
          <g key={o.index}>
            <rect className={`tl-other ${o.open ? "open" : ""}`} x={x(o.from)} y={y("others") + 5} width={Math.max(3, x(o.to) - x(o.from))} height={LANE - 10} rx={2} />
            <title>{o.open ? `${o.name}: dura lo que dure la cuña` : o.name}</title>
          </g>
        ))}
        {tl.waits.map((wt) => {
          const cur = shown[wt.index];
          const secs = cur.kind === "wait" ? cur.secs : 0;
          const save = (v: number) => onWait(wt.index, Math.max(0, Math.round(v * 10) / 10));
          return (
            <g key={wt.index} className={`tl-wait ${drag?.index === wt.index ? "on" : ""}`}>
              <rect className="tl-wait-area" x={x(wt.from)} y={AXIS} width={Math.max(0, x(wt.to) - x(wt.from))} height={height - AXIS} />
              <line className="tl-wait-edge" x1={x(wt.to)} x2={x(wt.to)} y1={AXIS} y2={height} />
              <rect className="tl-wait-grip" x={x(wt.to) - 3} y={AXIS + (height - AXIS) / 2 - 11} width={6} height={22} rx={3} />
              <rect
                className="tl-wait-hit"
                x={x(wt.to) - 9}
                y={AXIS}
                width={18}
                height={height - AXIS}
                role="slider"
                tabIndex={0}
                aria-label="Espera, en segundos"
                aria-valuemin={0}
                aria-valuenow={secs}
                aria-valuetext={secsText(secs)}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDrag({ index: wt.index, x: e.clientX, start: secs, secs, span });
                }}
                onPointerMove={(e) => {
                  if (!drag || drag.index !== wt.index) return;
                  const v = drag.start + ((e.clientX - drag.x) / width) * drag.span;
                  setDrag({ ...drag, secs: Math.max(0, Math.round(v * 10) / 10) });
                }}
                onPointerUp={() => {
                  if (drag && drag.secs !== drag.start) save(drag.secs);
                  setDrag(null);
                }}
                onPointerCancel={() => setDrag(null)}
                onKeyDown={(e) => {
                  const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 0.1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -0.1 : 0;
                  if (!d) return;
                  e.preventDefault();
                  save(secs + d);
                }}
              >
                <title>{`Espera de ${secsText(secs)}: arrastra para cambiarla`}</title>
              </rect>
              {drag?.index === wt.index && (
                <text className="tl-wait-val" x={x(wt.to) + 8} y={AXIS + 12}>
                  {secsText(secs)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
