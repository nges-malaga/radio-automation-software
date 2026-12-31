import { useEffect, useRef, useState } from "react";
import type { VUStereoLevel } from "../types";
import { onMeterTick, setStyle, setText } from "../meterClock";

const fmtDb = (db: number) => (db <= -59.5 ? "-∞" : db.toFixed(0));

interface VuMeterProps {
  mixer: {
    getMonitorLevel(): VUStereoLevel;
    getStreamLevel?(): VUStereoLevel;
  } | null;
  /** Que mide: la salida general o lo que va al streaming */
  source?: "master" | "streaming";
  /** Buses de la consola (se puede medir cualquiera) */
  buses?: { id: string; name: string }[];
  /** Bus medido cuando la fuente es la salida general ("" = master) */
  monitorBusId?: string;
  onSelect?: (source: "master" | "streaming", busId: string) => void;
}

export function VuMeter({ mixer, source = "master", buses = [], monitorBusId = "", onSelect }: VuMeterProps) {
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const busName = buses.find((b) => b.id === monitorBusId)?.name;
  const label = source === "streaming" ? "Streaming" : busName ?? "Master";
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", key);
    };
  }, [menu]);
  // Se pinta directamente, sin pasar por React: 25 veces por segundo.
  const fillRef = useRef<(HTMLDivElement | null)[]>([]);
  const peakRef = useRef<(HTMLDivElement | null)[]>([]);
  const dbRef = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    // Los números, 5 veces por segundo (el máximo de ese rato): a 25 no se
    // leían y cada cambio de texto recolocaba la ventana entera.
    const top = [-60, -60];
    let numbers = 0;
    const paint = (k: number, level: number, peak: number, db: number) => {
      setStyle(fillRef.current[k], "transform", `scaleY(${level.toFixed(3)})`);
      setStyle(peakRef.current[k], "transform", `translateY(${((1 - peak) * 100).toFixed(1)}%)`);
      top[k] = Math.max(top[k], db);
      if (numbers < 200) return;
      setText(dbRef.current[k], fmtDb(top[k]));
      top[k] = -60;
    };
    numbers = 200;
    paint(0, 0, 0, -60);
    paint(1, 0, 0, -60);
    numbers = 0;
    if (!mixer) return;
    const s = { l: 0, r: 0, hl: 0, hr: 0 };
    return onMeterTick((_, dt) => {
      numbers += dt;
      const f = dt / 33;
      const step = (cur: number, raw: number) =>
        raw > cur ? cur + (raw - cur) * (1 - Math.pow(0.45, f)) : Math.max(raw, cur * Math.pow(0.86, f));
      const next: VUStereoLevel =
        source === "streaming" && mixer.getStreamLevel ? mixer.getStreamLevel() : mixer.getMonitorLevel();
      s.l = step(s.l, next.left?.level ?? next.level);
      s.r = step(s.r, next.right?.level ?? next.level);
      s.hl = Math.max(s.l, s.hl - 0.006 * f);
      s.hr = Math.max(s.r, s.hr - 0.006 * f);
      paint(0, s.l, s.hl, next.left?.db ?? next.db);
      paint(1, s.r, s.hr, next.right?.db ?? next.db);
      if (numbers >= 200) numbers = 0;
    });
  }, [mixer, source]);

  const options: { key: string; text: string; source: "master" | "streaming"; busId: string }[] = [
    { key: "master", text: "Master (salida general)", source: "master", busId: "" },
    ...buses.map((b) => ({ key: `bus:${b.id}`, text: `Bus · ${b.name}`, source: "master" as const, busId: b.id })),
    { key: "streaming", text: "Streaming (lo que reciben los encoders)", source: "streaming", busId: monitorBusId },
  ];
  const current = source === "streaming" ? "streaming" : monitorBusId && busName ? `bus:${monitorBusId}` : "master";
  const sides = [
    { key: "l", name: "L" },
    { key: "r", name: "R" },
  ];

  return (
    <aside
      className="vu-rail"
      aria-label={`${source === "streaming" ? "Nivel de la salida de streaming" : "Nivel de salida"} (estereo)`}
    >
      <button
        type="button"
        className={`vu-title vu-switch ${source === "streaming" ? "vu-switch-on" : ""}`}
        title={`Midiendo: ${label}. Clic para elegir qué medir`}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu(menu ? null : { left: r.right + 6, top: r.top });
        }}
      >
        {source === "streaming" ? "STR" : busName ? "BUS" : "VU"}
      </button>
      <div className="vu-tracks">
        {sides.map((s, k) => (
          <div className="vu-channel" key={s.key}>
            <div className="vu-track" title={`Canal ${s.name}`}>
              <div className="vu-fill" ref={(el) => void (fillRef.current[k] = el)} />
              <div className="vu-peak" ref={(el) => void (peakRef.current[k] = el)} />
              <span className="vu-tick vu-tick-75" />
              <span className="vu-tick vu-tick-50" />
              <span className="vu-tick vu-tick-25" />
            </div>
            <span className="vu-ch">{s.name}</span>
          </div>
        ))}
      </div>
      <div className="vu-db" title="Nivel de cada canal en dBFS">
        {sides.map((s, k) => (
          <span key={s.key} ref={(el) => void (dbRef.current[k] = el)} />
        ))}
      </div>
      <span className="vu-src" title={`Midiendo: ${label}`}>
        {label}
      </span>
      {menu && (
        <div className="vu-menu" style={{ left: menu.left, top: menu.top }} onMouseDown={(e) => e.stopPropagation()}>
          <div className="vu-menu-title">El medidor mide…</div>
          {options.map((o) => (
            <button
              key={o.key}
              type="button"
              className={`vu-menu-item ${current === o.key ? "vu-menu-on" : ""}`}
              onClick={() => {
                onSelect?.(o.source, o.busId);
                setMenu(null);
              }}
            >
              {current === o.key ? "● " : "○ "}
              {o.text}
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
