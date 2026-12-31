import { useEffect, useRef, useState } from "react";
import type { PrompterAction, PrompterColor, PrompterState } from "../prompter";
import { SPEED_MAX, SPEED_MIN, countLeft, fmtCount, prompterPos } from "../prompter";

/**
 * Control del apuntador (Studio y control remoto): aviso, texto o guion para el
 * monitor de los locutores. Lo que se escribe es un borrador hasta que se envía.
 */

type Tab = "aviso" | "texto" | "guion";

const COLORS: { id: PrompterColor; label: string }[] = [
  { id: "rojo", label: "Rojo" },
  { id: "ambar", label: "Ámbar" },
  { id: "verde", label: "Verde" },
  { id: "azul", label: "Azul" },
];

const QUICK = ["Estás al aire", "Micro cerrado", "Quedan 30 segundos", "Ve a pausa", "Llamada en espera", "Mira el chat", "Llama al control"];

const draftKey = (t: Tab) => `omnicaster.prompter.draft.${t}`;
const readDraft = (t: Tab, fallback: string) => {
  try {
    return localStorage.getItem(draftKey(t)) ?? fallback;
  } catch {
    return fallback;
  }
};
const saveDraft = (t: Tab, v: string) => {
  try {
    localStorage.setItem(draftKey(t), v);
  } catch {
    /* sin almacenamiento */
  }
};

