import { IconBolt, IconBulb, IconClock, IconDown, IconMic, IconUp, IconWave, IconX } from "../icons";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { trackUrl } from "../api";
import { ACTION_COLORS, buttonImage, copyAction, newAction, newStep, stepKinds, STEP_NAMES, stepText, type PadAction } from "../actions";
import { callMain } from "../bridge";
import { beginDrag } from "../dnd";
import { scenesOf } from "../talkScenes";
import type { ActionRun, ActionStep, ScenePart, Settings, StudioAction } from "../types";
import { Help } from "./Help";

/** Botonera de acciones del control remoto. */
export function ActionPad({
  actions,
  run,
  onRun,
  onStop,
  drag = false,
}: {
  actions: PadAction[];
  run: ActionRun | null;
  onRun: (id: string) => void;
  onStop: () => void;
  /** Se pueden arrastrar a la lista de emisión */
  drag?: boolean;
}) {
  const busy = !!run?.running;
  return (
    <div className="acx-pad">
      {actions.length === 0 && <div className="acx-empty">Aún no hay acciones. Pulsa «Editar» para crear la primera.</div>}
      {actions.map((a) => {
        const on = busy && run?.id === a.id;
        const failed = !busy && run?.id === a.id && !!run.error;
        return (
          <button
            key={a.id}
            type="button"
            className={`acx-btn ${on ? "on" : ""} ${failed ? "fail" : ""} ${a.image ? "img" : ""}`}
            style={{ "--act": a.color } as React.CSSProperties}
            disabled={busy && !on}
            aria-label={on ? `Detener ${a.name}` : a.name}
            title={drag ? "Arrástrala a la lista para que se lance sola entre dos canciones" : undefined}
            onPointerDown={drag ? (e) => beginDrag(e, { kind: "action", actionId: a.id, label: a.name }) : undefined}
            onClick={() => (on ? onStop() : onRun(a.id))}
          >
            {a.image && <img className="acx-img" src={trackUrl({ file: a.image })} alt="" draggable={false} onError={(e) => (e.currentTarget.style.display = "none")} />}
            <span className="acx-name">{a.name}</span>
            {on && run && (
              <>
                <span className="acx-step">
                  {run.step + 1}/{run.total} · {run.text}
                </span>
                <span className="acx-stop">■ DETENER</span>
                <span className="acx-prog" style={{ width: `${((run.step + 1) / run.total) * 100}%` }} />
              </>
            )}
            {failed && <span className="acx-step">{run?.error}</span>}
          </button>
        );
      })}
    </div>
  );
}

type Hit = { id: string; title: string; artist: string; durationSecs: number };
const hitText = (h: Hit) => `${h.title}${h.artist ? ` — ${h.artist}` : ""}`;

/** Elegir una pista de la biblioteca (primero cuñas, jingles y programas). */
function CartPick({ label, onPick }: { label: string; onPick: (h: Hit) => void }) {
  const [open, setOpen] = useState(!label);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = window.setTimeout(() => {
      void callMain<Hit[]>("mandoSearch", q, 40, true)
        .then((h) => live && setHits(Array.isArray(h) ? h : []))
        .catch(() => live && setHits([]));
    }, 220);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [q, open]);
  if (!open)
    return (
      <button type="button" className="acx-cart" title="Cambiar la cuña" onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  return (
    <span className="acx-pick">
      <input type="search" value={q} placeholder="Buscar cuña o canción…" aria-label="Buscar cuña o canción" onChange={(e) => setQ(e.target.value)} />
      <span className="acx-hits">
        {hits?.length === 0 && <span className="hint">Sin resultados</span>}
        {hits?.map((h) => (
          <button
            key={h.id}
            type="button"
            onClick={() => {
              onPick(h);
              setOpen(false);
            }}
          >
            {hitText(h)}
            <small>{h.durationSecs > 0 ? `${Math.floor(h.durationSecs / 60)}:${String(Math.floor(h.durationSecs % 60)).padStart(2, "0")}` : ""}</small>
          </button>
        ))}
      </span>
    </span>
  );
}

