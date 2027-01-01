import { useRelDrag } from "../relDrag";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { GateSettings } from "../types";
import { Help } from "./Help";
import { GATE_DEFAULT } from "./MixerControls";
import { onMeterTick } from "../meterClock";

/** Lecturas en vivo de un canal (las del motor: picos y, con puerta, su estado). */
export type LiveMeter = {
  l: number;
  r: number;
  at: number;
  /** Puerta: pico de entrada, ganancia, abierta */
  gi?: number;
  gg?: number;
  go?: boolean;
  /** Nivelador: LUFS corto y largo plazo, ganancia dB, actuando */
  ls?: number;
  ll?: number;
  lg?: number;
  la?: boolean;
  /** Compresor: pico de entrada y reducción dB */
  ci?: number;
  cr?: number;
  /** Maximizador: pico de entrada, pico de salida, atenuación dB */
  mi?: number;
  mo?: number;
  ma?: number;
  /** Multibanda: reducción de cada banda (dB) */
  mb?: number[];
  /** Compresor multibanda: reducción de cada banda (dB) */
  mc?: number[];
  /** Procesador de voz: reducción del de-esser (dB) */
  vd?: number;
};

const MIN_DB = -80;
const pctOf = (db: number) => Math.max(0, Math.min(100, ((db - MIN_DB) / -MIN_DB) * 100));
const dbOfPct = (p: number) => MIN_DB + (Math.max(0, Math.min(100, p)) / 100) * -MIN_DB;
const toDb = (v: number) => (v > 1e-6 ? 20 * Math.log10(v) : -120);
const TICKS = [-80, -60, -50, -40, -30, -20, -10, 0];

/** Ajustes rápidos para empezar. */
const PRESETS: { name: string; hint: string; v: Partial<GateSettings> }[] = [
  { name: "Natural", hint: "Baja poco (15 dB) y suelta despacio: casi no se nota", v: { rangeDb: 15, attackMs: 2, holdMs: 350, releaseMs: 450 } },
  { name: "Locutor", hint: "Lo normal para un micro de voz con otro al lado", v: { rangeDb: 30, attackMs: 1, holdMs: 250, releaseMs: 300 } },
  { name: "Corte total", hint: "Silencio total con el micro callado (estudio ruidoso)", v: { rangeDb: 90, attackMs: 0.5, holdMs: 200, releaseMs: 150 } },
];

/**
 * Puerta de ruido gráfica: el nivel de entrada del micro en vivo con el
 * umbral encima (se arrastra), el estado (abierta/cerrada y cuánto baja) y
 * los tiempos con deslizadores. «Aprender» mide 3 s con el micro callado y
 * pone el umbral un poco por encima de lo que se cuela.
 */
