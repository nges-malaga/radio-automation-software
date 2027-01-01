import { useRelDrag } from "../relDrag";
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { MAXIMIZER_DEFAULT, MULTIBAND_DEFAULT, type MultibandSettings, VOICE_DEFAULT, type VoiceSettings, type CompressorSettings, type LevelerSettings, type MaximizerProfile, type MaximizerSettings } from "../types";
import { VOICE_GAP } from "../fxPresets";
import { Help } from "./Help";
import { onMeterTick } from "../meterClock";
import { levelerOf } from "../leveler";
import type { LiveMeter } from "./GatePanel";

/** Controles gráficos del nivelador y del compresor (mismo estilo que la puerta). */

type Store = MutableRefObject<Map<string, LiveMeter>>;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const toDb = (v: number) => (v > 1e-6 ? 20 * Math.log10(v) : -120);
const fresh = (m: LiveMeter | undefined) => !!m && performance.now() - m.at < 400;

/** Bucle de pintado (sin re-render) con el último dato del medidor. */
function useMeterLoop(store: Store, key: string, paint: (m: LiveMeter | undefined) => void) {
  const ref = useRef(paint);
  ref.current = paint;
  useEffect(() => {
    return onMeterTick(() => {
      const m = store.current.get(key);
      ref.current(fresh(m) ? m : undefined);
    });
  }, [store, key]);
}

/** Estado local mientras se arrastra; se guarda al soltar. */
function useDraft<T>(saved: T, onChange: (v: T) => void) {
  const [draft, setDraft] = useState<T | null>(null);
  const v = draft ?? saved;
  return {
    v,
    preview: (next: T) => setDraft(next),
    commit: (next: T) => {
      setDraft(null);
      onChange(next);
    },
  };
}