function Secs({ value, max, onChange, label }: { value: number; max: number; onChange: (v: number) => void; label: string }) {
  const shown = String(value).replace(".", ",");
  const [txt, setTxt] = useState(shown);
  useEffect(() => setTxt(shown), [shown]);
  const save = () => {
    const v = Number(txt.replace(",", "."));
    if (Number.isFinite(v)) onChange(Math.min(max, Math.max(0, Math.round(v * 10) / 10)));
    else setTxt(shown);
  };
  return (
    <label className="acx-secs">
      <input inputMode="decimal" aria-label={label} value={txt} onChange={(e) => setTxt(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} /> s
    </label>
  );
}

function OnOff({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <select aria-label="Estado" value={on ? "1" : "0"} onChange={(e) => onChange(e.target.value === "1")}>
      <option value="1">ON</option>
      <option value="0">OFF</option>
    </select>
  );
}

function StepFields({ st, settings, set, talk = false }: { st: ActionStep; settings: Settings; set: (s: ActionStep) => void; talk?: boolean }) {
  switch (st.kind) {
    case "scene": {
      if (talk)
        return (
          <select aria-label="Qué parte de la consola" value={st.part ?? "all"} onChange={(e) => set({ ...st, part: e.target.value as ScenePart })}>
            <option value="mics">{st.sceneId === "on" ? "Abrir los micros" : "Cerrar los micros"}</option>
            <option value="music">{st.sceneId === "on" ? "Bajar la música y poner sus efectos" : "Subir la música y quitar sus efectos"}</option>
            <option value="all">Todo a la vez</option>
          </select>
        );
      const list = scenesOf(settings.talk);
      return (
        <select aria-label="Escena" value={st.sceneId} onChange={(e) => set({ ...st, sceneId: e.target.value })}>
          {!list.some((x) => x.id === st.sceneId) && <option value={st.sceneId}>Escena borrada</option>}
          {list.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      );
    }
    case "stop":
      return (
        <>
          <span className="acx-lbl">Fundido</span>
          <Secs label="Fundido, en segundos" value={st.fadeSecs} max={15} onChange={(fadeSecs) => set({ ...st, fadeSecs })} />
        </>
      );
    case "cart":
      return (
        <>
          <CartPick label={st.label} onPick={(h) => set({ ...st, trackId: h.id, label: hitText(h) })} />
          <label className="acx-wait">
            <input type="checkbox" checked={st.wait} onChange={(e) => set({ ...st, wait: e.target.checked })} /> Esperar al Segue o final
          </label>
        </>
      );
    case "play":
      return (
        <select aria-label="Qué canción" value={st.mode} onChange={(e) => set({ ...st, mode: e.target.value === "next" ? "next" : "resume" })}>
          <option value="resume">Seguir donde se paró</option>
          <option value="next">Siguiente canción</option>
        </select>
      );
    case "wait":
      return <Secs label="Espera, en segundos" value={st.secs} max={3600} onChange={(secs) => set({ ...st, secs })} />;
    case "program": {
      const list = settings.programs ?? [];
      return (
        <select aria-label="Programa" value={st.programId} onChange={(e) => set({ ...st, programId: e.target.value })}>
          {!list.some((x) => x.id === st.programId) && <option value={st.programId}>{st.programId ? "Programa borrado" : "Elige un programa…"}</option>}
          {list.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name || "Sin nombre"}
            </option>
          ))}
        </select>
      );
    }
    case "light":
      if (talk)
        return (
          <select aria-label="Luz ON AIR" value={st.on ? "1" : "0"} onChange={(e) => set({ ...st, on: e.target.value === "1" })}>
            <option value="1">Encender la luz ON AIR</option>
            <option value="0">Apagar la luz ON AIR</option>
          </select>
        );
      return <OnOff on={st.on} onChange={(on) => set({ ...st, on })} />;
    case "live":
    case "autodj":
      return <OnOff on={st.on} onChange={(on) => set({ ...st, on })} />;
    case "video": {
      const inputs = (settings.video?.inputs ?? []).filter((i) => i.enabled && (i.kind === "capture" || i.kind === "ndi"));
      return (
        <select aria-label="Fuente de vídeo" value={st.source} onChange={(e) => set({ ...st, source: e.target.value })}>
          <option value="program">Playout</option>
          {st.source !== "program" && !inputs.some((i) => `capture:${i.id}` === st.source) && <option value={st.source}>Fuente no disponible</option>}
          {inputs.map((i) => (
            <option key={i.id} value={`capture:${i.id}`}>
              {i.name.trim() || i.source}
            </option>
          ))}
        </select>
      );
    }
  }
}

const swap = <T,>(xs: T[], i: number, j: number): T[] => {
  if (j < 0 || j >= xs.length) return xs;
  const out = [...xs];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
};

