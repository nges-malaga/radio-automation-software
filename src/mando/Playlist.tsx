import { useCallback, useEffect, useRef, useState } from "react";
import { callMain } from "../bridge";
import { trackUrl } from "../api";
import { IconBolt, IconX } from "../icons";
import type { PlaylistRow } from "../types";

/** La lista que suena (sea cual sea la que se ve en Studio). */
export type AirList = { name: string; rows: PlaylistRow[]; playingRow: number; nextRow: number; leavingRow: number; estStart: string[] };
type Hit = { id: string; title: string; artist: string; cover: string; durationSecs: number; queued: boolean };
type Found = { name: string; all: number; total: number; hits: Hit[] };

const PAGE = 60;
const mmss = (s: number) => (s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "");
const hm = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Cover({ file }: { file: string }) {
  return <span className="mpl-cover">{file && <img src={trackUrl({ file })} alt="" loading="lazy" onError={(e) => (e.currentTarget.style.display = "none")} />}</span>;
}

/**
 * Playlist en el mando: lo que queda por sonar (con quitar y deshacer), añadir
 * una al azar con las reglas del AutoDJ y buscar en la lista que usa el AutoDJ.
 */
export function MandoPlaylist({ air, source, phone }: { air: AirList; source: string; phone: boolean }) {
  const [tab, setTab] = useState<"queue" | "search">("queue");
  const [where, setWhere] = useState<"next" | "end">(() => (localStorage.getItem("omnicaster.mando.plwhere") === "next" ? "next" : "end"));
  useEffect(() => localStorage.setItem("omnicaster.mando.plwhere", where), [where]);
  const [past, setPast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; undo?: () => void; bad?: boolean } | null>(null);
  const noteTimer = useRef(0);
  const say = useCallback((text: string, undo?: () => void, bad = false) => {
    setNote({ text, undo, bad });
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), undo ? 7000 : 3500);
  }, []);
  useEffect(() => () => window.clearTimeout(noteTimer.current), []);

  const act = async <T,>(what: string, ...args: unknown[]): Promise<T | undefined> => {
    try {
      return await callMain<T>("mandoDo", what, args);
    } catch (e) {
      say(why(e), undefined, true);
      return undefined;
    }
  };
  const remove = async (row: PlaylistRow, i: number) => {
    const r = await act<{ row: number }>("pl-remove", i, row.id);
    if (r) say(`Quitada: ${row.title}`, () => (setNote(null), void act("pl-restore", row.id, r.row)));
  };
  const random = async () => {
    if (busy) return;
    setBusy(true);
    const r = await act<{ title: string; artist: string }>("pl-random", where);
    setBusy(false);
    if (r) say(`${where === "next" ? "Suena la siguiente" : "Al final"}: ${r.title}${r.artist ? ` — ${r.artist}` : ""}`);
  };
  const add = async (h: Hit) => {
    if (await act("pl-add", h.id, where)) say(`${where === "next" ? "Suena la siguiente" : "Al final"}: ${h.title}`);
  };

  const first = Math.max(0, air.playingRow);
  const left = air.rows.slice(air.playingRow + 1);
  const queue = (
    <section className="mpl-col" aria-label="Playlist">
      <div className="mpl-head">
        <h2>{air.name || "Playlist"}</h2>
        <span>
          {left.length} por sonar{left.length ? ` · ${hm(left.reduce((a, r) => a + r.durationSecs, 0))}` : ""}
        </span>
      </div>
      <div className="mpl-list">
        {first > 0 && (
          <button type="button" className="mpl-past" onClick={() => setPast((v) => !v)} aria-expanded={past}>
            {past ? "Ocultar las emitidas" : `Ver las emitidas (${first})`}
          </button>
        )}
        {air.rows.length === 0 && <p className="mpl-empty">La lista está vacía. Añade canciones al azar o búscalas.</p>}
        {air.rows.map((r, i) => {
          if (i < first && !past) return null;
          const on = i === air.playingRow;
          return (
            <div key={`${r.id}:${r.pos ?? i}`} className={`mpl-row ${on ? "on" : ""} ${i < air.playingRow ? "past" : ""}`}>
              <Cover file={r.cover} />
              <span className="mpl-info">
                <span className="mpl-title">{r.title}</span>
                <span className="mpl-sub">
                  {on ? <b className="mpl-air">AL AIRE</b> : i === air.nextRow ? <b className="mpl-next">SIGUIENTE</b> : null}
                  {r.artist}
                </span>
              </span>
              <span className="mpl-time">
                {air.estStart[i] && i > air.playingRow && <b>{air.estStart[i]}</b>}
                {mmss(r.durationSecs)}
              </span>
              {on && air.leavingRow === i ? (
                <span className="mpl-queued">se quita al acabar</span>
              ) : (
                <button
                  type="button"
                  className="mpl-x"
                  aria-label={`Quitar ${r.title}`}
                  title={on ? "Quitarla de la lista cuando termine de sonar" : "Quitarla de la lista"}
                  onClick={() => (on ? void act("pl-remove", i, r.id) : void remove(r, i))}
                >
                  <IconX size={18} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
  const search = <SourceSearch source={source} rowsKey={air.rows.map((r) => r.id).join()} where={where} onAdd={add} />;

  return (
    <div className="mpl">
      {phone ? (
        <>
          <div className="mpl-seg" role="tablist" aria-label="Playlist o búsqueda">
            <button type="button" role="tab" aria-selected={tab === "queue"} className={tab === "queue" ? "on" : ""} onClick={() => setTab("queue")}>
              En la lista
            </button>
            <button type="button" role="tab" aria-selected={tab === "search"} className={tab === "search" ? "on" : ""} onClick={() => setTab("search")}>
              Buscar canción
            </button>
          </div>
          {tab === "queue" ? queue : search}
        </>
      ) : (
        <div className="mpl-two">
          {queue}
          {search}
        </div>
      )}
      {note && (
        <div className={`mpl-note ${note.bad ? "bad" : ""}`} role="status">
          <span>{note.text}</span>
          {note.undo && (
            <button type="button" onClick={note.undo}>
              Deshacer
            </button>
          )}
        </div>
      )}
      <div className="mpl-bar">
        <div className="mpl-seg" role="group" aria-label="Dónde se añade">
          <button type="button" aria-pressed={where === "next"} className={where === "next" ? "on" : ""} onClick={() => setWhere("next")}>
            Siguiente
          </button>
          <button type="button" aria-pressed={where === "end"} className={where === "end" ? "on" : ""} onClick={() => setWhere("end")}>
            Al final
          </button>
        </div>
        <button type="button" className="mpl-random" disabled={busy} onClick={() => void random()} title="La elige el AutoDJ con sus reglas">
          <IconBolt size={16} /> {busy ? "Eligiendo…" : "Añadir al azar"}
        </button>
      </div>
    </div>
  );
}

/** Buscador en la lista que tiene puesta el AutoDJ (sin texto, la enseña entera). */
function SourceSearch({ source, rowsKey, where, onAdd }: { source: string; rowsKey: string; where: "next" | "end"; onAdd: (h: Hit) => void }) {
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [found, setFound] = useState<Found | null>(null);
  const [err, setErr] = useState("");
  const seq = useRef(0);
  const list = useRef<HTMLDivElement | null>(null);
  // Otra búsqueda u otra lista del AutoDJ: desde el principio.
  useEffect(() => {
    setLimit(PAGE);
    list.current?.scrollTo(0, 0);
  }, [q, source]);
  useEffect(() => {
    const n = ++seq.current;
    const t = window.setTimeout(() => {
      void callMain<Found>("mandoSource", q, limit)
        .then((f) => n === seq.current && (setFound(f), setErr("")))
        .catch((e) => n === seq.current && setErr(why(e)));
    }, 200);
    return () => window.clearTimeout(t);
  }, [q, limit, source, rowsKey]);
  const more = !!found && found.total > found.hits.length;
  return (
    <section className="mpl-col" aria-label="Lista del AutoDJ">
      <div className="mpl-head">
        <h2>
          <IconBolt size={14} /> {found?.name ?? "AutoDJ"}
        </h2>
        <span>{found ? (q.trim() ? `${found.total} de ${found.all}` : `${found.all} canciones`) : ""}</span>
      </div>
      <input
        className="mpl-q"
        type="search"
        aria-label="Buscar en la lista del AutoDJ"
        placeholder="Buscar título, artista, álbum…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
      />
      <div
        className="mpl-list"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (more && found.hits.length >= limit && el.scrollHeight - el.scrollTop - el.clientHeight < 400) setLimit(limit + PAGE);
        }}
      >
        {err && <p className="mpl-empty">{err}</p>}
        {found && found.total === 0 && <p className="mpl-empty">{q.trim() ? `No hay nada con «${q.trim()}» en esta lista.` : "Esta lista no tiene canciones que se puedan emitir."}</p>}
        {found?.hits.map((h) => (
          <div key={h.id} className="mpl-row">
            <Cover file={h.cover} />
            <span className="mpl-info">
              <span className="mpl-title">{h.title}</span>
              <span className="mpl-sub">{h.artist}</span>
            </span>
            <span className="mpl-time">{mmss(h.durationSecs)}</span>
            {h.queued ? (
              <span className="mpl-queued">En la lista</span>
            ) : (
              <button type="button" className="mpl-add" aria-label={`Añadir ${h.title}, ${where === "next" ? "la siguiente" : "al final"}`} onClick={() => onAdd(h)}>
                +
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
