import { useState } from "react";
import type { AvSyncSettings } from "../types";
import { AVSYNC_DEFAULT, AVSYNC_MAX_MS, avSyncDelay } from "../types";
import { callMain } from "../bridge";
import { Slider } from "./DynPanels";
import { Help } from "./Help";

const hora = (t: number) => new Date(t).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
const seguridad = (c: number) => (c >= 0.7 ? "muy clara" : c >= 0.45 ? "clara" : "justa");

// Una sílaba dibujada: alturas de las barras de cada onda.
const ONDA = [3, 6, 11, 8, 14, 18, 13, 9, 15, 10, 6, 8, 4, 2];
const X0 = 58;
const ANCHO = 292;

/** Qué suena en cada sitio: el SRT al momento; en el vídeo, el sonido espera a la webcam. */
function Linea({ total, on, busy }: { total: number; on: boolean; busy: boolean }) {
  const escala = [500, 1000, 2000].find((e) => total <= e * 0.8) ?? 2500;
  const x = (ms: number) => X0 + (ms / escala) * (ANCHO - 48);
  const filas: [string, number, string][] = [
    ["SRT", 0, "srt"],
    ["WEBCAM", total, "cam"],
    ["VÍDEO", on ? total : 0, on ? "vid" : "off"],
  ];
  return (
    <svg viewBox="0 0 360 150" className={`sync-line ${busy ? "is-busy" : ""}`} role="img" aria-label={on ? `El sonido del vídeo sale ${Math.round(total)} milisegundos después que el del SRT` : "Sin retraso"}>
      {[0, 0.25, 0.5, 0.75, 1].map((k) => (
        <g key={k} className="dp-grid">
          <line x1={x(escala * k)} y1={8} x2={x(escala * k)} y2={132} />
          <text x={x(escala * k)} y={144} textAnchor="middle">
            {k === 1 ? `${escala} ms` : escala * k}
          </text>
        </g>
      ))}
      {filas.map(([name, ms, cls], i) => (
        <g key={name}>
          <text x={8} y={33 + i * 41} className="sync-row">
            {name}
          </text>
          <line x1={X0} y1={30 + i * 41} x2={352} y2={30 + i * 41} className="sync-axis" />
          <g className={`sync-wave sync-${cls}`} style={{ transform: `translateX(${x(ms) - X0}px)` }}>
            {ONDA.map((h, k) => (
              <rect key={k} x={X0 + k * 3.4} y={30 + i * 41 - h * 0.85} width={2.2} height={h * 1.7} rx={1.1} />
            ))}
          </g>
        </g>
      ))}
      {total > 0 && <line x1={x(total)} y1={52} x2={x(total)} y2={132} className="sync-guide" />}
      {busy && <rect x={X0} y={8} width={3} height={124} className="sync-scan" />}
    </svg>
  );
}

/**
 * Sincronía webcam: retrasa la mezcla final solo en las emisiones de vídeo.
 * El micro de la webcam es la referencia; mide y guarda la ventana principal.
 */
