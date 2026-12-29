import { useEffect, useRef, useState } from "react";
import { callMain } from "../bridge";
import { beginDrag } from "../dnd";
import { trackUrl } from "../api";
import { IconCue, IconGrip } from "../icons";

type Hit = { id: string; title: string; artist: string; album: string; cover: string; durationSecs: number };

const fmt = (s: number) => (s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "");

/** Biblioteca de Studio en el iPad: buscar, escuchar en cue y meter en la lista. */
export function MandoLibrary({ onClose, run, floating = false }: { onClose: () => void; run: (what: string, ...args: unknown[]) => void; /** Buscador flotante: abre ya con el teclado */ floating?: boolean }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<Record<string, string>>({});
  const seq = useRef(0);
  const box = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!floating) return;
    // En la ventana táctil no hay foco: el teclado en pantalla sale con un «toque».
    const t = window.setTimeout(() => (box.current?.focus(), box.current?.click()), 60);
    return () => window.clearTimeout(t);
  }, [floating]);
  useEffect(() => {
    const n = ++seq.current;
    setBusy(true);
    const t = window.setTimeout(() => {
      void callMain<Hit[]>("mandoSearch", q, 120)
        .then((h) => n === seq.current && setHits(Array.isArray(h) ? h : []))
        .catch(() => undefined)
        .finally(() => n === seq.current && setBusy(false));
    }, 220);
    return () => window.clearTimeout(t);
  }, [q]);
  const mark = (id: string, txt: string) => {
    setAdded((m) => ({ ...m, [id]: txt }));
    window.setTimeout(() => setAdded((m) => ({ ...m, [id]: "" })), 1500);
  };
  return (
    <aside className={`mlib ${floating ? "mlib-float" : ""}`} aria-label={floating ? "Buscar canción" : "Biblioteca"}>
      <div className="mlib-head">
        <input
          ref={box}
          aria-label="Buscar título, artista, álbum"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Buscar título, artista, álbum…"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
        />
        <button type="button" className="btn btn-sm" onClick={onClose} aria-label={floating ? "Cerrar el buscador" : "Cerrar biblioteca"}>
          ✕
        </button>
      </div>
      {!floating && <div className="mlib-hint">
        Toca <b>Cue</b> para escucharla en el canal del cue · <b>Siguiente</b> la pone detrás de la que suena · <b>+</b> al final ·
        o arrástrala desde los puntos a la lista.
      </div>}
      <div className="mlib-list">
        {!busy && hits.length === 0 && <div className="mlib-empty">Sin resultados</div>}
        {hits.map((h) => (
          <div key={h.id} className="mlib-row">
            <span
              className="mlib-drag"
              aria-label={`Arrastrar ${h.title}`}
              onPointerDown={(e) => beginDrag(e, { kind: "track", trackId: h.id, label: `${h.title}${h.artist ? ` — ${h.artist}` : ""}` })}
            >
              <IconGrip size={18} />
            </span>
            <span className="mlib-cover">{h.cover && <img src={trackUrl({ file: h.cover })} alt="" loading="lazy" />}</span>
            <span className="mlib-info">
              <span className="mlib-title">{h.title}</span>
              <span className="mlib-artist">
                {h.artist}
                {h.durationSecs > 0 ? ` · ${fmt(h.durationSecs)}` : ""}
              </span>
            </span>
            {added[h.id] ? (
              <span className="mlib-ok">{added[h.id]}</span>
            ) : (
              <span className="mlib-acts">
                <button type="button" className="btn btn-sm mlib-cue" onClick={() => run("cue-track", h.id)} title="Escuchar en el cue">
                  <IconCue size={15} /> Cue
                </button>
                <button type="button" className="btn btn-sm" onClick={() => (run("add", h.id, -1), mark(h.id, "✓ Siguiente"))}>
                  Siguiente
                </button>
                <button type="button" className="btn btn-sm" aria-label="Añadir al final" onClick={() => (run("add", h.id, 1e9), mark(h.id, "✓ Al final"))}>
                  +
                </button>
              </span>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}