/** Las órdenes de una secuencia, con sus campos. `talk`: la de HABLAR, en filas finas (la escena ya se sabe cuál es). */
export function StepList({ steps, settings, onChange, talk = false }: { steps: ActionStep[]; settings: Settings; onChange: (s: ActionStep[]) => void; talk?: boolean }) {
  const look = (st: ActionStep): [string, ReactNode] =>
    st.kind === "scene" ? (st.part === "mics" ? ["mics", <IconMic />] : ["music", <IconWave />])
    : st.kind === "light" ? ["light", <IconBulb />]
    : st.kind === "wait" ? ["wait", <IconClock />]
    : ["other", <IconBolt size={16} />];
  return (
    <ol className={talk ? "seq-steps" : "acx-steps"}>
      {steps.map((st, i) => (
        <li key={i}>
          {talk ? (
            <span className={`seq-ico ${look(st)[0]}`}>{look(st)[1]}</span>
          ) : (
            <span className="acx-num">{i + 1}</span>
          )}
          {!talk ? <span className="acx-kind">{STEP_NAMES[st.kind]}</span> : st.kind === "wait" ? <span>Esperar</span> : st.kind !== "scene" && st.kind !== "light" && <span>{STEP_NAMES[st.kind]}</span>}
          <span className="acx-fields">
            <StepFields key={st.kind === "cart" ? st.trackId : st.kind} st={st} settings={settings} talk={talk} set={(x) => onChange(steps.map((y, k) => (k === i ? x : y)))} />
          </span>
          <span className="acx-minis">
            <button type="button" className="acx-mini" aria-label={`Subir la orden ${i + 1}`} title="Antes" disabled={i === 0} onClick={() => onChange(swap(steps, i, i - 1))}>
              {talk ? <IconUp size={14} /> : "↑"}
            </button>
            <button type="button" className="acx-mini" aria-label={`Bajar la orden ${i + 1}`} title="Después" disabled={i === steps.length - 1} onClick={() => onChange(swap(steps, i, i + 1))}>
              {talk ? <IconDown size={14} /> : "↓"}
            </button>
            <button type="button" className="acx-mini" aria-label={`Quitar la orden ${i + 1}`} title="Quitar" onClick={() => onChange(steps.filter((_, k) => k !== i))}>
              {talk ? <IconX size={14} /> : "✕"}
            </button>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function StepAdd({ kinds, onAdd, talk = false }: { kinds: ActionStep["kind"][]; onAdd: (k: ActionStep["kind"]) => void; talk?: boolean }) {
  return (
    <select className="acx-add" aria-label="Añadir orden" value="" onChange={(e) => e.target.value && onAdd(e.target.value as ActionStep["kind"])}>
      <option value="">+ Añadir orden…</option>
      {kinds.map((k) => (
        <option key={k} value={k}>
          {talk && k === "scene" ? "Micros o música" : STEP_NAMES[k]}
        </option>
      ))}
    </select>
  );
}

/** Imagen del botón: elegir, cambiar o quitar. */
function ImagePick({ image, onChange }: { image?: string; onChange: (path: string | undefined) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <div className="acx-line">
      {image && <img className="acx-thumb" src={trackUrl({ file: image })} alt="Imagen del botón" />}
      <label className={`btn btn-sm acx-file ${busy ? "busy" : ""}`}>
        {busy ? "Guardando…" : image ? "Cambiar imagen" : "Poner imagen"}
        <input
          type="file"
          accept="image/*"
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            setBusy(true);
            setErr("");
            void buttonImage(f)
              .then((data) => callMain<string>("actionImage", data))
              .then((path) => {
                if (!path) throw new Error("No se pudo guardar la imagen");
                onChange(path);
              })
              .catch((x) => setErr(x instanceof Error ? x.message : String(x)))
              .finally(() => setBusy(false));
          }}
        />
      </label>
      {image && (
        <button type="button" className="btn btn-sm" onClick={() => onChange(undefined)}>
          Quitar
        </button>
      )}
      {err && <span className="acx-err">{err}</span>}
    </div>
  );
}

/** Crear y editar acciones: en Ajustes › Control remoto y en el propio control remoto. */
export function ActionsEditor({ settings, onSave }: { settings: Settings; onSave: (list: StudioAction[]) => void }) {
  const list = settings.actions ?? [];
  const [openId, setOpenId] = useState("");
  const [del, setDel] = useState("");
  // Guardar una imagen tarda un poco: se aplica sobre la lista de ese momento.
  const listRef = useRef(list);
  listRef.current = list;
  const patch = (id: string, p: Partial<StudioAction>) => onSave(listRef.current.map((a) => (a.id === id ? { ...a, ...p } : a)));
  return (
    <div className="acx-edit">
      {list.map((a, n) => {
        const open = a.id === openId;
        const steps = (s: ActionStep[]) => patch(a.id, { steps: s });
        return (
          <section key={a.id} className={`acx-card ${open ? "open" : ""}`} style={{ "--act": a.color } as React.CSSProperties}>
            <div className="acx-head">
              <button type="button" className="acx-toggle" aria-expanded={open} onClick={() => setOpenId(open ? "" : a.id)}>
                {a.image ? <img className="acx-mini-img" src={trackUrl({ file: a.image })} alt="" /> : <span className="acx-dot" />}
                <b>{a.name}</b>
                <small>{a.steps.length === 1 ? "1 orden" : `${a.steps.length} órdenes`}</small>
                <span aria-hidden="true">{open ? "▴" : "▾"}</span>
              </button>
              <button type="button" className="acx-mini" aria-label={`Subir ${a.name}`} disabled={n === 0} onClick={() => onSave(swap(list, n, n - 1))}>
                ↑
              </button>
              <button type="button" className="acx-mini" aria-label={`Bajar ${a.name}`} disabled={n === list.length - 1} onClick={() => onSave(swap(list, n, n + 1))}>
                ↓
              </button>
            </div>
            {!open && a.steps.length > 0 && <p className="acx-sum">{a.steps.map((s) => stepText(s, settings)).join(" → ")}</p>}
            {open && (
              <div className="acx-body">
                <div className="acx-line">
                  <input
                    key={a.name}
                    className="acx-title"
                    aria-label="Nombre de la acción"
                    maxLength={40}
                    defaultValue={a.name}
                    onBlur={(e) => {
                      const name = e.target.value.trim();
                      if (name && name !== a.name) patch(a.id, { name });
                      else e.target.value = a.name;
                    }}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  />
                  <span className="acx-colors" role="radiogroup" aria-label="Color del botón">
                    {ACTION_COLORS.map((c) => (
                      <button key={c} type="button" role="radio" aria-checked={a.color === c} aria-label={`Color ${c}`} className={a.color === c ? "on" : ""} style={{ background: c }} onClick={() => patch(a.id, { color: c })} />
                    ))}
                  </span>
                </div>
                <ImagePick image={a.image} onChange={(image) => patch(a.id, { image })} />
                <StepList steps={a.steps} settings={settings} onChange={steps} />
                <div className="acx-line">
                  <StepAdd kinds={stepKinds(false)} onAdd={(k) => steps([...a.steps, newStep(k)])} />
                  <Help>
                    {[
                      "Las órdenes se hacen de arriba abajo, cada una cuando termina la anterior.",
                      "Recall de escena: pone la consola en esa escena. Stop música: para la canción con fundido. Play música: la sigue donde se paró o pasa a la siguiente.",
                      "Reproducir cuña: suena por el canal de Música, aunque la lista esté parada. Con «Esperar al Segue o final», la orden siguiente entra en el Segue de la cuña o, si no tiene, en su final.",
                      "Programa a CUE: deja preparado ese programa. Si LIVE ya está encendido, pasa a ser el programa en antena.",
                      "Espera: segundos antes de la orden siguiente. LIVE, AutoDJ y Conmutar vídeo: lo mismo que sus botones.",
                      "Si una orden falla, Studio avisa y sigue con la siguiente.",
                    ]}
                  </Help>
                  <span className="acx-fill" />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const c = copyAction(a);
                      onSave([...list, c]);
                      setOpenId(c.id);
                    }}
                  >
                    Duplicar
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${del === a.id ? "acx-sure" : ""}`}
                    onBlur={() => setDel("")}
                    onClick={() => (del === a.id ? onSave(list.filter((x) => x.id !== a.id)) : setDel(a.id))}
                  >
                    {del === a.id ? "¿Seguro? Borrar" : "Borrar"}
                  </button>
                </div>
              </div>
            )}
          </section>
        );
      })}
      <button
        type="button"
        className="btn btn-accent"
        onClick={() => {
          const a = newAction(list.length + 1);
          onSave([...list, a]);
          setOpenId(a.id);
        }}
      >
        + Nueva acción
      </button>
    </div>
  );
}

/** Ajustes › Acciones. */
export function ActionsTab({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  return (
    <fieldset className="fieldset">
      <legend>Acciones</legend>
      <Help>
        Una acción es una secuencia de órdenes con un solo botón: por ejemplo, llamar a una escena, parar la música, lanzar una
        cuña, seguir con la música y abrir HABLAR. Cada botón puede llevar su imagen.
      </Help>
      <p className="hint">Se lanzan desde el panel lateral de Studio y desde el control remoto (móvil y iPad), donde también se pueden editar.</p>
      <ActionsEditor settings={settings} onSave={(actions) => onChange({ ...settings, actions })} />
    </fieldset>
  );
}
