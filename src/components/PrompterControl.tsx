import { useEffect, useRef, useState } from "react";
import type { PrompterAction, PrompterColor, PrompterState } from "../prompter";
import { SPEED_MAX, SPEED_MIN, prompterPos } from "../prompter";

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
}: {
  /** Estado del apuntador; `now` = hora de Studio cuando se mandó (para el avance del guion) */
  state: PrompterState & { now?: number };
  act: (a: PrompterAction) => void;
  onClose?: () => void;
}) {
  const [tab, setTab] = useState<Tab>(() => (state.mode === "off" ? "aviso" : state.mode));
  const [aviso, setAviso] = useState(() => readDraft("aviso", state.aviso));
  const [texto, setTexto] = useState(() => readDraft("texto", state.texto));
  const [guion, setGuion] = useState(() => readDraft("guion", state.guion));
  const [color, setColor] = useState<PrompterColor>(state.color ?? "rojo");

  const live =
    state.mode === "aviso"
      ? `Aviso: «${state.aviso}»`
      : state.mode === "texto"
        ? "Texto fijo"
        : state.mode === "guion"
          ? state.playing
            ? "Guion avanzando"
            : "Guion en pausa"
          : "Nada (solo la hora)";

  const guionLoaded = state.mode === "guion";
  const guionChanged = guion.trim() !== state.guion.trim();

  return (
    <div className="pmt">
      <div className="pmt-head">
        <div className="pmt-title">
          <b>Apuntador</b>
          <span className={`pmt-live ${state.mode !== "off" ? "pmt-live-on" : ""}`}>En pantalla: {live}</span>
        </div>
        {state.mode !== "off" && (
          <button type="button" className="btn btn-sm btn-danger" onClick={() => act({ do: "off" })}>
            Quitar de la pantalla
          </button>
        )}
        {onClose && (
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
            ×
          </button>
        )}
      </div>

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

      {tab === "aviso" && (
        <div className="pmt-body">
          <input
            className="pmt-aviso-in"
            value={aviso}
            maxLength={300}
            placeholder="Aviso corto para los locutores…"
            onChange={(e) => {
              setAviso(e.target.value);
              saveDraft("aviso", e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && aviso.trim()) act({ do: "aviso", text: aviso.trim(), color });
            }}
          />
          <div className="pmt-quick">
            {QUICK.map((q) => (
              <button
                key={q}
                type="button"
                className="pmt-chip"
                onClick={() => {
                  setAviso(q);
                  saveDraft("aviso", q);
                  act({ do: "aviso", text: q, color });
                }}
              >
                {q}
              </button>
            ))}
          </div>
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
          <button type="button" className="pmt-send" disabled={!aviso.trim()} onClick={() => act({ do: "aviso", text: aviso.trim(), color })}>
            Enviar aviso
          </button>
        </div>
      )}

      {tab === "texto" && (
        <div className="pmt-body">
          <textarea
            className="pmt-area"
            value={texto}
            placeholder="Texto fijo: se ajusta al tamaño de la pantalla…"
            onChange={(e) => {
              setTexto(e.target.value);
              saveDraft("texto", e.target.value);
            }}
          />
          <button type="button" className="pmt-send" disabled={!texto.trim()} onClick={() => act({ do: "texto", text: texto })}>
            Enviar texto
          </button>
        </div>
      )}

      {tab === "guion" && (
        <div className="pmt-body">
          <textarea
            className="pmt-area pmt-area-guion"
            value={guion}
            placeholder="Pega aquí el guion. Al cargarlo sale arriba del todo, en pausa."
            onChange={(e) => {
              setGuion(e.target.value);
              saveDraft("guion", e.target.value);
            }}
          />
          {(!guionLoaded || guionChanged) && (
            <button type="button" className="pmt-send" disabled={!guion.trim()} onClick={() => act({ do: "guion", text: guion })}>
              {guionLoaded ? "Cargar el guion cambiado" : "Cargar guion en la pantalla"}
            </button>
          )}
          {guionLoaded && <GuionPreview state={state} />}
          <div className="pmt-transport" aria-disabled={!guionLoaded}>
            <button type="button" className="pmt-tbtn" disabled={!guionLoaded} title="Volver al principio" onClick={() => act({ do: "restart" })}>
              ⏮
            </button>
            <button type="button" className="pmt-tbtn" disabled={!guionLoaded} title="Atrás 3 líneas" onClick={() => act({ do: "nudge", lines: -3 })}>
              ▲
            </button>
            <button
              type="button"
              className={`pmt-tbtn pmt-play ${state.playing && guionLoaded ? "on" : ""}`}
              disabled={!guionLoaded}
              title={state.playing ? "Pausa" : "Avanzar"}
              onClick={() => act({ do: "toggle" })}
            >
              {state.playing && guionLoaded ? "⏸ Pausa" : "▶ Avanzar"}
            </button>
            <button type="button" className="pmt-tbtn" disabled={!guionLoaded} title="Adelante 3 líneas" onClick={() => act({ do: "nudge", lines: 3 })}>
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
        </div>
      )}

      <div className="pmt-foot">
        <label className="pmt-check">
          <input type="checkbox" checked={state.clock} onChange={(e) => act({ do: "clock", value: e.target.checked })} />
          Hora y fecha en el monitor
        </label>
        <label className="pmt-check">
          <input type="checkbox" checked={state.full} onChange={(e) => act({ do: "full", value: e.target.checked })} />
          Texto y guion a pantalla completa
        </label>
      </div>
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