export function SyncPanel({ value, inputs, onChange }: { value?: AvSyncSettings | null; inputs: { id: string; label: string }[]; onChange: (patch: Partial<AvSyncSettings>) => void }) {
  const s = { ...AVSYNC_DEFAULT, ...(value ?? {}) };
  const [trim, setTrim] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const lost = !!s.micId && !inputs.some((d) => d.id === s.micId);
  const total = avSyncDelay({ ...s, trimMs: trim ?? s.trimMs });
  const mide = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const m = await callMain<{ ms: number; confianza: number }>("avsyncMeasure");
      setMsg({ ok: true, text: `Listo: el sonido de la webcam llega ${Math.round(m.ms)} ms después (medida ${seguridad(m.confianza)}).` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  };
  return (
    <div className="gp dp">
      <div className="gp-head">
        <label className="check-row">
          <input type="checkbox" checked={s.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} />
          <span>Sincronía webcam</span>
        </label>
        <Help>
          La imagen de una webcam USB llega más tarde que el sonido de la mesa. Esto retrasa la mezcla final solo en las
          salidas de vídeo (RTMP y WHIP). El SRT, Icecast, la FM y los auriculares no se retrasan.
        </Help>
        <span className="gp-grow" />
        <span className={`gp-led ${busy ? "sync-led-busy" : s.enabled ? "on" : ""}`}>{busy ? "MIDIENDO" : s.enabled ? "ACTIVO" : "APAGADO"}</span>
      </div>
      <Linea total={total} on={s.enabled} busy={busy} />
      <div className="sync-read">
        <span>
          <i>Medido</i>
          <b>{s.lastAt ? `${Math.round(s.measuredMs)}` : "—"}</b>
        </span>
        <em>{(trim ?? s.trimMs) < 0 ? "−" : "+"}</em>
        <span>
          <i>Ajuste</i>
          <b>{Math.abs(trim ?? s.trimMs)}</b>
        </span>
        <em>=</em>
        <span className="sync-total">
          <i>Retraso del vídeo</i>
          <b>
            {Math.round(total)}
            <small> ms</small>
          </b>
        </span>
      </div>
      <label className="gp-row sync-mic">
        <span className="gp-name">
          Micro webcam <Help>El micrófono de la propia cámara. Solo se escucha para comparar: nunca sale al aire ni aparece en la consola.</Help>
        </span>
        <select aria-label="Micrófono de la webcam" value={s.micId} onChange={(e) => onChange({ micId: e.target.value, measuredMs: 0, lastAt: 0, confidence: 0 })}>
          <option value="">Elige el micrófono…</option>
          {lost && <option value={s.micId}>No conectado</option>}
          {inputs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className={`btn sync-go ${busy ? "is-busy" : ""}`} disabled={busy || !s.micId || lost} onClick={() => void mide()}>
        {busy ? "Midiendo… sigue hablando" : "Sincronizar ahora"}
      </button>
      <p className={`sync-msg ${msg && !msg.ok ? "sync-bad" : ""}`} role="status">
        {msg
          ? msg.text
          : s.lastAt
            ? `Última medida a las ${hora(s.lastAt)}: ${Math.round(s.measuredMs)} ms (${seguridad(s.confidence)}).`
            : "Con el vídeo emitiendo, habla por tu micro cerca de la webcam y pulsa el botón. Tarda unos 10 segundos."}
      </p>
      <Slider
        text="Ajuste fino"
        help="El botón mide cuándo llega el sonido de la webcam, no su imagen, que puede tardar un poco más. Da una palmada ante la cámara, mira la emisión y mueve esto hasta que cuadre: si oyes la palmada antes de verla, súbelo. Solo hace falta una vez por cámara."
        min={-300}
        max={500}
        step={5}
        value={trim ?? s.trimMs}
        show={(v) => `${v > 0 ? "+" : ""}${v} ms`}
        onPreview={setTrim}
        onCommit={(v) => {
          setTrim(null);
          if (v !== s.trimMs) onChange({ trimMs: v });
        }}
      />
      <div className="gp-row sync-mic">
        <label className="check-row">
          <input type="checkbox" checked={s.auto} onChange={(e) => onChange({ auto: e.target.checked })} />
          <span>Automático</span>
        </label>
        <span className="sync-auto">
          <select aria-label="Cada cuánto comprueba" value={s.everyMin} disabled={!s.auto} onChange={(e) => onChange({ everyMin: Number(e.target.value) })}>
            {[5, 10, 20, 30, 60].map((n) => (
              <option key={n} value={n}>
                cada {n} min
              </option>
            ))}
          </select>
          <Help>Mientras emites vídeo, repite la medida y corrige poco a poco, sin saltos. Si nadie habla o no está claro, no toca nada.</Help>
        </span>
      </div>
      {total >= AVSYNC_MAX_MS && <p className="sync-msg sync-bad">Es el máximo: {AVSYNC_MAX_MS / 1000} segundos.</p>}
    </div>
  );
}