export function GatePanel({
  owner,
  label,
  store,
  meterKey,
  isNative,
  onChange,
}: {
  owner: { gate?: GateSettings };
  label: string;
  store: MutableRefObject<Map<string, LiveMeter>>;
  meterKey: string;
  isNative: boolean;
  onChange: (gate: GateSettings) => void;
}) {
  const saved: GateSettings = { ...GATE_DEFAULT, ...(owner.gate ?? {}) };
  // Mientras se arrastra, lo local manda; al soltar se guarda.
  const [draft, setDraft] = useState<GateSettings | null>(null);
  const g = draft ?? saved;
  const commit = (next: GateSettings) => {
    setDraft(null);
    onChange(next);
  };
  const set = (patch: Partial<GateSettings>) => commit({ ...g, ...patch });

  // Medidor en vivo, pintado sin re-render
  const barRef = useRef<HTMLDivElement | null>(null);
  const holdRef = useRef<HTMLDivElement | null>(null);
  const ledRef = useRef<HTMLSpanElement | null>(null);
  const grRef = useRef<HTMLSpanElement | null>(null);
  const inRef = useRef<HTMLSpanElement | null>(null);
  const learn = useRef<{ until: number; max: number } | null>(null);
  const [learning, setLearning] = useState(false);
  const gRef = useRef(g);
  gRef.current = g;
  useEffect(() => {
    const shown = { v: MIN_DB, hold: MIN_DB, holdAt: 0 };
    return onMeterTick((_, dt) => {
      const m = store.current.get(meterKey);
      const fresh = m && performance.now() - m.at < 400 && m.gi !== undefined;
      const db = fresh ? toDb(m!.gi!) : -120;
      shown.v = db > shown.v ? db : Math.max(db, shown.v - 0.9 * (dt / 16.7));
      const now = performance.now();
      if (shown.v >= shown.hold || now - shown.holdAt > 1500) {
        shown.hold = shown.v;
        shown.holdAt = now;
      }
      if (barRef.current) barRef.current.style.width = `${100 - pctOf(shown.v)}%`;
      if (holdRef.current) {
        holdRef.current.style.left = `calc(${pctOf(shown.hold)}% - 1px)`;
        holdRef.current.style.opacity = shown.hold > MIN_DB ? "1" : "0";
      }
      if (inRef.current) inRef.current.textContent = fresh && shown.v > MIN_DB ? `${shown.v.toFixed(0)} dB` : "—";
      const open = !!(fresh && m!.go);
      if (ledRef.current) {
        ledRef.current.className = `gp-led ${!fresh ? "" : open ? "on" : "off"}`;
        ledRef.current.textContent = !fresh ? (gRef.current.enabled ? "Sin señal" : "Apagada") : open ? "ABIERTA" : "CERRADA";
      }
      if (grRef.current) {
        const red = fresh && m!.gg !== undefined ? toDb(m!.gg) : 0;
        grRef.current.textContent = fresh && red < -0.5 ? (red <= -80 ? "silencio" : `${red.toFixed(0)} dB`) : "";
      }
      // Aprender: el pico más alto con el micro callado
      const L = learn.current;
      if (L) {
        if (fresh) L.max = Math.max(L.max, db);
        if (now >= L.until) {
          learn.current = null;
          setLearning(false);
          const thr = Math.round(Math.min(-10, Math.max(MIN_DB, (L.max > -120 ? L.max : -70) + 6)));
          onChangeRef.current({ ...gRef.current, enabled: true, thresholdDb: thr });
        }
      }
    });
  }, [store, meterKey]);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Arrastrar el umbral sobre el medidor
  const trackRef = useRef<HTMLDivElement | null>(null);
  const rel = useRelDrag();
  const dragTo = (clientX: number) => {
    const r = trackRef.current?.getBoundingClientRect();
    if (!r) return g;
    const db = Math.round(dbOfPct(((rel.pos(clientX) - r.left) / r.width) * 100));
    return { ...g, thresholdDb: Math.min(0, Math.max(MIN_DB, db)) };
  };

  const slider = (
    key: "rangeDb" | "attackMs" | "holdMs" | "releaseMs",
    text: string,
    min: number,
    max: number,
    step: number,
    show: (v: number) => string,
    help: string,
  ) => (
    <label className="gp-row">
      <span className="gp-name">
        {text} <Help>{help}</Help>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={g[key]}
        onChange={(e) => setDraft({ ...g, [key]: Number(e.target.value) })}
        onPointerUp={(e) => commit({ ...g, [key]: Number((e.target as HTMLInputElement).value) })}
        onKeyUp={(e) => commit({ ...g, [key]: Number((e.target as HTMLInputElement).value) })}
      />
      <span className="gp-val">{show(g[key])}</span>
    </label>
  );

  return (
    <div className="gp">
      <div className="gp-head">
        <label className="check-row">
          <input type="checkbox" checked={g.enabled} aria-label={`Puerta de ruido de ${label}`} onChange={(e) => set({ enabled: e.target.checked })} />
          <span>Puerta de ruido</span>
        </label>
        <Help>
          Cierra el micro cuando nadie habla por él, para que no entren el ruido de sala ni la voz
          del otro locutor (que el AGC o el nivelador subirían y se oiría como eco). Va lo primero
          del canal, sobre el nivel real del micro. Arrastra la marca del umbral sobre el medidor:
          tiene que quedar por encima de lo que marca con el micro callado y por debajo de la voz.
          O pulsa «Aprender» con el micro callado y lo coloca solo. Solo con el motor nativo.
        </Help>
        <span className="gp-grow" />
        <span ref={ledRef} className="gp-led">—</span>
        <span ref={grRef} className="gp-gr" />
      </div>

      <div className="gp-meter">
        <div
          className="gp-track"
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-label="Umbral de la puerta"
          aria-valuemin={MIN_DB}
          aria-valuemax={0}
          aria-valuenow={g.thresholdDb}
          onPointerDown={(e) => {
            (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
            const r = e.currentTarget.getBoundingClientRect();
            rel.start(e.clientX, r.left + ((g.thresholdDb - MIN_DB) / -MIN_DB) * r.width);
            setDraft(dragTo(e.clientX));
          }}
          onPointerMove={(e) => {
            if (e.buttons & 1) setDraft(dragTo(e.clientX));
          }}
          onPointerUp={(e) => commit(dragTo(e.clientX))}
          onKeyDown={(e) => {
            const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
            if (d) {
              e.preventDefault();
              set({ thresholdDb: Math.min(0, Math.max(MIN_DB, g.thresholdDb + d * (e.shiftKey ? 5 : 1))) });
            }
          }}
        >
          <div className="gp-closed" style={{ width: `${pctOf(g.thresholdDb)}%` }} />
          <div className="gp-fill" />
          <div className="gp-cover" ref={barRef} />
          <div className="gp-hold" ref={holdRef} />
          <div className="gp-hyst" style={{ left: `${pctOf(g.thresholdDb - 4)}%` }} title="Cierra 4 dB por debajo del umbral (histéresis)" />
          <div className="gp-thr" style={{ left: `${pctOf(g.thresholdDb)}%` }}>
            <span>{g.thresholdDb} dB</span>
          </div>
        </div>
        <div className="gp-scale">
          {TICKS.map((t) => (
            <span key={t} style={{ left: `${pctOf(t)}%` }}>{t}</span>
          ))}
        </div>
        <div className="gp-legend">
          <span><i className="gp-sw-closed" /> Por debajo: cerrada</span>
          <span>Entrada: <b ref={inRef}>—</b></span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={learning || !isNative}
            title="Con el micro callado (y el otro hablando, si lo hay): mide 3 s y pone el umbral 6 dB por encima"
            onClick={() => {
              learn.current = { until: performance.now() + 3000, max: -120 };
              setLearning(true);
            }}
          >
            {learning ? "Midiendo…" : "Aprender"}
          </button>
        </div>
      </div>

      <div className="gp-presets">
        {PRESETS.map((p) => (
          <button key={p.name} type="button" className="btn btn-sm" title={p.hint} onClick={() => set({ ...p.v, enabled: true })}>
            {p.name}
          </button>
        ))}
      </div>

      {slider("rangeDb", "Rango", 0, 90, 1, (v) => (v >= 80 ? "Silencio" : `−${v} dB`),
        "Cuánto baja el micro al cerrar. 10–20 dB suena natural; 30 dB quita la fuga del otro micro; 80 o más, silencio total.")}
      {slider("attackMs", "Ataque", 0.1, 20, 0.1, (v) => `${v.toFixed(1)} ms`,
        "Lo que tarda en abrir cuando empiezas a hablar. Corto (0,5–2 ms) para no comerse el principio de las palabras.")}
      {slider("holdMs", "Mantener", 0, 1500, 10, (v) => `${Math.round(v)} ms`,
        "Lo que sigue abierta tras la última palabra antes de empezar a cerrar. Súbelo si se cortan los finales de frase o las pausas cortas.")}
      {slider("releaseMs", "Relajación", 10, 2000, 10, (v) => `${Math.round(v)} ms`,
        "Lo que tarda en bajar del todo al cerrar. Largo = cierre suave que no se nota; corto = corte seco.")}
      {!isNative && <p className="hint">Solo funciona con el motor nativo (Ajustes › Sonido).</p>}
    </div>
  );
}