export function PrompterControl({
  state,
  act,
  onClose,
  seEmite = false,
}: {
  /** Estado del apuntador; `now` = hora de Studio cuando se mandó (para el avance del guion) */
  state: PrompterState & { now?: number };
  act: (a: PrompterAction) => void;
  onClose?: () => void;
  /** El monitor de los locutores es la ventana que se emite: canción y letra no se pintan */
  seEmite?: boolean;
}) {
  const [tab, setTab] = useState<Tab>(() => (state.mode === "off" ? "aviso" : state.mode));
  const [aviso, setAviso] = useState(() => readDraft("aviso", ""));
  const [texto, setTexto] = useState(() => readDraft("texto", ""));
  const [guion, setGuion] = useState(() => readDraft("guion", ""));
  const [color, setColor] = useState<PrompterColor>(state.color ?? "rojo");
  const [avisoKind, setAvisoKind] = useState<"msg" | "count">("msg");
  const [countSecs, setCountSecs] = useState(30);
  const [countLabel, setCountLabel] = useState("Entras en");

  // Lo que hay en pantalla no se cambia: solo se quita. Mientras, se prepara el siguiente.
  const onAir = state.mode !== "off";
  const quit = () => act({ do: "off" });
  const setDraft = (t: Tab, v: string) => {
    saveDraft(t, v);
    if (t === "aviso") setAviso(v);
    else if (t === "texto") setTexto(v);
    else setGuion(v);
  };
  const send = (a: PrompterAction, t: Tab) => {
    act(a);
    setDraft(t, "");
  };

  const mainButton = (label: string, ready: boolean, onSend: () => void) =>
    onAir ? (
      <button type="button" className="pmt-send pmt-send-quit" onClick={quit}>
        Quitar {state.mode === "aviso" ? (state.countEnd ? "cuenta atrás" : "aviso") : state.mode === "texto" ? "texto" : "guion"}
      </button>
    ) : (
      <button type="button" className="pmt-send" disabled={!ready} onClick={onSend}>
        {label}
      </button>
    );

  return (
    <div className="pmt">
      <div className="pmt-head">
        <div className="pmt-title">
          <b>Prompter</b>
        </div>
        {onClose && (
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
            ×
          </button>
        )}
      </div>

      <OnScreen state={state} act={act} />

      <div className="pmt-tabs" role="tablist">
        {(["aviso", "texto", "guion"] as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={`pmt-tab ${tab === t ? "on" : ""} ${state.mode === t ? "pmt-tab-live" : ""}`}
            onClick={() => setTab(t)}
          >
            {t === "aviso" ? "Aviso" : t === "texto" ? "Texto" : "Guion"}
          </button>
        ))}
      </div>
      {onAir && <p className="pmt-next">Prepara aquí el siguiente: se envía cuando quites el que está en pantalla.</p>}

      {tab === "aviso" && (
        <div className="pmt-body">
          <div className="pmt-seg">
            <button type="button" className={avisoKind === "msg" ? "on" : ""} onClick={() => setAvisoKind("msg")}>
              Mensaje
            </button>
            <button type="button" className={avisoKind === "count" ? "on" : ""} onClick={() => setAvisoKind("count")}>
              Cuenta atrás
            </button>
          </div>
          {avisoKind === "msg" ? (
            <>
              <input
                aria-label="Texto del aviso"
                className="pmt-aviso-in"
                value={aviso}
                maxLength={300}
                placeholder="Aviso para locutorio…"
                onChange={(e) => setDraft("aviso", e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && aviso.trim() && !onAir) send({ do: "aviso", text: aviso.trim(), color }, "aviso");
                }}
              />
              <div className="pmt-quick">
                {QUICK.map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="pmt-chip"
                    onClick={() => (onAir ? setDraft("aviso", q) : send({ do: "aviso", text: q, color }, "aviso"))}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <input
                aria-label="Texto de la cuenta atrás"
                className="pmt-aviso-in"
                value={countLabel}
                maxLength={80}
                placeholder="Texto encima (opcional): Entras en…"
                onChange={(e) => setCountLabel(e.target.value)}
              />
              <div className="pmt-quick">
                {[10, 30, 60, 120, 300].map((v) => (
                  <button key={v} type="button" className={`pmt-chip ${countSecs === v ? "on" : ""}`} onClick={() => setCountSecs(v)}>
                    {v < 60 ? `${v} s` : `${v / 60} min`}
                  </button>
                ))}
              </div>
              <div className="pmt-row pmt-count-set">
                <button type="button" className="pmt-step" onClick={() => setCountSecs((v) => Math.max(5, v - 60))}>
                  −1 min
                </button>
                <button type="button" className="pmt-step" onClick={() => setCountSecs((v) => Math.max(5, v - 5))}>
                  −5 s
                </button>
                <span className="pmt-count-val">{fmtCount(countSecs)}</span>
                <button type="button" className="pmt-step" onClick={() => setCountSecs((v) => Math.min(24 * 3600, v + 5))}>
                  +5 s
                </button>
                <button type="button" className="pmt-step" onClick={() => setCountSecs((v) => Math.min(24 * 3600, v + 60))}>
                  +1 min
                </button>
              </div>
            </>
          )}
          <div className="pmt-row">
            <span className="pmt-lbl">Color</span>
            {COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`pmt-color pmt-color-${c.id} ${color === c.id ? "on" : ""}`}
                aria-pressed={color === c.id}
                onClick={() => setColor(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>
          {avisoKind === "msg"
            ? mainButton("Enviar aviso", !!aviso.trim(), () => send({ do: "aviso", text: aviso.trim(), color }, "aviso"))
            : mainButton(`Empezar cuenta atrás de ${fmtCount(countSecs)}`, countSecs > 0, () =>
                act({ do: "count", secs: countSecs, label: countLabel.trim(), color }),
              )}
        </div>
      )}

      {tab === "texto" && (
        <div className="pmt-body">
          <textarea
            aria-label="Texto fijo"
            className="pmt-area"
            value={texto}
            placeholder="Texto fijo: se ajusta al tamaño de la pantalla…"
            onChange={(e) => setDraft("texto", e.target.value)}
          />
          {mainButton("Enviar texto", !!texto.trim(), () => send({ do: "texto", text: texto }, "texto"))}
        </div>
      )}

      {tab === "guion" && (
        <div className="pmt-body">
          <textarea
            aria-label="Guion"
            className="pmt-area pmt-area-guion"
            value={guion}
            placeholder="Pega aquí el guion. Al enviarlo sale arriba del todo, en pausa."
            onChange={(e) => setDraft("guion", e.target.value)}
          />
          {mainButton("Enviar guion", !!guion.trim(), () => send({ do: "guion", text: guion }, "guion"))}
        </div>
      )}

      <div className="pmt-foot">
        <label className="pmt-check">
          <input type="checkbox" checked={state.clock} onChange={(e) => act({ do: "clock", value: e.target.checked })} />
          Reloj y fecha en el monitor
        </label>
        <label className="pmt-check">
          <input type="checkbox" checked={state.song} onChange={(e) => act({ do: "song", value: e.target.checked })} />
          Canción que suena, con su carátula
        </label>
        <label className="pmt-check">
          <input type="checkbox" checked={state.lyrics} onChange={(e) => act({ do: "lyrics", value: e.target.checked })} />
          Letra en español con los micros cerrados
        </label>
        <label className="pmt-check">
          <input type="checkbox" checked={state.notes} onChange={(e) => act({ do: "notes", value: e.target.checked })} />
          Notas para comentar la canción
        </label>
        <label className="pmt-check">
          <input type="checkbox" checked={state.full} onChange={(e) => act({ do: "full", value: e.target.checked })} />
          Texto y guion a pantalla completa
        </label>
      </div>
      {seEmite && (state.song || state.lyrics || state.notes) && (
        <p className="pmt-warn" role="note">
          Canción, letra y notas no se muestran: esa pantalla es la misma que se emite y se verían en el vídeo. Elige una cámara fija para el monitor en Ajustes › Vídeo.
        </p>
      )}
    </div>
  );
}

/** Lo que ven ahora los locutores (no se edita) y, si es el guion, sus mandos. */
function OnScreen({ state, act }: { state: PrompterState & { now?: number }; act: (a: PrompterAction) => void }) {
  const skew = useRef(0);
  useEffect(() => {
    skew.current = state.now ? state.now - Date.now() : 0;
  }, [state]);
  const [, force] = useState(0);
  useEffect(() => {
    if (!(state.mode === "aviso" && state.countEnd)) return;
    const t = window.setInterval(() => force((n) => n + 1), 250);
    return () => window.clearInterval(t);
  }, [state.mode, state.countEnd]);
  if (state.mode === "off") return <div className="pmt-onair pmt-onair-off">En pantalla: solo reloj</div>;
  const left = state.countEnd ? countLeft(state, Date.now() + skew.current) : 0;
  return (
    <div className={`pmt-onair pmt-onair-${state.mode === "aviso" ? state.color : "doc"}`}>
      <span className="pmt-onair-k">En pantalla</span>
      {state.mode === "aviso" &&
        (state.countEnd ? (
          <span className="pmt-onair-v">
            {state.countLabel ? `${state.countLabel} ` : ""}
            <b className="pmt-onair-count">{left > 0 ? fmtCount(left) : "¡Ya!"}</b>
          </span>
        ) : (
          <span className="pmt-onair-v">{state.aviso}</span>
        ))}
      {state.mode === "texto" && <span className="pmt-onair-v pmt-onair-text">{state.texto}</span>}
      {state.mode === "guion" && (
        <>
          <span className="pmt-onair-v">Guion {state.playing ? "avanzando" : "en pausa"}</span>
          <GuionPreview state={state} />
          <div className="pmt-transport">
            <button type="button" className="pmt-tbtn" title="Volver al principio" onClick={() => act({ do: "restart" })}>
              ⏮
            </button>
            <button type="button" className="pmt-tbtn" title="Atrás 3 líneas" onClick={() => act({ do: "nudge", lines: -3 })}>
              ▲
            </button>
            <button
              type="button"
              className={`pmt-tbtn pmt-play ${state.playing ? "on" : ""}`}
              title={state.playing ? "Pausa" : "Avanzar"}
              onClick={() => act({ do: "toggle" })}
            >
              {state.playing ? "❚❚ Pausa" : "▶ Avanzar"}
            </button>
            <button type="button" className="pmt-tbtn" title="Adelante 3 líneas" onClick={() => act({ do: "nudge", lines: 3 })}>
              ▼
            </button>
          </div>
          <div className="pmt-row">
            <span className="pmt-lbl">Velocidad</span>
            <button type="button" className="pmt-step" disabled={state.speed <= SPEED_MIN} onClick={() => act({ do: "speed", value: state.speed - 0.1 })}>
              −
            </button>
            <span className="pmt-val">{state.speed.toFixed(1)} líneas/s</span>
            <button type="button" className="pmt-step" disabled={state.speed >= SPEED_MAX} onClick={() => act({ do: "speed", value: state.speed + 0.1 })}>
              +
            </button>
            <span className="pmt-lbl pmt-gap">Letra</span>
            <button type="button" className="pmt-step" onClick={() => act({ do: "size", value: state.size - 0.1 })}>
              A−
            </button>
            <button type="button" className="pmt-step" onClick={() => act({ do: "size", value: state.size + 0.1 })}>
              A+
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Vista previa del guion: lo mismo que ve el locutor, en pequeño, con la línea de lectura. */
function GuionPreview({ state }: { state: PrompterState & { now?: number } }) {
  const ref = useRef<HTMLDivElement | null>(null);
  // Diferencia entre el reloj de Studio y el de este aparato.
  const skew = useRef(0);
  useEffect(() => {
    skew.current = state.now ? state.now - Date.now() : 0;
  }, [state]);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const el = ref.current;
      if (el) {
        const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
        el.style.transform = `translateY(${-prompterPos(state, Date.now() + skew.current) * lh}px)`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state]);
  return (
    <div className="pmt-preview" aria-label="Vista previa del guion">
      <div className="pmt-preview-line" aria-hidden="true" />
      <div className="pmt-preview-text" ref={ref}>
        {state.guion}
      </div>
    </div>
  );
}
