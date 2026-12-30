import { useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Pisador, PisadorSettings, Settings } from "../types";
import { VOCES_GEMINI, pisadoresDe } from "../pisadores";
import { pisadorGenerar } from "../api";
import { ScheduleEditor } from "./ScheduleEditor";
import { IconPlus, IconTrash } from "../icons";
import { Help } from "./Help";

function uid(): string {
  return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

const HUECOS = "{titulo} {artista} {anio} {siguiente_titulo} {siguiente_artista} {hora} {dia} {emisora}";

export function PisadoresSection({ settings: s, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const cfg = pisadoresDe(s.pisadores);
  const set = (patch: Partial<PisadorSettings>) => onChange({ ...s, pisadores: { ...cfg, ...patch } });
  const setItem = (id: string, patch: Partial<Pisador>) =>
    set({ items: cfg.items.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  const [prueba, setPrueba] = useState<{ busy: boolean; msg: string }>({ busy: false, msg: "" });

  const add = () =>
    set({
      items: [
        ...cfg.items,
        {
          id: uid(),
          name: `Pisador ${cfg.items.length + 1}`,
          enabled: true,
          modo: "plantilla",
          textos: "Estás escuchando {emisora}. Suena {titulo}, de {artista}.",
          instrucciones: "",
          momento: "ambos",
          schedules: [],
        },
      ],
    });

  const probar = async () => {
    setPrueba({ busy: true, msg: "Pidiendo la voz a la nube…" });
    try {
      const a = await pisadorGenerar({
        modo: "plantilla",
        texto: `Esto es una prueba de voz en ${cfg.emisora || "la emisora"}. Son las {hora}.`,
        datos: { hora: new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }), emisora: cfg.emisora },
        maxSecs: 15,
        voz: cfg.voz,
        estilo: cfg.estilo,
      });
      setPrueba({ busy: false, msg: `Listo (${a.durationSecs.toFixed(1)} s): «${a.texto}»` });
      const el = new Audio(convertFileSrc(a.file));
      el.volume = 0.9;
      void el.play().catch(() => undefined);
    } catch (e) {
      setPrueba({ busy: false, msg: String(e) });
    }
  };

  return (
    <fieldset className="fieldset">
      <legend>Pisadores</legend>
      <Help>
        Voz en off generada con Gemini que suena encima de la música, sin bajarla: en la intro de una canción (termina
        justo antes de que canten) o en el paso entre dos. La genera la nube (cloud.ngradio.es) con su clave
        GEMINI_API_KEY; este equipo tiene que estar unido a la nube. Solo se usan en canciones con la intro marcada
        (o con mix/fade para el paso), y solo si la locución cabe.
      </Help>
      <label className="check-field">
        <input type="checkbox" checked={cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        Activar pisadores <Help>Un pisador es una locución corta que suena encima de la música, sin bajarla, en la intro o al pasar de una canción a otra.</Help>
      </label>
      {cfg.enabled && (
        <>
          <label className="field">
            <span className="field-label">
              Voz <Help>La voz de Gemini que lee los textos.</Help>
            </span>
            <select value={cfg.voz} onChange={(e) => set({ voz: e.target.value })}>
              {VOCES_GEMINI.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Estilo de locución</span>
            <input type="text" value={cfg.estilo} onChange={(e) => set({ estilo: e.target.value })} />
            <Help>Tono del locutor, en palabras: «cercano y con energía», «voz grave y pausada»…</Help>
          </label>
          <label className="field">
            <span className="field-label">
              Emisora <Help>Cómo se pronuncia el nombre de la radio. Escríbelo como suena si la voz lo dice mal.</Help>
            </span>
            <input type="text" value={cfg.emisora} onChange={(e) => set({ emisora: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Separación entre pisadores (canciones)</span>
            <input
              type="number"
              min={0}
              max={50}
              value={cfg.gapSongs}
              onChange={(e) => set({ gapSongs: Math.max(0, Math.min(50, Math.round(Number(e.target.value) || 0))) })}
            />
            <Help>Tras un pisador suenan estas canciones sin él; después va en la primera que tenga sitio.</Help>
          </label>
          <label className="field">
            <span className="field-label">Máximo en el paso: {cfg.outroSecs} s</span>
            <input type="range" min={3} max={20} step={1} value={cfg.outroSecs} onChange={(e) => set({ outroSecs: Number(e.target.value) })} />
            <Help>Solo cuando la canción que entra no tiene la intro marcada; si la tiene, cabe hasta que empiezan a cantar. Con el outro marcado en la que termina, el pisador empieza cuando ya no hay voz.</Help>
          </label>
          <label className="field">
            <span className="field-label">
              Volumen: {cfg.gainDb > 0 ? "+" : ""}
              {cfg.gainDb} dB <Help>Sube o baja la voz respecto a la música.</Help>
            </span>
            <input type="range" min={-18} max={6} step={1} value={cfg.gainDb} onChange={(e) => set({ gainDb: Number(e.target.value) })} />
          </label>
          <div className="field">
            <button type="button" className="btn btn-sm" disabled={prueba.busy} onClick={() => void probar()}>
              Probar la voz
            </button>
            {prueba.msg && <span className="hint">{prueba.msg}</span>}
          </div>

          {cfg.items.map((p) => (
            <fieldset key={p.id} className="fieldset">
              <legend>
                <label className="check-field">
                  <input type="checkbox" checked={p.enabled} onChange={(e) => setItem(p.id, { enabled: e.target.checked })} />
                  <input type="text" value={p.name} onChange={(e) => setItem(p.id, { name: e.target.value })} aria-label="Nombre" />
                </label>
              </legend>
              <label className="field">
                <span className="field-label">
              Texto <Help>Copys propios: frases que escribes tú. Con Gemini: la IA redacta una distinta cada vez.</Help>
            </span>
                <select value={p.modo} onChange={(e) => setItem(p.id, { modo: e.target.value as Pisador["modo"] })}>
                  <option value="plantilla">Copys propios</option>
                  <option value="ia">Copy generado con Gemini</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">
              Posición <Help>Rampa: sobre el comienzo instrumental de la canción. Transición: en el outro (final sin voz) de la que termina y sobre el comienzo de la siguiente; sin outro marcado, desde el segue.</Help>
            </span>
                <select value={p.momento} onChange={(e) => setItem(p.id, { momento: e.target.value as Pisador["momento"] })}>
                  <option value="ambos">Rampa o transición</option>
                  <option value="intro">Solo rampa (intro)</option>
                  <option value="outro">Solo transición (outro)</option>
                </select>
              </label>
              {p.modo === "plantilla" ? (
                <label className="field">
                  <span className="field-label">Frases (una por línea; se elige una)</span>
                  <textarea rows={4} value={p.textos} onChange={(e) => setItem(p.id, { textos: e.target.value })} />
                  <Help>
                    Huecos: {HUECOS}. Entre canciones, {"{titulo}"} y {"{artista}"} son los de la que termina y{" "}
                    {"{siguiente_titulo}"} los de la que empieza. Si es para los dos sitios, usa frases que valgan en
                    ambos.
                  </Help>
                </label>
              ) : (
                <label className="field">
                  <span className="field-label">Indicaciones para Gemini</span>
                  <textarea
                    rows={3}
                    value={p.instrucciones}
                    placeholder="Ej.: menciona la hora de vez en cuando; tono alegre por la mañana"
                    onChange={(e) => setItem(p.id, { instrucciones: e.target.value })}
                  />
                  <Help>Gemini escribe una frase distinta cada vez con el título, el artista, la hora y la emisora, ajustada a lo que cabe.</Help>
                </label>
              )}
              <div className="field">
                <span className="field-label">Cuándo (sin franjas = siempre)</span>
                <ScheduleEditor blocks={p.schedules ?? []} mode="stream" onChange={(b) => setItem(p.id, { schedules: b })} />
              </div>
              <button type="button" className="btn btn-sm btn-danger" onClick={() => set({ items: cfg.items.filter((x) => x.id !== p.id) })}>
                <IconTrash size={13} /> Quitar
              </button>
            </fieldset>
          ))}
          <button type="button" className="btn btn-sm" onClick={add}>
            <IconPlus size={13} /> Nuevo pisador
          </button>
        </>
      )}
    </fieldset>
  );
}
