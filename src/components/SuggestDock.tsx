import type { SuggestView } from "../types";
import { trackUrl } from "../api";
import { IconPause, IconPlay, IconPlus, IconX } from "../icons";
import { Help } from "./Help";

export interface SuggestActions {
  ask: () => void;
  close: () => void;
  auto: (on: boolean) => void;
  cue: (id: string) => void;
  next: (id: string) => void;
  drop: (id: string) => void;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

/** Sugerencias del directo, al pie de la playlist: no son filas de la lista y no la mueven. */
export function SuggestDock({ view, on }: { view: SuggestView; on: SuggestActions }) {
  return (
    <section className="sug" aria-label="Sugerencias">
      <header>
        <b>Sugerencias</b>
        <Help>
          Canciones de tu biblioteca cuya letra trata de lo que se está hablando en el directo. Se oyen por el cue y ninguna entra en la lista si no
          la añades. Las descartadas no vuelven a salir en este directo.
        </Help>
        <span className="sug-grow" />
        <label className="sug-auto">
          <input type="checkbox" checked={view.auto} onChange={(e) => on.auto(e.target.checked)} />
          Automáticas en LIVE
        </label>
        <button type="button" className="btn btn-sm" disabled={view.busy} onClick={on.ask}>
          {view.busy ? "Buscando…" : "Buscar otra vez"}
        </button>
        <button type="button" className="act-btn" onClick={on.close} aria-label="Ocultar las sugerencias" title="Ocultar">
          <IconX size={13} />
        </button>
      </header>
      {view.cards.map((c) => (
        <div key={c.id} className="sug-row">
          {c.cover ? <img src={trackUrl({ file: c.cover })} alt="" /> : <span className="sug-nocover" />}
          <div className="sug-text">
            <span className="sug-title">
              <strong>{c.title}</strong> {c.artist}
            </span>
            {c.reason && <small title={c.reason}>{c.reason}</small>}
          </div>
          <span className="sug-dur">{mmss(c.durationSecs)}</span>
          <button type="button" className="btn btn-sm" onClick={() => on.cue(c.id)} aria-label={`${view.cueId === c.id ? "Parar" : "Escuchar"} ${c.title} en cue`} title="Preescucha (cue)">
            {view.cueId === c.id ? <IconPause size={13} /> : <IconPlay size={13} />} Cue
          </button>
          <button type="button" className="btn btn-sm btn-accent" onClick={() => on.next(c.id)} title="Suena después de la canción actual">
            <IconPlus size={13} /> Siguiente
          </button>
          <button type="button" className="act-btn" onClick={() => on.drop(c.id)} aria-label={`Descartar ${c.title}`} title="Descartar">
            <IconX size={13} />
          </button>
        </div>
      ))}
      {view.cards.length === 0 && <p className="sug-note">{view.busy ? "Escuchando lo que habéis dicho…" : view.note || "Sin sugerencias por ahora."}</p>}
    </section>
  );
}