export function Slider({
  text,
  help,
  min,
  max,
  step,
  value,
  show,
  onPreview,
  onCommit,
}: {
  text: string;
  help: ReactNode;
  min: number;
  max: number;
  step: number;
  value: number;
  show: (v: number) => string;
  onPreview: (v: number) => void;
  onCommit: (v: number) => void;
}) {
  return (
    <label className="gp-row">
      <span className="gp-name">
        {text} <Help>{help}</Help>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onPreview(Number(e.target.value))}
        onPointerUp={(e) => onCommit(Number((e.target as HTMLInputElement).value))}
        onKeyUp={(e) => onCommit(Number((e.target as HTMLInputElement).value))}
      />
      <span className="gp-val">{show(value)}</span>
    </label>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string, string][]; onChange: (v: T) => void }) {
  return (
    <div className="dp-seg" role="radiogroup">
      {options.map(([v, text, title]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} title={title} className={value === v ? "on" : ""} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

const fmtDb = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}`;

// ------------------------------------------------------------ nivelador

const LV_MIN = -70;
const lvPct = (lufs: number) => clamp(((lufs - LV_MIN) / -LV_MIN) * 100, 0, 100);
const TARGETS = [-23, -18, -16, -14];

/** Punto del arco (0° arriba, sentido horario). */
const pt = (cx: number, cy: number, r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)] as const;
};
const arc = (cx: number, cy: number, r: number, a0: number, a1: number) => {
  const [x0, y0] = pt(cx, cy, r, a0);
  const [x1, y1] = pt(cx, cy, r, a1);
  return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} ${a1 > a0 ? 1 : 0} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
};

/**
 * Nivelador tipo «rider»: medidor de entrada con el umbral del detector
 * (arrastrable), arco de ganancia con la aguja en vivo, objetivo y medidor de
 * salida con la línea del objetivo.
 */
export function LevelerPanel({
  owner,
  label,
  store,
  meterKey,
  isNative,
  onChange,
}: {
  owner: { leveler?: LevelerSettings };
  label: string;
  store: Store;
  meterKey: string;
  isNative: boolean;
  onChange: (leveler: LevelerSettings) => void;
}) {
  const saved = levelerOf(owner) as LevelerSettings & { detectorDb: number; speed: "slow" | "fast"; idle: "hold" | "return" };
  const { v: lv, preview, commit } = useDraft(saved, onChange);
  const set = (p: Partial<LevelerSettings>) => commit({ ...lv, ...p });
  const up = lv.maxGainDb;
  const cut = lv.maxCutDb ?? up;
  const scale = Math.max(6, up, cut);
  const ang = (db: number) => (clamp(db, -scale, scale) / scale) * 120;

  const inBar = useRef<HTMLDivElement | null>(null);
  const outBar = useRef<HTMLDivElement | null>(null);
  const needle = useRef<SVGGElement | null>(null);
  const gainTxt = useRef<SVGTextElement | null>(null);
  const ltTxt = useRef<HTMLSpanElement | null>(null);
  const led = useRef<HTMLSpanElement | null>(null);
  const shown = useRef({ g: 0 });
  useMeterLoop(store, meterKey, (m) => {
    const has = m && m.lg !== undefined;
    const st = has ? m!.ls! : -120;
    const g = has ? m!.lg! : 0;
    shown.current.g += (g - shown.current.g) * 0.25;
    if (inBar.current) inBar.current.style.height = `${100 - lvPct(st)}%`;
    if (outBar.current) outBar.current.style.height = `${100 - lvPct(st + g)}%`;
    if (needle.current) needle.current.setAttribute("transform", `rotate(${ang(shown.current.g).toFixed(2)} 100 96)`);
    if (gainTxt.current) gainTxt.current.textContent = has ? `${fmtDb(g)} dB` : "—";
    if (ltTxt.current) ltTxt.current.textContent = has && m!.ll! > -100 ? `${m!.ll!.toFixed(1)} LUFS` : "—";
    if (led.current) {
      led.current.className = `gp-led ${!has ? "" : m!.la ? "on" : "off"}`;
      led.current.textContent = !has ? (lv.enabled ? "Sin señal" : "Apagado") : m!.la ? "ACTÚA" : "EN ESPERA";
    }
  });

  // Arrastrar el umbral del detector sobre el medidor de entrada
  const track = useRef<HTMLDivElement | null>(null);
  const rel = useRelDrag();
  const thrAt = (y: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.round(clamp(LV_MIN + (1 - (rel.pos(y) - r.top) / r.height) * -LV_MIN, -70, -15));
  };

  const ticks = [-60, -48, -36, -24, -12, 0];
  return (
    <div className="gp dp">
      <div className="gp-head">
        <label className="check-row">
          <input type="checkbox" checked={lv.enabled} aria-label={`Nivelador automático de ${label}`} onChange={(e) => set({ enabled: e.target.checked })} />
          <span>Nivelador automático</span>
        </label>
        <Help>
          Sube o baja el canal despacio para que suene siempre a la sonoridad objetivo (LUFS), como
          un técnico con la mano en el fader. Solo actúa cuando la entrada pasa el umbral del
          detector (la marca naranja del medidor de entrada): por debajo se queda quieto, así no
          sube el ruido de sala ni un micro callado. Pon el umbral por encima de lo que marca con
          el micro callado y por debajo de la voz.
        </Help>
        <span className="gp-grow" />
        <span ref={led} className="gp-led">—</span>
      </div>

      <div className="dp-main">
        <div className="dp-vcol">
          <span className="dp-cap">Entrada</span>
          <div
            className="dp-vtrack"
            ref={track}
            role="slider"
            tabIndex={0}
            aria-label="Umbral del detector"
            aria-valuenow={lv.detectorDb}
            title="Arrastra: umbral del detector"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              const r = e.currentTarget.getBoundingClientRect();
              rel.start(e.clientY, r.top + (1 - (lv.detectorDb - LV_MIN) / -LV_MIN) * r.height);
              preview({ ...lv, detectorDb: thrAt(e.clientY) });
            }}
            onPointerMove={(e) => e.buttons & 1 && preview({ ...lv, detectorDb: thrAt(e.clientY) })}
            onPointerUp={(e) => commit({ ...lv, detectorDb: thrAt(e.clientY) })}
            onKeyDown={(e) => {
              const d = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
              if (d) {
                e.preventDefault();
                set({ detectorDb: clamp(lv.detectorDb! + d * (e.shiftKey ? 5 : 1), -70, -15) });
              }
            }}
          >
            <div className="dp-vfill" />
            <div className="dp-vcover" ref={inBar} />
            <div className="dp-vidle" style={{ height: `${lvPct(lv.detectorDb!)}%` }} />
            <div className="dp-vthr" style={{ bottom: `${lvPct(lv.detectorDb!)}%` }}>
              <span>{lv.detectorDb}</span>
            </div>
          </div>
        </div>
        <div className="dp-vscale">
          {ticks.map((t) => (
            <span key={t} style={{ bottom: `${lvPct(t)}%` }}>{t}</span>
          ))}
        </div>

        <div className="dp-center">
          <svg viewBox="0 0 200 150" className="dp-arc" aria-hidden="true">
            <path d={arc(100, 96, 78, -120, 120)} className="dp-arc-bg" />
            <path d={arc(100, 96, 78, ang(-cut), 0)} className="dp-arc-cut" />
            <path d={arc(100, 96, 78, 0, ang(up))} className="dp-arc-up" />
            {[-scale, -scale / 2, 0, scale / 2, scale].map((d) => {
              const [x, y] = pt(100, 96, 92, ang(d));
              return (
                <text key={d} x={x} y={y + 3} className="dp-arc-tick">
                  {d > 0 ? `+${Math.round(d)}` : Math.round(d)}
                </text>
              );
            })}
            <g ref={needle}>
              <line x1={100} y1={96} x2={100} y2={26} className="dp-needle" />
              <circle cx={100} cy={18} r={6} className="dp-needle-dot" />
            </g>
            <circle cx={100} cy={96} r={4} className="dp-needle-hub" />
            <text x={100} y={124} className="dp-arc-val" ref={gainTxt}>—</text>
            <text x={100} y={140} className="dp-arc-cap">GANANCIA</text>
          </svg>
          <div className="dp-target">
            <button type="button" className="btn btn-sm" onClick={() => set({ targetLufs: clamp(lv.targetLufs - 1, -30, -8) })} aria-label="Bajar objetivo">−</button>
            <span className="dp-target-v">{lv.targetLufs}<small> LUFS</small></span>
            <button type="button" className="btn btn-sm" onClick={() => set({ targetLufs: clamp(lv.targetLufs + 1, -30, -8) })} aria-label="Subir objetivo">+</button>
            <Help>Sonoridad a la que lleva el canal. Voz para FM/streaming: −16 a −18. EBU R128 (TV): −23.</Help>
          </div>
          <div className="dp-chips">
            {TARGETS.map((t) => (
              <button key={t} type="button" className={`dp-chip ${lv.targetLufs === t ? "on" : ""}`} onClick={() => set({ targetLufs: t })}>
                {t}
              </button>
            ))}
          </div>
          <div className="dp-small">Largo plazo: <b ref={ltTxt}>—</b></div>
        </div>

        <div className="dp-vcol">
          <span className="dp-cap">Salida</span>
          <div className="dp-vtrack dp-static">
            <div className="dp-vfill" />
            <div className="dp-vcover" ref={outBar} />
            <div className="dp-vtarget" style={{ bottom: `${lvPct(lv.targetLufs)}%` }} title="Objetivo" />
          </div>
        </div>
      </div>

      <Slider text="Subida máx." min={0} max={18} step={1} value={up} show={(v) => `+${v} dB`}
        help="Lo más que puede subir el canal. Con 6–9 dB recupera una voz que se aleja del micro sin disparar el ruido."
        onPreview={(v) => preview({ ...lv, maxGainDb: v })} onCommit={(v) => commit({ ...lv, maxGainDb: v })} />
      <Slider text="Bajada máx." min={0} max={18} step={1} value={cut} show={(v) => `−${v} dB`}
        help="Lo más que puede bajar el canal cuando alguien habla demasiado fuerte."
        onPreview={(v) => preview({ ...lv, maxCutDb: v })} onCommit={(v) => commit({ ...lv, maxCutDb: v })} />
      <div className="gp-row">
        <span className="gp-name">Velocidad <Help>Lenta (3 s): corrige como una persona, no se nota. Rápida (1 s): para entrevistas o llamadas con niveles muy distintos.</Help></span>
        <Seg value={lv.speed ?? "slow"} onChange={(speed) => set({ speed })} options={[["slow", "Lenta", "Ventana de 3 s"], ["fast", "Rápida", "Ventana de 1 s"]]} />
        <span />
      </div>
      <div className="gp-row">
        <span className="gp-name">Sin señal <Help>Qué hace con la entrada por debajo del umbral: mantener la última ganancia (natural en una charla) o volver poco a poco a 0 dB.</Help></span>
        <Seg value={lv.idle ?? "hold"} onChange={(idle) => set({ idle })} options={[["hold", "Mantener", "Se queda como estaba"], ["return", "Volver a 0", "Vuelve despacio a 0 dB"]]} />
        <span />
      </div>
      {!isNative && <p className="hint">Los medidores en vivo solo se ven con el motor nativo.</p>}
    </div>
  );
}

// ------------------------------------------------------------ compresor

export const COMP_DEFAULT: CompressorSettings = { enabled: false, thresholdDb: -18, ratio: 3, attackMs: 10, releaseMs: 200, makeupDb: 0 };
const C_MIN = -60;
const KNEE = 6;
const curveGr = (x: number, thr: number, ratio: number) => {
  const slope = 1 - 1 / ratio;
  const over = x - thr;
  if (over <= -KNEE / 2) return 0;
  if (over >= KNEE / 2) return -slope * over;
  const k = over + KNEE / 2;
  return (-slope * k * k) / (2 * KNEE);
};
const C_PRESETS: { name: string; hint: string; v: Partial<CompressorSettings> }[] = [
  { name: "Voz suave", hint: "Iguala sin que se note", v: { thresholdDb: -20, ratio: 2.5, attackMs: 10, releaseMs: 150, makeupDb: 3 } },
  { name: "Locutor", hint: "Voz de radio, presente y pegada", v: { thresholdDb: -24, ratio: 4, attackMs: 5, releaseMs: 120, makeupDb: 6 } },
  { name: "Música", hint: "Pega la mezcla sin aplastarla", v: { thresholdDb: -14, ratio: 2, attackMs: 30, releaseMs: 300, makeupDb: 1 } },
  { name: "Limitar", hint: "Solo frena los picos", v: { thresholdDb: -6, ratio: 10, attackMs: 1, releaseMs: 80, makeupDb: 0 } },
];

/**
 * Compresor: curva de transferencia (umbral arrastrable) con el punto de
 * trabajo en vivo, medidor de reducción y los tiempos con deslizadores.
 */
export function CompressorPanel({
  owner,
  label,
  store,
  meterKey,
  isNative,
  onChange,
}: {
  owner: { compressor?: CompressorSettings };
  label: string;
  store: Store;
  meterKey: string;
  isNative: boolean;
  onChange: (c: CompressorSettings) => void;
}) {
  const saved: CompressorSettings = { ...COMP_DEFAULT, ...(owner.compressor ?? {}) };
  const { v: c, preview, commit } = useDraft(saved, onChange);
  const set = (p: Partial<CompressorSettings>) => commit({ ...c, ...p });

  const W = 170;
  const X = (db: number) => ((clamp(db, C_MIN, 0) - C_MIN) / -C_MIN) * W;
  const Y = (db: number) => W - ((clamp(db, C_MIN, 0) - C_MIN) / -C_MIN) * W;
  let path = "";
  for (let x = C_MIN; x <= 0; x += 1) path += `${x === C_MIN ? "M" : "L"}${X(x).toFixed(1)} ${Y(x + curveGr(x, c.thresholdDb, c.ratio) + c.makeupDb).toFixed(1)}`;

  const dot = useRef<SVGCircleElement | null>(null);
  const grBar = useRef<HTMLDivElement | null>(null);
  const grHold = useRef<HTMLDivElement | null>(null);
  const grTxt = useRef<HTMLSpanElement | null>(null);
  const cRef = useRef(c);
  cRef.current = c;
  const sh = useRef({ gr: 0, hold: 0, holdAt: 0, x: -120 });
  useMeterLoop(store, meterKey, (m) => {
    const has = m && m.cr !== undefined;
    const s = sh.current;
    const gr = has ? m!.cr! : 0;
    s.gr = gr < s.gr ? gr : s.gr + (gr - s.gr) * 0.15;
    const now = performance.now();
    if (s.gr <= s.hold || now - s.holdAt > 1500) {
      s.hold = s.gr;
      s.holdAt = now;
    }
    const x = has ? toDb(m!.ci!) : -120;
    s.x = x > s.x ? x : Math.max(x, s.x - 0.9);
    const pct = (db: number) => clamp((-db / 24) * 100, 0, 100);
    if (grBar.current) grBar.current.style.height = `${pct(s.gr)}%`;
    if (grHold.current) {
      grHold.current.style.top = `${pct(s.hold)}%`;
      grHold.current.style.opacity = s.hold < -0.5 ? "1" : "0";
    }
    if (grTxt.current) grTxt.current.textContent = has ? `${s.gr.toFixed(1)} dB` : "—";
    if (dot.current) {
      const cc = cRef.current;
      const vis = s.x > C_MIN;
      dot.current.style.opacity = vis ? "1" : "0";
      if (vis) {
        dot.current.setAttribute("cx", X(s.x).toFixed(1));
        dot.current.setAttribute("cy", Y(s.x + (has ? s.gr : curveGr(s.x, cc.thresholdDb, cc.ratio)) + cc.makeupDb).toFixed(1));
      }
    }
  });

  const svg = useRef<SVGSVGElement | null>(null);
  const rel = useRelDrag();
  const thrAt = (clientX: number) => {
    const r = svg.current!.getBoundingClientRect();
    return Math.round(clamp(C_MIN + ((rel.pos(clientX) - r.left) / r.width) * -C_MIN, C_MIN, 0));
  };

  return (
    <div className="gp dp">
      <div className="gp-head">
        <label className="check-row">
          <input type="checkbox" checked={c.enabled} aria-label={`Compresor de ${label}`} onChange={(e) => set({ enabled: e.target.checked })} />
          <span>Compresor</span>
        </label>
        <Help>
          Por encima del umbral, reduce la diferencia entre lo fuerte y lo flojo según el ratio
          (4:1 = por cada 4 dB que pasan del umbral sale 1). La curva muestra la entrada (abajo) y
          la salida (izquierda); el punto es por dónde trabaja ahora. Arrastra sobre la curva para
          mover el umbral. Con 3–6 dB de reducción en la voz suena natural.
        </Help>
        <span className="gp-grow" />
        <span className="gp-gr">GR <span ref={grTxt}>—</span></span>
      </div>

      <div className="dp-main dp-comp">
        <svg
          ref={svg}
          viewBox={`0 0 ${W} ${W}`}
          className="dp-curve"
          role="slider"
          tabIndex={0}
          aria-label="Umbral del compresor"
          aria-valuenow={c.thresholdDb}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            const r = e.currentTarget.getBoundingClientRect();
            rel.start(e.clientX, r.left + ((c.thresholdDb - C_MIN) / -C_MIN) * r.width);
            preview({ ...c, thresholdDb: thrAt(e.clientX) });
          }}
          onPointerMove={(e) => e.buttons & 1 && preview({ ...c, thresholdDb: thrAt(e.clientX) })}
          onPointerUp={(e) => commit({ ...c, thresholdDb: thrAt(e.clientX) })}
          onKeyDown={(e) => {
            const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
            if (d) {
              e.preventDefault();
              set({ thresholdDb: clamp(c.thresholdDb + d * (e.shiftKey ? 5 : 1), C_MIN, 0) });
            }
          }}
        >
          {[-48, -36, -24, -12].map((d) => (
            <g key={d} className="dp-grid">
              <line x1={X(d)} y1={0} x2={X(d)} y2={W} />
              <line x1={0} y1={Y(d)} x2={W} y2={Y(d)} />
              <text x={X(d) + 2} y={W - 3}>{d}</text>
            </g>
          ))}
          <line x1={0} y1={W} x2={W} y2={0} className="dp-unity" />
          <rect x={X(c.thresholdDb)} y={0} width={W - X(c.thresholdDb)} height={W} className="dp-over" />
          <line x1={X(c.thresholdDb)} y1={0} x2={X(c.thresholdDb)} y2={W} className="dp-thr-line" />
          <text x={X(c.thresholdDb) + 3} y={12} className="dp-thr-txt">{c.thresholdDb} dB</text>
          <path d={path} className="dp-curve-path" />
          <circle ref={dot} r={5} className="dp-dot" style={{ opacity: 0 }} />
        </svg>
        <div className="dp-vcol">
          <span className="dp-cap">Reduc.</span>
          <div className="dp-vtrack dp-static dp-gr">
            <div className="dp-grfill" ref={grBar} />
            <div className="dp-grhold" ref={grHold} />
          </div>
        </div>
        <div className="dp-vscale dp-grscale">
          {[0, -6, -12, -18, -24].map((t) => (
            <span key={t} style={{ top: `${(-t / 24) * 100}%` }}>{t}</span>
          ))}
        </div>
      </div>

      <div className="gp-presets">
        {C_PRESETS.map((p) => (
          <button key={p.name} type="button" className="btn btn-sm" title={p.hint} onClick={() => set({ ...p.v, enabled: true })}>
            {p.name}
          </button>
        ))}
      </div>

      <Slider text="Umbral" min={-60} max={0} step={1} value={c.thresholdDb} show={(v) => `${v} dB`}
        help="A partir de qué nivel empieza a comprimir. También se arrastra sobre la curva."
        onPreview={(v) => preview({ ...c, thresholdDb: v })} onCommit={(v) => commit({ ...c, thresholdDb: v })} />
      <Slider text="Ratio" min={1} max={20} step={0.5} value={c.ratio} show={(v) => `${v}:1`}
        help="Cuánto comprime lo que pasa del umbral. 2:1 suave, 4:1 voz de radio, 10:1 o más ya es limitar."
        onPreview={(v) => preview({ ...c, ratio: v })} onCommit={(v) => commit({ ...c, ratio: v })} />
      <Slider text="Ataque" min={0.1} max={100} step={0.1} value={c.attackMs} show={(v) => `${v.toFixed(1)} ms`}
        help="Lo que tarda en empezar a comprimir. Corto frena los picos; más largo (10–30 ms) deja pasar la pegada de las consonantes."
        onPreview={(v) => preview({ ...c, attackMs: v })} onCommit={(v) => commit({ ...c, attackMs: v })} />
      <Slider text="Relajación" min={10} max={2000} step={10} value={c.releaseMs} show={(v) => `${Math.round(v)} ms`}
        help="Lo que tarda en soltar. Muy corto hace «bombear» la señal; 100–300 ms es lo habitual en voz."
        onPreview={(v) => preview({ ...c, releaseMs: v })} onCommit={(v) => commit({ ...c, releaseMs: v })} />
      <Slider text="Ganancia" min={0} max={24} step={0.5} value={c.makeupDb} show={(v) => `+${v.toFixed(1)} dB`}
        help="Recupera el volumen que quita la compresión (make-up). Ponla parecida a la reducción media."
        onPreview={(v) => preview({ ...c, makeupDb: v })} onCommit={(v) => commit({ ...c, makeupDb: v })} />
      {!isNative && <p className="hint">Los medidores en vivo solo se ven con el motor nativo.</p>}
    </div>
  );
}

// ------------------------------------------------------------ maximizador

/** Deslizador vertical (arrastrar o flechas) con su valor debajo. */
function VFader({
  label,
  value,
  min,
  max,
  step,
  fmt,
  onPreview,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  fmt: (v: number) => string;
  onPreview: (v: number) => void;
  onCommit: (v: number) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const rel = useRelDrag();
  const pct = ((value - min) / (max - min)) * 100;
  const at = (y: number) => {
    const r = ref.current!.getBoundingClientRect();
    const v = min + (1 - (rel.pos(y) - r.top) / r.height) * (max - min);
    return clamp(Math.round(v / step) * step, min, max);
  };
  return (
    <div className="dp-vcol">
      <span className="dp-cap">{label}</span>
      <div
        className="dp-vtrack dp-vfader"
        ref={ref}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const r = e.currentTarget.getBoundingClientRect();
          rel.start(e.clientY, r.top + (1 - (value - min) / (max - min)) * r.height);
          onPreview(at(e.clientY));
        }}
        onPointerMove={(e) => e.buttons & 1 && onPreview(at(e.clientY))}
        onPointerUp={(e) => onCommit(at(e.clientY))}
        onKeyDown={(e) => {
          const d = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
          if (d) {
            e.preventDefault();
            onCommit(clamp(Math.round((value + d * step * (e.shiftKey ? 10 : 1)) / step) * step, min, max));
          }
        }}
      >
        <div className="dp-vf-fill" style={{ height: `${pct}%` }} />
        <div className="dp-vf-thumb" style={{ bottom: `${pct}%` }} />
      </div>
      <span className="dp-vf-val">{fmt(value)}</span>
    </div>
  );
}

const M_MIN = -48;
const mPct = (db: number) => clamp(((db - M_MIN) / -M_MIN) * 100, 0, 100);
const BAND_NAMES = ["Graves", "Medio-graves", "Medios", "Presencia", "Agudos"];
const MB_PROFILES: [MaximizerProfile, string, string][] = [
  ["transparente", "Transparente", "Limita poco cada banda: casi como el de banda única, más limpio"],
  ["radio", "Radio", "Equilibrado, con un punto de graves y brillo"],
  ["urbano", "Pop/Urbano", "Graves y brillo marcados, muy denso"],
  ["hablado", "Hablado", "Voz al frente: menos graves y más presencia"],
];
const MX_PRESETS: { name: string; hint: string; v: Partial<MaximizerSettings> }[] = [
  { name: "Suave", hint: "Solo frena los picos y sube un poco", v: { thresholdDb: -3, ceilingDb: -1, autoRelease: true } },
  { name: "Radio", hint: "Música con presencia y nivel igualado", v: { thresholdDb: -6, ceilingDb: -1, autoRelease: true } },
  { name: "Fuerte", hint: "Muy densa (se nota en la dinámica)", v: { thresholdDb: -10, ceilingDb: -1, autoRelease: true } },
  { name: "Streaming", hint: "Techo más bajo para que el MP3/AAC no sature", v: { thresholdDb: -6, ceilingDb: -1.5, autoRelease: true } },
];

/**
 * Maximizador (como el L1): umbral y techo como faders, con la entrada, la
 * atenuación y la salida en vivo; relajación manual o automática (ARC).
 */
export function MaximizerPanel({
  owner,
  label,
  store,
  meterKey,
  onChange,
}: {
  owner: { maximizer?: MaximizerSettings };
  label: string;
  store: Store;
  meterKey: string;
  isNative: boolean;
  onChange: (m: MaximizerSettings) => void;
}) {
  const saved: MaximizerSettings = { ...MAXIMIZER_DEFAULT, ...(owner.maximizer ?? {}) };
  const { v: m, preview, commit } = useDraft(saved, onChange);
  const set = (p: Partial<MaximizerSettings>) => commit({ ...m, ...p });

  const inBar = useRef<HTMLDivElement | null>(null);
  const outBar = useRef<HTMLDivElement | null>(null);
  const grBar = useRef<HTMLDivElement | null>(null);
  const grTxt = useRef<HTMLSpanElement | null>(null);
  const sh = useRef({ i: -120, o: -120, gr: 0, b: [0, 0, 0, 0, 0] });
  const bandRefs = useRef<(HTMLDivElement | null)[]>([]);
  useMeterLoop(store, meterKey, (mt) => {
    const bands = mt?.mb;
    for (let k = 0; k < 5; k++) {
      const v = bands?.[k] ?? 0;
      const cur = sh.current.b[k];
      sh.current.b[k] = v < cur ? v : cur + (v - cur) * 0.15;
      const el = bandRefs.current[k];
      if (el) el.style.height = `${clamp((-sh.current.b[k] / 12) * 100, 0, 100)}%`;
    }
    const has = mt && mt.ma !== undefined;
    const st = sh.current;
    const i = has ? toDb(mt!.mi!) : -120;
    const o = has ? toDb(mt!.mo!) : -120;
    const gr = has ? mt!.ma! : 0;
    st.i = i > st.i ? i : Math.max(i, st.i - 0.9);
    st.o = o > st.o ? o : Math.max(o, st.o - 0.9);
    st.gr = gr < st.gr ? gr : st.gr + (gr - st.gr) * 0.15;
    if (inBar.current) inBar.current.style.height = `${100 - mPct(st.i)}%`;
    if (outBar.current) outBar.current.style.height = `${100 - mPct(st.o)}%`;
    if (grBar.current) grBar.current.style.height = `${clamp((-st.gr / 24) * 100, 0, 100)}%`;
    if (grTxt.current) grTxt.current.textContent = has ? `${st.gr.toFixed(1)} dB` : "—";
  });

  const ticks = [-48, -36, -24, -12, -6, 0];
  return (
    <div className="gp dp">
      <div className="gp-head">
        <label className="check-row">
          <input type="checkbox" checked={m.enabled} aria-label={`Maximizador de ${label}`} onChange={(e) => set({ enabled: e.target.checked })} />
          <span>Maximizador</span>
        </label>
        <Help>
          Limitador de ladrillo con anticipación, como el L1: sube la señal tanto como bajes el umbral y
          la frena antes de cada pico para que nunca pase del techo. Así las canciones suenan con más
          fuerza y parecidas entre sí. Va lo último de la cadena (tras compresor y plugins). Con −6 dB de
          umbral la atenuación suele moverse entre 2 y 6 dB; si pasa de 8–10 dB a menudo, se nota en la
          dinámica. El techo a −1 dB (o −1,5 dB si emites en MP3/AAC) evita que el códec sature.
        </Help>
        <span className="gp-grow" />
        <span className="gp-gr">Atenuación <span ref={grTxt}>—</span></span>
      </div>

      <div className="gp-row">
        <span className="gp-name">
          Tipo <Help>Banda única (como el L1): sube y frena todo a la vez; respeta el sonido de cada mezcla. Multibanda (como el L3): limita graves, medios y agudos por separado, así las canciones de distintas producciones suenan parecidas y un bombo fuerte no hunde la voz.</Help>
        </span>
        <Seg
          value={m.mode === "multi" ? "multi" : "single"}
          onChange={(mode) => set({ mode })}
          options={[["single", "Banda única", "Como el L1"], ["multi", "Multibanda", "5 bandas, como el L3"]]}
        />
        <span />
      </div>
      {m.mode === "multi" && (
        <div className="gp-row">
          <span className="gp-name">
            Perfil <Help>Cómo reparte el trabajo entre las 5 bandas (cortes en 120, 500, 2000 y 7000 Hz): cuánto limita cada una y un ligero color de ecualización.</Help>
          </span>
          <select aria-label="Perfil del maximizador" value={m.profile ?? "radio"} onChange={(e) => set({ profile: e.target.value as MaximizerProfile })} title={MB_PROFILES.find((p) => p[0] === (m.profile ?? "radio"))?.[2]}>
            {MB_PROFILES.map(([v, t, h]) => (
              <option key={v} value={v} title={h}>
                {t}
              </option>
            ))}
          </select>
          <span />
        </div>
      )}

      <div className="dp-main dp-max">
        <div className="dp-vcol">
          <span className="dp-cap">Entrada</span>
          <div className="dp-vtrack dp-static">
            <div className="dp-vfill" />
            <div className="dp-vcover" ref={inBar} />
          </div>
        </div>
        <div className="dp-vscale">
          {ticks.map((t) => (
            <span key={t} style={{ bottom: `${mPct(t)}%` }}>{t}</span>
          ))}
        </div>
        <VFader
          label="Umbral"
          value={m.thresholdDb}
          min={-30}
          max={0}
          step={0.1}
          fmt={(v) => `${v.toFixed(1)} dB`}
          onPreview={(v) => preview({ ...m, thresholdDb: v })}
          onCommit={(v) => commit({ ...m, thresholdDb: v })}
        />
        <div className="dp-vcol">
          <span className="dp-cap">Atenuación</span>
          <div className="dp-vtrack dp-static dp-gr">
            <div className="dp-grfill" ref={grBar} />
          </div>
        </div>
        {m.mode === "multi" && (
          <div className="dp-vcol">
            <span className="dp-cap">Bandas</span>
            <div className="dp-bands" title="Reducción de cada banda (0 a −12 dB)">
              {BAND_NAMES.map((n, k) => (
                <div key={n} className="dp-band" title={n}>
                  <div className="dp-grfill" ref={(el) => { bandRefs.current[k] = el; }} />
                </div>
              ))}
            </div>
          </div>
        )}
        <VFader
          label="Techo"
          value={m.ceilingDb}
          min={-6}
          max={0}
          step={0.1}
          fmt={(v) => `${v.toFixed(1)} dB`}
          onPreview={(v) => preview({ ...m, ceilingDb: v })}
          onCommit={(v) => commit({ ...m, ceilingDb: v })}
        />
        <div className="dp-vcol">
          <span className="dp-cap">Salida</span>
          <div className="dp-vtrack dp-static">
            <div className="dp-vfill" />
            <div className="dp-vcover" ref={outBar} />
            <div className="dp-vtarget" style={{ bottom: `${mPct(m.ceilingDb)}%` }} title="Techo" />
          </div>
        </div>
      </div>

      <div className="gp-presets">
        {MX_PRESETS.map((p) => (
          <button key={p.name} type="button" className="btn btn-sm" title={p.hint} onClick={() => set({ ...p.v, enabled: true })}>
            {p.name}
          </button>
        ))}
      </div>

      <div className="gp-row">
        <span className="gp-name">
          Relajación <Help>Lo que tarda en soltar tras un pico. Automática (ARC): rápida tras golpes sueltos y lenta cuando limita sin parar, que es lo que menos se nota.</Help>
        </span>
        <Seg
          value={m.autoRelease ? "auto" : "manual"}
          onChange={(v) => set({ autoRelease: v === "auto" })}
          options={[["auto", "Automática (ARC)", "Según el programa"], ["manual", "Manual", "La que pongas abajo"]]}
        />
        <span />
      </div>
      {!m.autoRelease && (
        <Slider text="Tiempo" min={1} max={1000} step={1} value={m.releaseMs} show={(v) => `${Math.round(v)} ms`}
          help="Corto (10–50 ms): más fuerte pero puede distorsionar los graves. Largo (200–500 ms): más limpio, menos nivel."
          onPreview={(v) => preview({ ...m, releaseMs: v })} onCommit={(v) => commit({ ...m, releaseMs: v })} />
      )}
    </div>
  );
}

// ------------------------------------------------------------ compresor multibanda

const MC_BANDS = ["Graves", "Cuerpo", "Medios", "Presencia", "Brillo"];
const MC_RANGES = ["< 120", "120–500", "500–2k", "2k–7k", "> 7k"];
const MC_PRESETS: { name: string; hint: string; v: Omit<MultibandSettings, "enabled"> }[] = [
  { name: "Hueco para la voz", hint: "Para la música mientras se habla: aparta la zona de la voz y deja graves y brillo", v: VOICE_GAP },
  {
    name: "Música pareja",
    hint: "Iguala un poco cada zona: canciones de distintas épocas suenan más parecidas",
    v: { bands: [[-22, 2, 1], [-24, 1.8, 0], [-26, 1.8, 0], [-30, 2, 0.5], [-36, 2, 1]].map(([thresholdDb, ratio, gainDb]) => ({ thresholdDb, ratio, gainDb })), attackMs: 20, releaseMs: 250 },
  },
  { name: "Plano", hint: "Sin compresión ni color: para empezar de cero", v: { bands: MC_BANDS.map(() => ({ thresholdDb: -24, ratio: 1, gainDb: 0 })), attackMs: 20, releaseMs: 250 } },
];

/** Compresor multibanda: por cada banda, umbral, ratio y ganancia, con su reducción en vivo. */
export function MultibandPanel({
  owner,
  label,
  store,
  meterKey,
  isNative,
  onChange,
}: {
  owner: { multiband?: MultibandSettings };
  label: string;
  store: Store;
  meterKey: string;
  isNative: boolean;
  onChange: (m: MultibandSettings) => void;
}) {
  const saved: MultibandSettings = { ...MULTIBAND_DEFAULT, ...(owner.multiband ?? {}) };
  const { v: m, preview, commit } = useDraft(saved, onChange);
  const set = (p: Partial<MultibandSettings>) => commit({ ...m, ...p });
  const withBand = (k: number, p: Partial<MultibandSettings["bands"][number]>): MultibandSettings => ({ ...m, bands: m.bands.map((b, i) => (i === k ? { ...b, ...p } : b)) });

  const bars = useRef<(HTMLDivElement | null)[]>([]);
  const txts = useRef<(HTMLSpanElement | null)[]>([]);
  const gr = useRef([0, 0, 0, 0, 0]);
  useMeterLoop(store, meterKey, (mt) => {
    for (let k = 0; k < 5; k++) {
      const v = mt?.mc?.[k] ?? 0;
      const cur = gr.current[k];
      gr.current[k] = v < cur ? v : cur + (v - cur) * 0.15;
      const bar = bars.current[k];
      const txt = txts.current[k];
      if (bar) bar.style.height = `${clamp((-gr.current[k] / 18) * 100, 0, 100)}%`;
      if (txt) txt.textContent = mt?.mc ? gr.current[k].toFixed(1) : "—";
    }
  });
  const num = (k: number, key: "thresholdDb" | "ratio" | "gainDb", text: string, min: number, max: number, step: number) => (
    <label className="mc-field">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={m.bands[k][key]}
        aria-label={`${text}, ${MC_BANDS[k]}`}
        onChange={(e) => preview(withBand(k, { [key]: Number(e.target.value) }))}
        onPointerUp={(e) => commit(withBand(k, { [key]: Number((e.target as HTMLInputElement).value) }))}
        onKeyUp={(e) => commit(withBand(k, { [key]: Number((e.target as HTMLInputElement).value) }))}
      />
      <span>{key === "ratio" ? `${m.bands[k].ratio.toFixed(1)}:1` : key === "gainDb" ? `${fmtDb(m.bands[k].gainDb)} dB` : `${m.bands[k].thresholdDb} dB`}</span>
    </label>
  );

  return (
    <div className="gp dp">
      <div className="gp-head">
        <label className="check-row">
          <input type="checkbox" checked={m.enabled} aria-label={`Compresor multibanda de ${label}`} onChange={(e) => set({ enabled: e.target.checked })} />
          <span>Compresor multibanda</span>
        </label>
        <Help>
          Divide el sonido en 5 zonas y comprime cada una por su cuenta. Sirve, por ejemplo, para apartar en la música solo la zona
          de la voz. El umbral dice desde dónde actúa; el ratio, cuánto frena; la ganancia sube o baja la zona entera. Se pone y se
          quita con una transición corta, sin chasquidos, también desde una escena.
        </Help>
        <span className="gp-grow" />
      </div>
      <div className="mc-grid">
        <span className="mc-name" />
        {MC_BANDS.map((n, k) => (
          <span key={n} className="mc-band">
            <b>{n}</b>
            <small>{MC_RANGES[k]} Hz</small>
          </span>
        ))}
        <span className="mc-name">Reducción</span>
        {MC_BANDS.map((n, k) => (
          <span key={n} className="mc-gr" title={`Reducción en ${n} (0 a −18 dB)`}>
            <span className="mc-bar">
              <span className="dp-grfill" ref={(el) => { bars.current[k] = el as HTMLDivElement | null; }} />
            </span>
            <span ref={(el) => { txts.current[k] = el; }}>—</span>
          </span>
        ))}
        <span className="mc-name">Umbral</span>
        {MC_BANDS.map((n, k) => <span key={n}>{num(k, "thresholdDb", "Umbral", -60, 0, 1)}</span>)}
        <span className="mc-name">Ratio</span>
        {MC_BANDS.map((n, k) => <span key={n}>{num(k, "ratio", "Ratio", 1, 10, 0.1)}</span>)}
        <span className="mc-name">Ganancia</span>
        {MC_BANDS.map((n, k) => <span key={n}>{num(k, "gainDb", "Ganancia", -12, 12, 0.5)}</span>)}
      </div>
      <div className="gp-presets">
        {MC_PRESETS.map((p) => (
          <button key={p.name} type="button" className="btn btn-sm" title={p.hint} onClick={() => commit({ ...structuredClone(p.v), enabled: true })}>
            {p.name}
          </button>
        ))}
      </div>
      <Slider text="Ataque" min={1} max={200} step={1} value={m.attackMs} show={(v) => `${Math.round(v)} ms`}
        help="Lo que tarda en frenar. Corto: más control; largo: respeta los golpes."
        onPreview={(v) => preview({ ...m, attackMs: v })} onCommit={(v) => commit({ ...m, attackMs: v })} />
      <Slider text="Relajación" min={30} max={1500} step={10} value={m.releaseMs} show={(v) => `${Math.round(v)} ms`}
        help="Lo que tarda en soltar. Con música, 200–400 ms suena natural."
        onPreview={(v) => preview({ ...m, releaseMs: v })} onCommit={(v) => commit({ ...m, releaseMs: v })} />
      {!isNative && <p className="hint">Este efecto necesita el motor de audio nativo.</p>}
    </div>
  );
}

// ------------------------------------------------------------ procesador de voz

type Coefs = { b: [number, number, number]; a: [number, number] };
const RATE = 48000;
function bq(kind: "hp" | "peak", f0: number, q: number, gainDb = 0): Coefs {
  const w = (2 * Math.PI * f0) / RATE;
  const sn = Math.sin(w);
  const cs = Math.cos(w);
  const alpha = sn / (2 * q);
  if (kind === "peak") {
    const A = 10 ** (gainDb / 40);
    const a0 = 1 + alpha / A;
    return { b: [(1 + alpha * A) / a0, (-2 * cs) / a0, (1 - alpha * A) / a0], a: [(-2 * cs) / a0, (1 - alpha / A) / a0] };
  }
  const a0 = 1 + alpha;
  return { b: [(1 + cs) / 2 / a0, -(1 + cs) / a0, (1 + cs) / 2 / a0], a: [(-2 * cs) / a0, (1 - alpha) / a0] };
}
/** Respuesta (dB) de un biquad a la frecuencia f. */
function magDb(c: Coefs, f: number): number {
  const w = (2 * Math.PI * f) / RATE;
  const re = (k: number[]) => k[0] + k[1] * Math.cos(-w) + k[2] * Math.cos(-2 * w);
  const im = (k: number[]) => k[1] * Math.sin(-w) + k[2] * Math.sin(-2 * w);
  const num = Math.hypot(re(c.b), im(c.b));
  const den = Math.hypot(re([1, c.a[0], c.a[1]]), im([1, c.a[0], c.a[1]]));
  return 20 * Math.log10(Math.max(num / den, 1e-9));
}
function voiceCurve(v: VoiceSettings): (f: number) => number {
  const parts: Coefs[] = [];
  if (v.hpfHz >= 20) parts.push(bq("hp", v.hpfHz, Math.SQRT1_2), bq("hp", v.hpfHz, Math.SQRT1_2));
  const qs = [0.9, 1.2, 0.8];
  const m = (i: number) => clamp(v.matchDb?.[i] ?? 0, -9, 9);
  [
    [v.bodyDb + m(0), v.bodyHz],
    [v.mudDb + m(1), v.mudHz],
    [v.presenceDb + m(2), v.presenceHz],
  ].forEach(([db, hz], i) => {
    if (Math.abs(db) >= 0.05) parts.push(bq("peak", hz, qs[i], db));
  });
  return (f) => parts.reduce((acc, c) => acc + magDb(c, f), 0);
}

type VNode = "hpf" | "body" | "mud" | "presence";
const VNODES: { id: VNode; name: string; color: string; fMin: number; fMax: number; gMin: number; gMax: number }[] = [
  { id: "hpf", name: "Filtro de graves", color: "#8a96a8", fMin: 40, fMax: 200, gMin: 0, gMax: 0 },
  { id: "body", name: "Cuerpo", color: "#f39b3a", fMin: 100, fMax: 300, gMin: -6, gMax: 6 },
  { id: "mud", name: "Barro", color: "#c86bd8", fMin: 250, fMax: 800, gMin: -10, gMax: 4 },
  { id: "presence", name: "Presencia", color: "#3ac6b0", fMin: 2000, fMax: 8000, gMin: -4, gMax: 10 },
];
const V_PRESETS: { name: string; hint: string; v: Partial<VoiceSettings> }[] = [
  { name: "Voz grave", hint: "Locutor de voz grave: menos barro, más claridad", v: { hpfHz: 80, bodyDb: 1, bodyHz: 150, mudDb: -3, mudHz: 350, presenceDb: 3, presenceHz: 3500, deess: 4 } },
  { name: "Voz aguda", hint: "Voz aguda: algo de cuerpo y presencia suave", v: { hpfHz: 100, bodyDb: 2, bodyHz: 200, mudDb: -1, mudHz: 450, presenceDb: 2, presenceHz: 4500, deess: 5 } },
  { name: "Locutor FM", hint: "Voz de radio, cercana y por delante", v: { hpfHz: 90, bodyDb: 2, bodyHz: 170, mudDb: -3, mudHz: 400, presenceDb: 4, presenceHz: 4000, deess: 5 } },
  { name: "Entrevista", hint: "Invitados y micros de mesa: más limpio y entendible", v: { hpfHz: 120, bodyDb: 0, bodyHz: 180, mudDb: -2, mudHz: 500, presenceDb: 3, presenceHz: 3000, deess: 3 } },
];

/**
 * Procesador de voz del locutor: la curva de ecualización con sus puntos
 * arrastrables (filtro de graves, cuerpo, barro y presencia) y el de-esser.
 */
export function VoicePanel({
  owner,
  label,
  store,
  meterKey,
  onChange,
}: {
  owner: { voice?: VoiceSettings };
  label: string;
  store: Store;
  meterKey: string;
  onChange: (v: VoiceSettings) => void;
}) {
  const saved: VoiceSettings = { ...VOICE_DEFAULT, ...(owner.voice ?? {}) };
  const { v, preview, commit } = useDraft(saved, onChange);
  const set = (p: Partial<VoiceSettings>) => commit({ ...v, ...p });

  const W = 360;
  const H = 170;
  const F0 = 20;
  const F1 = 20000;
  const G = 15;
  const X = (f: number) => (Math.log10(f / F0) / Math.log10(F1 / F0)) * W;
  const Fx = (x: number) => F0 * 10 ** ((x / W) * Math.log10(F1 / F0));
  const Y = (db: number) => H / 2 - (clamp(db, -G, G) / G) * (H / 2 - 6);
  const Gy = (y: number) => ((H / 2 - y) / (H / 2 - 6)) * G;
  const curve = voiceCurve(v);
  let path = "";
  for (let x = 0; x <= W; x += 3) path += `${x === 0 ? "M" : "L"}${x} ${Y(curve(Fx(x))).toFixed(1)}`;
  const nodePos = (id: VNode): [number, number] => {
    if (id === "hpf") return [X(Math.max(v.hpfHz, 40)), Y(curve(Math.max(v.hpfHz, 40)))];
    if (id === "body") return [X(v.bodyHz), Y(v.bodyDb)];
    if (id === "mud") return [X(v.mudHz), Y(v.mudDb)];
    return [X(v.presenceHz), Y(v.presenceDb)];
  };
  const svg = useRef<SVGSVGElement | null>(null);
  const drag = useRef<VNode | null>(null);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H] as const;
  };
  const moveTo = (id: VNode, x: number, y: number): VoiceSettings => {
    const n = VNODES.find((k) => k.id === id)!;
    const f = Math.round(clamp(Fx(x), id === "hpf" ? 30 : n.fMin, n.fMax));
    const g = Math.round(clamp(Gy(y), n.gMin, n.gMax) * 2) / 2;
    if (id === "hpf") return { ...v, hpfHz: f < 38 ? 0 : f };
    if (id === "body") return { ...v, bodyHz: f, bodyDb: g };
    if (id === "mud") return { ...v, mudHz: f, mudDb: g };
    return { ...v, presenceHz: f, presenceDb: g };
  };

  const dsBar = useRef<HTMLDivElement | null>(null);
  const dsTxt = useRef<HTMLSpanElement | null>(null);
  const ds = useRef(0);
  useMeterLoop(store, meterKey, (m) => {
    const g = m?.vd ?? 0;
    ds.current = g < ds.current ? g : ds.current + (g - ds.current) * 0.15;
    if (dsBar.current) dsBar.current.style.width = `${clamp((-ds.current / 12) * 100, 0, 100)}%`;
    if (dsTxt.current) dsTxt.current.textContent = m?.vd !== undefined ? `${ds.current.toFixed(1)} dB` : "—";
  });

  const fmtHz = (f: number) => (f >= 1000 ? `${(f / 1000).toFixed(1).replace(".", ",")} kHz` : `${Math.round(f)} Hz`);
  return (
    <div className="gp dp">
      <div className="gp-head">
        <label className="check-row">
          <input type="checkbox" checked={v.enabled} aria-label={`Procesador de voz de ${label}`} onChange={(e) => set({ enabled: e.target.checked })} />
          <span>Procesador de voz</span>
        </label>
        <Help>
          Da presencia a la voz del locutor. Arrastra los puntos de la curva: el gris es el filtro de
          graves (quita golpes y retumbe; a la izquierda del todo se apaga); naranja, el cuerpo de la voz;
          morado, el «barro» (bajarlo quita el sonido de caja); verde, la presencia (subirla pone la voz por
          delante). El de-esser suaviza las «s» que la presencia afila. Va después de la puerta y antes
          del nivelador y el compresor. En canales mono se procesa una sola vez.
        </Help>
        <span className="gp-grow" />
        <span className="gp-gr">De-esser <span ref={dsTxt}>—</span></span>
      </div>

      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        className="dp-eq"
        onPointerDown={(e) => {
          const [x, y] = local(e);
          let best: VNode | null = null;
          let bd = 22;
          for (const n of VNODES) {
            const [nx, ny] = nodePos(n.id);
            const d = Math.hypot(nx - x, ny - y);
            if (d < bd) {
              bd = d;
              best = n.id;
            }
          }
          drag.current = best;
          if (best) e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!drag.current || !(e.buttons & 1)) return;
          const [x, y] = local(e);
          preview(moveTo(drag.current, x, y));
        }}
        onPointerUp={(e) => {
          if (!drag.current) return;
          const [x, y] = local(e);
          commit(moveTo(drag.current, x, y));
          drag.current = null;
        }}
      >
        {[50, 100, 200, 500, 1000, 2000, 5000, 10000].map((f) => (
          <g key={f} className="dp-grid">
            <line x1={X(f)} y1={0} x2={X(f)} y2={H} />
            <text x={X(f) + 2} y={H - 3}>{f >= 1000 ? `${f / 1000}k` : f}</text>
          </g>
        ))}
        {[-12, -6, 6, 12].map((d) => (
          <g key={d} className="dp-grid">
            <line x1={0} y1={Y(d)} x2={W} y2={Y(d)} />
            <text x={2} y={Y(d) - 2}>{d > 0 ? `+${d}` : d}</text>
          </g>
        ))}
        <line x1={0} y1={Y(0)} x2={W} y2={Y(0)} className="dp-unity" />
        <path d={`${path}L${W} ${H}L0 ${H}Z`} className="dp-eq-fill" />
        <path d={path} className="dp-curve-path" />
        {VNODES.map((n) => {
          const [x, y] = nodePos(n.id);
          const off = n.id === "hpf" && v.hpfHz < 20;
          return <circle key={n.id} cx={x} cy={y} r={7} fill={off ? "#3a4250" : n.color} className="dp-eq-node" />;
        })}
      </svg>
      <div className="dp-eq-legend">
        {VNODES.map((n) => {
          const val =
            n.id === "hpf"
              ? v.hpfHz >= 20
                ? fmtHz(v.hpfHz)
                : "apagado"
              : n.id === "body"
                ? `${fmtDb(v.bodyDb)} dB · ${fmtHz(v.bodyHz)}`
                : n.id === "mud"
                  ? `${fmtDb(v.mudDb)} dB · ${fmtHz(v.mudHz)}`
                  : `${fmtDb(v.presenceDb)} dB · ${fmtHz(v.presenceHz)}`;
          return (
            <span key={n.id}>
              <i style={{ background: n.color }} /> {n.name}: <b>{val}</b>
            </span>
          );
        })}
      </div>

      <div className="gp-presets">
        {V_PRESETS.map((p) => (
          <button key={p.name} type="button" className="btn btn-sm" title={p.hint} onClick={() => set({ ...p.v, enabled: true })}>
            {p.name}
          </button>
        ))}
      </div>

      <Slider text="De-esser" min={0} max={10} step={1} value={v.deess} show={(x) => (x === 0 ? "Apagado" : String(x))}
        help="Cuánto suaviza las «s» y «z» (banda de 6 kHz hacia arriba). 3–5 es lo normal; súbelo si las eses pitan, sobre todo con mucha presencia o con el maximizador."
        onPreview={(x) => preview({ ...v, deess: x })} onCommit={(x) => commit({ ...v, deess: x })} />
      <div className="dp-ds-track" title="Reducción del de-esser (0 a −12 dB)">
        <div className="dp-ds-fill" ref={dsBar} />
      </div>
      {v.matchDb?.some((x) => Math.abs(x) >= 0.1) && (
        <div className="hint" style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
          <span style={{ flex: 1 }}>
            Igualado con los demás micros: cuerpo {fmtDb(v.matchDb[0] ?? 0)} dB, barro {fmtDb(v.matchDb[1] ?? 0)} dB, presencia {fmtDb(v.matchDb[2] ?? 0)} dB
            {Math.abs(v.matchDb[3] ?? 0) >= 0.5 ? `, de-esser ${fmtDb(v.matchDb[3] ?? 0)}` : ""}{" "}
            <Help>La curva ya incluye esta corrección, medida con «Igualar micros» (barra de la consola). Los mandos son el estilo común; la corrección compensa lo que tiene de distinto este micro.</Help>
          </span>
          <button type="button" className="btn btn-sm" onClick={() => commit({ ...v, matchDb: undefined })}>
            Quitar
          </button>
        </div>
      )}
    </div>
  );
}
