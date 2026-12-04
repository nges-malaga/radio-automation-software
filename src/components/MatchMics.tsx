import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { VOICE_DEFAULT, type MixerChannel, type Settings, type VoiceSettings } from "../types";
import { Help } from "./Help";

type Probe = { lufs: number; speechSecs: number; bands: [number, number, number, number] };
type Row = { key: string; result: Probe | null };

const NEED_SECS = 10;
const LEVELS = [-24, -22, -20, -18, -16];

const probeStart = (keys: string[]) => invoke("engine_probe", { start: keys });
const probeRead = () => invoke<Row[]>("engine_probe", { start: null });

const isMicLike = (c: MixerChannel) =>
  c.input.kind === "device" &&
  !!c.input.deviceId &&
  c.input.deviceId !== "none" &&
  ((c.monoMode && c.monoMode !== "off") || !!c.voice?.enabled || /mic|micro|locut|voz/i.test(c.name));

const r1 = (x: number) => Math.round(x * 10) / 10;
const r05 = (x: number) => Math.round(x * 2) / 2;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const sgn = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(1)}`;

/** Igualar micros: mide la voz de cada locutor por su micro y deja todos al
 * mismo nivel y con el mismo color (ganancia de entrada + corrección de voz). */
export function MatchMics({ s, commit, onClose }: { s: Settings; commit: (next: Settings) => void; onClose: () => void }) {
  const devices = (s.mixerChannels ?? []).filter((c) => c.input.kind === "device" && c.input.deviceId && c.input.deviceId !== "none");
  const [picked, setPicked] = useState<string[]>(() => devices.filter(isMicLike).map((c) => c.id));
  const [target, setTarget] = useState(-20);
  const [refId, setRefId] = useState<string>("avg");
  const [sameStyle, setSameStyle] = useState(true);
  const [step, setStep] = useState<"pick" | "measure" | "review">("pick");
  const [idx, setIdx] = useState(0);
  const [live, setLive] = useState<Probe | null>(null);
  const [done, setDone] = useState<Record<string, Probe>>({});
  const order = devices.filter((c) => picked.includes(c.id));
  const cur = order[idx];

  // Se mide de uno en uno: los demás micros también oyen la voz.
  useEffect(() => {
    if (step !== "measure" || !cur) return;
    setLive(null);
    void probeStart([`ch:${cur.id}`]).catch(() => undefined);
    const t = window.setInterval(() => {
      void probeRead()
        .then((rows) => setLive(rows.find((r) => r.key === `ch:${cur.id}`)?.result ?? null))
        .catch(() => undefined);
    }, 300);
    return () => window.clearInterval(t);
  }, [step, cur?.id]);
  const stopRef = useRef(() => void probeStart([]).catch(() => undefined));
  useEffect(() => stopRef.current, []);

  const next = () => {
    if (cur && live) setDone((d) => ({ ...d, [cur.id]: live }));
    if (idx + 1 < order.length) setIdx(idx + 1);
    else {
      stopRef.current();
      setStep("review");
    }
  };

  const plan = useMemo(() => {
    const ids = order.map((c) => c.id).filter((id) => done[id]);
    if (!ids.length) return [];
    const refBands = [0, 1, 2, 3].map((i) =>
      refId !== "avg" && done[refId] ? done[refId].bands[i] : ids.reduce((a, id) => a + done[id].bands[i], 0) / ids.length,
    );
    const refCh = order.find((c) => c.id === (refId !== "avg" ? refId : ids[0]));
    const style: VoiceSettings = { ...VOICE_DEFAULT, ...(refCh?.voice ?? {}), enabled: true, matchDb: undefined };
    return ids.map((id) => {
      const c = order.find((x) => x.id === id)!;
      const p = done[id];
      const agc = !!c.agc && c.agc !== "off";
      const oldGain = c.inputGainDb ?? 0;
      const gain = agc ? oldGain : clamp(r1(oldGain + target - p.lufs), -60, 24);
      const match = [0, 1, 2].map((i) => clamp(r05((refBands[i] - p.bands[i]) * 0.8), -6, 6));
      match.push(clamp(Math.round((p.bands[3] - refBands[3]) * 0.5), -3, 4));
      const base = sameStyle ? style : { ...VOICE_DEFAULT, ...(c.voice ?? {}), enabled: true };
      return { c, p, agc, oldGain, gain, voice: { ...base, matchDb: match } as VoiceSettings };
    });
  }, [done, refId, sameStyle, target, order]);

  const apply = () => {
    const by = new Map(plan.map((x) => [x.c.id, x]));
    commit({
      ...s,
      mixerChannels: (s.mixerChannels ?? []).map((c) => {
        const x = by.get(c.id);
        return x ? { ...c, inputGainDb: x.gain, voice: x.voice } : c;
      }),
    });
    onClose();
  };

  const secs = live?.speechSecs ?? 0;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: "min(580px, 94vw)" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-body" style={{ gap: 10 }}>
        <h3 style={{ margin: 0 }}>
          Igualar micros{" "}
          <Help>
            Cada locutor habla unos segundos por su micro, de uno en uno. OmniCaster mide la sonoridad de la voz (LUFS, solo
            mientras habla) y su reparto de frecuencias (cuerpo, barro, presencia y sibilancia). Luego ajusta la ganancia de
            entrada para que todos lleguen al mismo nivel y añade al procesador de voz una corrección para que suenen con el
            mismo color. Habla como en antena, a la distancia de siempre. Solo con el motor nativo.
          </Help>
        </h3>

        {step === "pick" && (
          <>
            {devices.length === 0 && <p className="hint">No hay canales con entrada de tarjeta en la consola.</p>}
            <div style={{ display: "grid", gap: 4, marginBottom: 10 }}>
              {devices.map((c) => (
                <label key={c.id} className="check-row">
                  <input
                    type="checkbox"
                    checked={picked.includes(c.id)}
                    onChange={(e) => setPicked((p) => (e.target.checked ? [...p, c.id] : p.filter((x) => x !== c.id)))}
                  />
                  <span>{c.name}</span>
                </label>
              ))}
            </div>
            <div className="grid2">
              <label className="field">
                <span className="field-label">
                  Nivel de voz <Help>Sonoridad a la que se deja cada micro tras la ganancia de entrada. −20 LUFS deja margen para el procesado; el nivelador y el compresor trabajan a partir de aquí.</Help>
                </span>
                <select value={target} onChange={(e) => setTarget(Number(e.target.value))}>
                  {LEVELS.map((v) => (
                    <option key={v} value={v}>
                      {v} LUFS
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">
                  Color de referencia <Help>«Media de todos»: cada micro se acerca al promedio. O elige el micro que mejor suena y los demás se parecerán a él.</Help>
                </span>
                <select value={refId} onChange={(e) => setRefId(e.target.value)}>
                  <option value="avg">Media de todos</option>
                  {order.map((c) => (
                    <option key={c.id} value={c.id}>
                      Como «{c.name}»
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="check-row">
              <input type="checkbox" checked={sameStyle} onChange={(e) => setSameStyle(e.target.checked)} />
              <span>
                Mismo procesado de voz en todos{" "}
                <Help>Copia los mandos del procesador de voz del micro de referencia (o del primero) a los demás. Si no, cada uno conserva su estilo y solo se añade la corrección.</Help>
              </span>
            </label>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={onClose}>
                Cancelar
              </button>
              <button type="button" className="btn btn-accent" disabled={order.length < 1} onClick={() => setStep("measure")}>
                Empezar a medir
              </button>
            </div>
          </>
        )}

        {step === "measure" && cur && (
          <>
            <p>
              Micro {idx + 1} de {order.length}: <b>{cur.name}</b>. Que su locutor hable con normalidad (o lea un texto) hasta
              llenar la barra. Los demás, en silencio.
            </p>
            <div className="dp-ds-track" style={{ height: 10 }}>
              <div className="dp-ds-fill" style={{ width: `${Math.min(100, (secs / NEED_SECS) * 100)}%`, transform: "none", background: "#2ecc71" }} />
            </div>
            <p className="hint">
              {live ? `Voz medida: ${secs.toFixed(0)} s · ${live.lufs.toFixed(1)} LUFS` : "Esperando voz…"}
              {live && live.lufs < -45 ? " · Muy bajo: sube la ganancia del micro o acércate." : ""}
            </p>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => void probeStart([`ch:${cur.id}`]).then(() => setLive(null))}>
                Repetir
              </button>
              <button type="button" className="btn" onClick={() => (idx + 1 < order.length ? setIdx(idx + 1) : (stopRef.current(), setStep("review")))}>
                Saltar
              </button>
              <button type="button" className="btn btn-accent" disabled={secs < NEED_SECS * 0.6} onClick={next}>
                {idx + 1 < order.length ? "Siguiente micro" : "Ver resultado"}
              </button>
            </div>
          </>
        )}

        {step === "review" && (
          <>
            {plan.length === 0 ? (
              <p className="hint">No se midió ningún micro.</p>
            ) : (
              <table className="mx-match-table" style={{ width: "100%", fontSize: 13 }}>
                <thead>
                  <tr>
                    <th align="left">Micro</th>
                    <th>Medido</th>
                    <th>Ganancia</th>
                    <th>Cuerpo</th>
                    <th>Barro</th>
                    <th>Presencia</th>
                    <th>De-esser</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.map((x) => (
                    <tr key={x.c.id}>
                      <td>{x.c.name}</td>
                      <td align="center">{x.p.lufs.toFixed(1)}</td>
                      <td align="center" title={x.agc ? "Con AGC el nivel lo lleva el control automático" : undefined}>
                        {x.agc ? "AGC" : `${sgn(x.oldGain)} → ${sgn(x.gain)}`}
                      </td>
                      {x.voice.matchDb!.map((m, i) => (
                        <td key={i} align="center">
                          {i < 3 ? sgn(m) : m === 0 ? "=" : `${m > 0 ? "+" : "−"}${Math.abs(m)}`}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="hint">
              Las correcciones van en el procesador de voz de cada canal (se pueden quitar allí). Si un locutor cambia de
              micro o de distancia, vuelve a medir.
            </p>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={onClose}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setDone({});
                  setIdx(0);
                  setStep("measure");
                }}
              >
                Medir otra vez
              </button>
              <button type="button" className="btn btn-accent" disabled={!plan.length} onClick={apply}>
                Aplicar
              </button>
            </div>
          </>
        )}
        </div>
      </div>
    </div>
  );
}
