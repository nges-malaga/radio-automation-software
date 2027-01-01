import { createContext, useContext, useState } from "react";
import type { ConsoleScene, FxKind, FxPreset, TalkScene, TalkSettings } from "../types";
import { FX_NAME_MAX, FX_OFF, presetsOf, sameFx, savePreset } from "../fxPresets";
import { Help } from "./Help";

export interface FxPresetCtx {
  presets: FxPreset[];
  onPresets: (next: FxPreset[]) => void;
  /** Vacío si HABLAR (y con él las escenas) no está configurado */
  scenes: ConsoleScene[];
  scene: TalkScene;
  sceneFx?: TalkSettings["sceneFx"];
  onSceneFx: (scene: TalkScene, strip: string, kind: FxKind, preset: string) => void;
}
export const FxPresetContext = createContext<FxPresetCtx | null>(null);

const HELP = [
  "Un preset guarda todos los ajustes de este efecto, también si está encendido o apagado. Sirve para cualquier canal o bus.",
  "En «Escenas» eliges qué preset pone cada escena en este canal al llamarla. Con «No cambia», el efecto se queda como esté.",
  "Si una escena pone un preset, elige también cuál ponen las demás: si no, al salir de ella el efecto se queda igual.",
];

/** Presets propios de un efecto y cuál pone cada escena en esta tira. */
export function FxPresets({ kind, strip, value, factory = [], onApply }: { kind: FxKind; strip: string; value: object; factory?: { name: string; value: object }[]; onApply: (v: never) => void }) {
  const ctx = useContext(FxPresetContext);
  const [picked, setPicked] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  if (!ctx) return null;
  const v = value as FxPreset["value"];
  const list = presetsOf(ctx.presets, kind);
  const active = list.find((p) => p.id === picked && sameFx(p.value, v)) ?? list.find((p) => sameFx(p.value, v));
  const last = active ?? list.find((p) => p.id === picked);
  // Con los mismos ajustes, el propio manda sobre el de fábrica
  const fab = last ? undefined : factory.find((p) => sameFx(p.value as FxPreset["value"], v));
  const clash = name !== null && list.some((p) => p.name.toLowerCase() === name.trim().toLowerCase());
  const save = () => {
    if (!name?.trim()) return;
    const next = savePreset(ctx.presets, kind, name, v);
    ctx.onPresets(next);
    setPicked(next.find((p) => p.kind === kind && p.name.toLowerCase() === name.trim().toLowerCase())?.id ?? "");
    setName(null);
  };
  const uses = ctx.scenes.filter((x) => ctx.sceneFx?.[x.id]?.[strip]?.[kind]).length;
  const own = list.map((p) => (
    <option key={p.id} value={p.id}>
      {p.name}
      {p.id === last?.id && !active ? " (modificado)" : ""}
    </option>
  ));
  return (
    <div className="fxp">
      <div className="fxp-row">
        <span className="fxp-label">
          Preset <Help>{HELP}</Help>
        </span>
        {name !== null ? (
          <>
            <input
              autoFocus
              value={name}
              maxLength={FX_NAME_MAX}
              placeholder="Nombre del preset"
              aria-label="Nombre del preset"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") save();
                if (e.key === "Escape") setName(null);
              }}
            />
            <button type="button" className="btn btn-sm btn-accent" disabled={!name.trim()} onClick={save}>
              {clash ? "Reemplazar" : "Guardar"}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setName(null)}>
              Cancelar
            </button>
          </>
        ) : sure && last ? (
          <>
            <span className="fxp-ask">¿Borrar «{last.name}»?</span>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => {
                ctx.onPresets(ctx.presets.filter((p) => p.id !== last.id));
                setSure(false);
              }}
            >
              Borrar
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setSure(false)}>
              Cancelar
            </button>
          </>
        ) : (
          <>
            <select
              aria-label="Preset"
              value={last?.id ?? (fab ? `f:${fab.name}` : "")}
              onChange={(e) => {
                const f = factory.find((x) => `f:${x.name}` === e.target.value);
                if (f) {
                  setPicked("");
                  onApply(structuredClone(f.value) as never);
                  return;
                }
                const p = list.find((x) => x.id === e.target.value);
                if (!p) return;
                setPicked(p.id);
                onApply(structuredClone(p.value) as never);
              }}
            >
              <option value="" disabled>
                {factory.length ? "A medida" : list.length ? "Elegir…" : "Sin presets guardados"}
              </option>
              {factory.length > 0 && (
                <optgroup label="De fábrica">
                  {factory.map((p) => (
                    <option key={p.name} value={`f:${p.name}`}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {factory.length > 0 && list.length > 0 ? <optgroup label="Tuyos">{own}</optgroup> : own}
            </select>
            {last && !active && (
              <button type="button" className="btn btn-sm" title={`Volver a los ajustes de «${last.name}»`} onClick={() => onApply(structuredClone(last.value) as never)}>
                Volver
              </button>
            )}
            <button type="button" className="btn btn-sm" title="Guardar los ajustes de ahora como preset" onClick={() => setName(last && !active ? last.name : "")}>
              Guardar…
            </button>
            {last && (
              <button type="button" className="btn btn-sm" aria-label={`Borrar el preset ${last.name}`} title="Borrar este preset" onClick={() => setSure(true)}>
                ✕
              </button>
            )}
          </>
        )}
      </div>
      {ctx.scenes.length > 0 && (
        <details className="fxp-scenes">
          <summary>Escenas{uses > 0 ? ` (${uses})` : ""}</summary>
          {ctx.scenes.map((x) => {
            const id = ctx.sceneFx?.[x.id]?.[strip]?.[kind] ?? "";
            return (
              <label key={x.id} className="fxp-row">
                <span className={`fxp-label ${x.id === ctx.scene ? "on" : ""}`}>{x.name}</span>
                <select value={id === FX_OFF || list.some((p) => p.id === id) ? id : ""} onChange={(e) => ctx.onSceneFx(x.id, strip, kind, e.target.value)}>
                  <option value="">No cambia</option>
                  <option value={FX_OFF}>Apagado</option>
                  {list.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
        </details>
      )}
    </div>
  );
}
