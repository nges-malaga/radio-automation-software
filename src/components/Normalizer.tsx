import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fold } from "../fold";
import type { DragEvent } from "react";
import { analyzeTrack, confirmAsk, deleteTrack, moveTracksBlock, setTrackBlocks, trackLinksLookup, updateTrack } from "../api";
import { PLATFORMS, linksCount } from "../platformLinks";
import type { AnalysisResult, Block, Track } from "../types";
import { effectiveDuration } from "../types";
import { IconWave, IconX } from "../icons";
import type { SoundMixer } from "../mixer";
import { WindowControls } from "./WindowControls";
import { TrackEditor } from "./TrackEditor";
import { mediaRule, mediaTypeLabel, useMediaTypes } from "../mediaTypes";
import { qualityBadge, qualityScore } from "./MusicBrowser";
import { coverSrc } from "./MusicGallery";
import { callMain } from "../bridge";
import { IconNote } from "../icons";
import { FilterBar } from "./FilterBar";
import { EMPTY_FILTER, filterCount, matchFilter } from "../trackFilters";
import type { TrackFilter } from "../trackFilters";
import { languageFlag, languageName } from "../languages";
import { MergeDialog } from "./MergeDialog";
import { ContextMenu } from "./ContextMenu";
import { TrackMetaEditor } from "./TrackMetaEditor";
import { TrackDetailsModal } from "./TrackDetailsModal";

/** Fecha de alta en la biblioteca, dd/mm/aa. */
const fmtAlta = (secs?: number) =>
  secs && secs > 86_400 ? new Date(secs * 1000).toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "";

type Mode = "folders" | "artists" | "blocks" | "genres" | "tags" | "types";
type Side = "a" | "b";

const MODES: { id: Mode; label: string }[] = [
  { id: "folders", label: "Carpetas" },
  { id: "artists", label: "Artistas" },
  { id: "blocks", label: "Listas" },
  { id: "genres", label: "Estilos" },
  { id: "tags", label: "Etiquetas" },
  { id: "types", label: "Tipos" },
];

const NO_FOLDER = "";

function fileDir(p: string): string {
  const s = p.replace(/\\/g, "/");
  const i = s.lastIndexOf("/");
  return i > 0 ? s.slice(0, i) : "";
}

function parentDir(p: string): string {
  const i = p.lastIndexOf("/");
  return i > 0 ? p.slice(0, i) : "";
}

function normDir(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function matchesSearch(t: Track, q: string): boolean {
  if (!q) return true;
  const hay = [t.title, t.artist, t.album, t.genre, t.year, ...t.tags, t.file]
    .join(" ");
  return fold(hay).includes(q);
}

function fmtTrim(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = (secs % 60).toFixed(1).replace(".", ",");
  return `${m}:${s.padStart(4, "0")}`;
}

function fmtMin(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return "—";
  const m = Math.floor(secs / 60);
  return `${m}:${Math.floor(secs % 60).toString().padStart(2, "0")}`;
}

function fmtGain(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const s = Math.abs(v).toFixed(1);
  return `${v >= 0 ? "+" : "-"}${s}`;
}

/** Lo que muestra una columna: si es una lista, se le pueden pasar canciones. */
export interface PaneView {
  blockId: string | null;
  label: string;
}

interface PaneProps {
  side: Side;
  tracks: Track[];
  blocks: Block[];
  /** Bloque que se abre al empezar (vacio = toda la musica) */
  initialBlock: string;
  onView: (side: Side, view: PaneView) => void;
  /** Lo que muestra la otra columna */
  other: PaneView;
  selected: Set<string>;
  onSelected: (next: Set<string>) => void;
  /** Pasar canciones a la columna `to` (a su bloque) */
  onMove: (ids: string[], to: Side) => void;
  onAnalyze: (ids: string[]) => void;
  onTrim: (id: string) => void;
  onPick: () => void;
  busy: boolean;
  errors: Map<string, string>;
  skipAnalyzed: boolean;
  onSkipAnalyzed: (skip: boolean) => void;
  /** Buscar los enlaces a plataformas de estas canciones */
  onFindLinks: (ids: string[]) => void;
  /** Quitar estas canciones de una lista (no se borran de la biblioteca) */
  onRemoveFromList: (ids: string[], blockId: string) => void;
  onToast: (msg: string) => void;
  languages: string[];
  /** Tras guardar metadatos: volver a leer la biblioteca */
  onSavedMeta: () => Promise<void> | void;
}

function Pane({
  side,
  tracks,
  blocks,
  initialBlock,
  onView,
  other,
  selected,
  onSelected,
  onMove,
  onAnalyze,
  onTrim,
  onPick,
  busy,
  errors,
  skipAnalyzed,
  onSkipAnalyzed,
  onFindLinks,
  onRemoveFromList,
  onToast,
  languages,
  onSavedMeta,
}: PaneProps) {
  const [mode, setMode] = useState<Mode>("blocks");
  const [search, setSearch] = useState("");
  // Ordenar por… (se recuerda por columna).
  const [sort, setSort] = useState<{ key: LibSort; dir: 1 | -1 }>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(`omnicaster.lib.sort.${side}`) ?? "null");
      if (v && LIB_SORTS.some((x) => x.id === v.key)) return v;
    } catch {
      /* nada guardado */
    }
    return { key: "title", dir: 1 };
  });
  useEffect(() => {
    try {
      localStorage.setItem(`omnicaster.lib.sort.${side}`, JSON.stringify(sort));
    } catch {
      /* sin almacenamiento */
    }
  }, [side, sort]);
  const [ctx, setCtx] = useState<{ t: Track; x: number; y: number } | null>(null);
  // Duplicados: los de una canción, o todos los de la biblioteca.
  const [dups, setDups] = useState<{ key: string; label: string } | "all" | null>(null);
  // Fusionar: las fichas que se van a juntar en una.
  const [merging, setMerging] = useState<{ list: Track[]; initial?: string[] } | null>(null);
  /** Fusionar un grupo: si hay dos o más seleccionadas en él, entran solo esas. */
  const mergeGroup = (list: Track[]) => {
    const sel = list.filter((x) => selected.has(x.id)).map((x) => x.id);
    setMerging({ list, initial: sel.length >= 2 ? sel : undefined });
  };
  // Grupos descartados («no son la misma canción»): no vuelven a salir
  // mientras sean las mismas copias (si aparece otra, el grupo vuelve).
  const [ignored, setIgnored] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem("omnicaster.dups.ignored") ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const saveIgnored = (next: Set<string>) => {
    setIgnored(next);
    try {
      localStorage.setItem("omnicaster.dups.ignored", JSON.stringify([...next]));
    } catch {
      /* sin almacenamiento */
    }
  };
  const groupSig = (list: Track[]) => list.map((t) => t.id).sort().join("|");
  const dupOf = useMemo(() => {
    const g = dupGroups(tracks);
    if (!ignored.size) return g;
    const members = new Map<string, string[]>();
    for (const [id, k] of g) members.set(k, [...(members.get(k) ?? []), id]);
    for (const ids of members.values()) if (ignored.has([...ids].sort().join("|"))) for (const id of ids) g.delete(id);
    return g;
  }, [tracks, ignored]);
  const ignoredCount = useMemo(() => {
    const all = new Map<string, string[]>();
    for (const [id, k] of dupGroups(tracks)) all.set(k, [...(all.get(k) ?? []), id]);
    let n = 0;
    for (const ids of all.values()) if (ignored.has([...ids].sort().join("|"))) n++;
    return n;
  }, [tracks, ignored]);
  const removeFromLibrary = async (list: Track[]) => {
    const what = list.length === 1 ? `«${list[0].title || list[0].originalName}»` : `${list.length} canciones`;
    if (!(await confirmAsk(`¿Quitar ${what} de la biblioteca? El archivo no se borra del disco; sale de todas las listas.`, "Quitar")))
      return;
    try {
      for (const t of list) await deleteTrack(t.id);
      const next = new Set(selected);
      for (const t of list) next.delete(t.id);
      onSelected(next);
      await onSavedMeta();
      onToast(`${list.length === 1 ? "Quitada" : `${list.length} quitadas`} de la biblioteca`);
    } catch (e) {
      onToast(`No se pudo quitar: ${String(e)}`);
    }
  };
  const dupKey = (t: Track) => dupOf.get(t.id) ?? "";
  const dupsOf = (t: Track) => {
    const k = dupKey(t);
    return k ? tracks.filter((x) => dupKey(x) === k) : [t];
  };
  const doMerge = async (keep: string, drop: string[], picks: Record<string, string>) => {
    const r = await callMain<{ removed: number; playlists: number; plays: number }>("mergeTracks", keep, drop, picks);
    setMerging(null);
    const next = new Set(selected);
    for (const id of drop) next.delete(id);
    onSelected(next);
    onToast(
      `Fusionadas en una (${r.removed + 1} → 1)${r.playlists ? ` · ${r.playlists} lista(s) de reproducción actualizadas` : ""}`,
    );
  };
  const dupCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tracks) {
      const k = dupKey(t);
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  }, [tracks, dupOf]);
  const [propsId, setPropsId] = useState("");
  const [editMeta, setEditMeta] = useState<{ id: string; n: number } | null>(null);
  // ‹ › en propiedades y en el editor: por lo que se ve en esta columna.
  const navIds = (id: string) => {
    const ids = visibleRef.current.map((t) => t.id);
    return ids.includes(id) ? ids : [id];
  };
  const visibleRef = useRef<Track[]>([]);
  const [filter, setFilter] = useState<TrackFilter>(EMPTY_FILTER);
  const [pick, setPick] = useState(initialBlock);
  const firstMode = useRef(true);
  const touched = useRef(false);
  const choose = (v: string) => {
    touched.current = true;
    setPick(v);
  };
  // Los bloques llegan despues del primer render: abrir el inicial al llegar.
  useEffect(() => {
    if (!touched.current && !pick && initialBlock) setPick(initialBlock);
  }, [initialBlock, pick]);

  useEffect(() => {
    if (firstMode.current) {
      firstMode.current = false;
      return;
    }
    setPick("");
  }, [mode]);

  // Que ve esta columna (para el titulo y para poder pasarle canciones).
  const view: PaneView = useMemo(() => {
    if (mode === "blocks" && pick && pick !== "__none__") {
      const b = blocks.find((x) => x.id === pick);
      if (b) return { blockId: b.id, label: b.name };
    }
    if (!pick) return { blockId: null, label: "Toda la música" };
    if (mode === "blocks") return { blockId: null, label: "Sin lista" };
    if (mode === "folders") return { blockId: null, label: pick.split("/").pop() || pick };
    return { blockId: null, label: pick };
  }, [mode, pick, blocks]);
  useEffect(() => onView(side, view), [side, view, onView]);

  const q = fold(search.trim());

  const base = useMemo(() => {
    if (!pick) return tracks;
    if (mode === "folders") {
      const key = normDir(pick);
      return tracks.filter((t) => {
        if (!key) return true;
        const f = t.file.replace(/\\/g, "/").toLowerCase();
        return f.startsWith(`${key}/`);
      });
    }
    if (mode === "blocks") {
      if (pick === "__none__") return tracks.filter((t) => t.blocks.length === 0);
      return tracks.filter((t) => t.blocks.includes(pick));
    }
    if (mode === "artists") {
      return tracks.filter((t) => (t.artist.trim() || "Artista desconocido") === pick);
    }
    if (mode === "genres") {
      return tracks.filter((t) => (t.genre.trim() || "Sin estilo") === pick);
    }
    if (mode === "types") {
      const id = pick === "__music__" ? "" : pick;
      return tracks.filter((t) => (t.mediaType ?? "") === id);
    }
    return tracks.filter((t) => t.tags.includes(pick));
  }, [tracks, mode, pick]);

  const visible = useMemo(() => {
    const on = filterCount(filter) > 0;
    if (dups) {
      // Los duplicados se buscan en toda la biblioteca y se agrupan juntos.
      // Viendo una lista (o carpeta, estilo…): solo los grupos con alguna
      // canción de ahí, pero con todas sus copias de la biblioteca.
      const scoped = dups === "all" && !!pick ? new Set(base.map(dupKey).filter(Boolean)) : null;
      const list = tracks.filter((t) => {
        const k = dupKey(t);
        if (dups !== "all") return k === dups.key;
        if (!k || (dupCounts.get(k) ?? 0) < 2) return false;
        return !scoped || scoped.has(k);
      });
      return list.sort((a, b) => dupKey(a).localeCompare(dupKey(b)) || qualityScore(b) - qualityScore(a));
    }
    const list = base.filter((t) => matchesSearch(t, q) && (!on || matchFilter(t, filter)));
    const txt = (x: string | undefined) => x || "";
    const cmp: Record<LibSort, (a: Track, b: Track) => number> = {
      title: (a, b) => txt(a.title).localeCompare(txt(b.title), "es", { sensitivity: "base" }),
      artist: (a, b) => txt(a.artist).localeCompare(txt(b.artist), "es", { sensitivity: "base" }),
      album: (a, b) => txt(a.album).localeCompare(txt(b.album), "es", { sensitivity: "base" }),
      genre: (a, b) => txt(a.genre).localeCompare(txt(b.genre), "es", { sensitivity: "base" }),
      quality: (a, b) => qualityScore(a) - qualityScore(b),
      duration: (a, b) => effectiveDuration(a) - effectiveDuration(b),
      added: (a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0),
      lufs: (a, b) => (a.lufs ?? -99) - (b.lufs ?? -99),
      energy: (a, b) => (a.energy ?? 0) - (b.energy ?? 0),
    };
    const f = cmp[sort.key];
    const byTitle = cmp.title;
    return list.sort((a, b) => sort.dir * f(a, b) || byTitle(a, b));
  }, [base, q, filter, sort, dups, tracks, dupCounts, pick]);
  const [shown, setShown] = useState(300);
  // Grupos de repetidas precalculados (antes se filtraba la lista entera por cada grupo).
  const dupGroupOf = useMemo(() => {
    const m = new Map<string, Track[]>();
    if (!dups) return m;
    for (const t of visible) {
      const k = dupKey(t);
      const g = m.get(k);
      if (g) g.push(t);
      else m.set(k, [t]);
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, dups, dupOf]);

  const folders = useMemo(() => {
    const map = new Map<string, { path: string; count: number }>();
    for (const t of tracks) {
      let dir = fileDir(t.file);
      if (!dir) continue;
      while (dir) {
        const key = normDir(dir);
        if (!key) break;
        const cur = map.get(key);
        if (cur) cur.count += 1;
        else map.set(key, { path: dir, count: 1 });
        const up = parentDir(dir);
        if (up === dir) break;
        dir = up;
      }
    }
    return Array.from(map.entries())
      .map(([key, v]) => ({ key, path: v.path, count: v.count }))
      .sort((a, b) => a.path.localeCompare(b.path, "es", { sensitivity: "base" }));
  }, [tracks]);

  const artists = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of tracks) {
      const name = t.artist.trim() || "Artista desconocido";
      map.set(name, (map.get(name) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], "es"));
  }, [tracks]);

  const genres = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of tracks) {
      const name = t.genre.trim() || "Sin estilo";
      map.set(name, (map.get(name) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], "es"));
  }, [tracks]);

  const mtypes = useMediaTypes();
  const typeCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of tracks) map.set(t.mediaType ?? "", (map.get(t.mediaType ?? "") ?? 0) + 1);
    return map;
  }, [tracks]);

  const tags = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of tracks) for (const tag of t.tags) map.set(tag, (map.get(tag) ?? 0) + 1);
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], "es"));
  }, [tracks]);

  const blockCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of tracks) for (const id of t.blocks) map.set(id, (map.get(id) ?? 0) + 1);
    return map;
  }, [tracks]);

  visibleRef.current = visible;
  const inBase = useMemo(() => new Set(base.map((t) => t.id)), [base]);
  const allVisibleSelected = visible.length > 0 && visible.every((t) => selected.has(t.id));

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelected(next);
  };

  const toggleAll = () => {
    const next = new Set(selected);
    if (allVisibleSelected) for (const t of visible) next.delete(t.id);
    else for (const t of visible) next.add(t.id);
    onSelected(next);
  };

  const dragStart = (e: DragEvent, id: string) => {
    const ids = selected.has(id) ? Array.from(selected) : [id];
    e.dataTransfer.setData("text/miradio-ids", JSON.stringify({ from: side, ids }));
    e.dataTransfer.effectAllowed = "copyMove";
  };

  const drop = (e: DragEvent) => {
    e.preventDefault();
    try {
      const data = JSON.parse(e.dataTransfer.getData("text/miradio-ids")) as { from: Side; ids: string[] };
      if (data.from !== side && Array.isArray(data.ids) && data.ids.length > 0) onMove(data.ids, side);
    } catch {
      /* sin datos */
    }
  };

  const sidebarRows = () => {
    if (mode === "folders") {
      return (
        <>
          <button
            type="button"
            className={`nside-item ${pick === NO_FOLDER ? "nside-on" : ""}`}
            onClick={() => choose(NO_FOLDER)}
          >
            <span className="nside-name">Todas las carpetas</span>
            <span className="nside-count">{tracks.length}</span>
          </button>
          {folders.map((f) => {
            const depth = Math.max(0, f.path.split("/").length - 2);
            return (
              <button
                key={f.key}
                type="button"
                className={`nside-item ${pick === f.path ? "nside-on" : ""}`}
                style={{ paddingLeft: 8 + Math.min(5, depth) * 9 }}
                title={f.path}
                onClick={() => choose(f.path)}
              >
                <span className="nside-name">{f.path.split("/").pop() || f.path}</span>
                <span className="nside-count">{f.count}</span>
              </button>
            );
          })}
        </>
      );
    }
    if (mode === "artists") {
      return artists.map(([name, count]) => (
        <button
          key={name}
          type="button"
          className={`nside-item ${pick === name ? "nside-on" : ""}`}
          title={name}
          onClick={() => choose(name)}
        >
          <span className="nside-name">{name}</span>
          <span className="nside-count">{count}</span>
        </button>
      ));
    }
    if (mode === "genres") {
      return genres.map(([name, count]) => (
        <button
          key={name}
          type="button"
          className={`nside-item ${pick === name ? "nside-on" : ""}`}
          title={name}
          onClick={() => choose(name)}
        >
          <span className="nside-name">{name}</span>
          <span className="nside-count">{count}</span>
        </button>
      ));
    }
    if (mode === "types") {
      return mtypes.map((m) => {
        const key = m.id || "__music__";
        return (
          <button
            key={key}
            type="button"
            className={`nside-item ${pick === key ? "nside-on" : ""}`}
            onClick={() => choose(key)}
          >
            <span className="nside-name">
              <span className="ntype-dot" style={{ background: m.color }} /> {m.label}
            </span>
            <span className="nside-count">{typeCounts.get(m.id) ?? 0}</span>
          </button>
        );
      });
    }
    if (mode === "tags") {
      if (tags.length === 0) return <span className="side-hint">Sin etiquetas todavía.</span>;
      return tags.map(([name, count]) => (
        <button
          key={name}
          type="button"
          className={`nside-item ${pick === name ? "nside-on" : ""}`}
          title={name}
          onClick={() => choose(name)}
        >
          <span className="nside-name">{name}</span>
          <span className="nside-count">{count}</span>
        </button>
      ));
    }
    const none = tracks.filter((t) => t.blocks.length === 0).length;
    return (
      <>
        <button
          type="button"
          className={`nside-item ${pick === NO_FOLDER ? "nside-on" : ""}`}
          onClick={() => choose(NO_FOLDER)}
        >
          <span className="nside-name">Todas las listas</span>
          <span className="nside-count">{tracks.length}</span>
        </button>
        {blocks.map((b) => (
          <button
            key={b.id}
            type="button"
            className={`nside-item ${pick === b.id ? "nside-on" : ""}`}
            title={b.name}
            onClick={() => choose(b.id)}
          >
            <span className="nside-name">{b.name}</span>
            <span className="nside-count">{blockCounts.get(b.id) ?? 0}</span>
          </button>
        ))}
        <button
          type="button"
          className={`nside-item ${pick === "__none__" ? "nside-on" : ""}`}
          onClick={() => choose("__none__")}
        >
          <span className="nside-name">Sin lista</span>
          <span className="nside-count">{none}</span>
        </button>
      </>
    );
  };

  const title = view.blockId ? `Lista «${view.label}»` : view.label;

  return (
    <section className="npane" onDragOver={(e) => e.preventDefault()} onDrop={drop}>
      <div className="npane-head">
        <strong title={title}>{title}</strong>
        <span className="npane-count">{visible.length} canciones</span>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onPick()}>
          Importar
        </button>
      </div>

      <div className="ntabs">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`ntab ${mode === m.id ? "ntab-on" : ""}`}
            onClick={() => {
              touched.current = true;
              setMode(m.id);
            }}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="npane-tools">
        <input
          aria-label="Filtrar por título, artista, etiqueta"
          className="nsearch"
          placeholder="Filtrar por título, artista, etiqueta…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <FilterBar tracks={tracks} filter={filter} onChange={setFilter} resultCount={visible.length} />
        <label className="nsort" title="Ordenar la lista. «Calidad» de menor a mayor muestra primero los MP3 de pocos kbps.">
          <span>Ordenar</span>
          <select value={sort.key} onChange={(e) => setSort({ key: e.target.value as LibSort, dir: LIB_SORTS.find((x) => x.id === e.target.value)?.dir ?? 1 })}>
            {LIB_SORTS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-sm nsort-dir"
            onClick={() => setSort((v) => ({ ...v, dir: v.dir === 1 ? -1 : 1 }))}
            title={sortDirLabel(sort.key, sort.dir)}
            aria-label={sortDirLabel(sort.key, sort.dir)}
          >
            {sort.dir === 1 ? "↑" : "↓"}
          </button>
        </label>
        <button
          type="button"
          className={`btn btn-sm ${dups === "all" ? "btn-accent" : ""}`}
          onClick={() => setDups(dups === "all" ? null : "all")}
          title={
            pick
              ? `Repetidas de «${view.label}»: busca sus copias en toda la biblioteca`
              : "Canciones repetidas en toda la biblioteca"
          }
        >
          Repetidas
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy || visible.length === 0}
          onClick={() => onAnalyze(visible.map((t) => t.id))}
          title="Analizar todas las canciones visibles con el objetivo actual"
        >
          Analizar visibles
        </button>
      </div>

      <div className="npane-body">
        <div className="nside">{sidebarRows()}</div>

        <div className="nlist-wrap">
          {dups && (
            <div className="ndups">
              <span>
                {dups === "all"
                  ? pick
                    ? `Repetidas de «${view.label}» en toda la biblioteca (mismo título, artista y duración): ${visible.length}`
                    : `Canciones repetidas en la biblioteca (mismo título, artista y duración): ${visible.length}`
                  : `Duplicados de «${dups.label}»: ${visible.length}`}{" "}
                · la de mejor calidad, arriba en cada grupo
              </span>
              {dups === "all" && ignoredCount > 0 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  title="Volver a mostrar los grupos marcados como «no son la misma»"
                  onClick={() => saveIgnored(new Set())}
                >
                  Ver descartados ({ignoredCount})
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={() => setDups(null)}>
                Quitar
              </button>
            </div>
          )}
          <div className="ncols">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleAll}
              aria-label="Seleccionar visibles"
            />
            <span />
            <span>Canción</span>
            <span className="nright">Tiempo</span>
            <span className="nright">LUFS</span>
            <span className="nright">Ganancia</span>
            <span />
          </div>
          <div
            className="nrows"
            onScroll={(e) => {
              // Se pintan por tandas: con miles de canciones, pintarlas todas a la vez se notaba.
              const el = e.currentTarget;
              if (shown >= visible.length || el.scrollTop + el.clientHeight < el.scrollHeight - 400) return;
              setShown((n) => Math.min(visible.length, n + 300));
            }}
          >
            {visible.slice(0, shown).map((t, i) => {
              const err = errors.get(t.id);
              const groupHead =
                dups && (i === 0 || dupKey(visible[i - 1]) !== dupKey(t)) ? dupGroupOf.get(dupKey(t)) ?? [t] : null;
              const isSel = selected.has(t.id);
              const trimmed = t.trimStart > 0.05 || t.trimEnd != null;
              return (
                <Fragment key={t.id}>
                {groupHead && (
                  <div className="ndup-head">
                    <span>
                      {t.title || t.originalName} · {t.artist || "Artista desconocido"} <em>({groupHead.length} copias)</em>
                    </span>
                    <span className="ndup-acts">
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="Descartar este grupo: no son la misma canción y no vuelve a salir como repetida"
                      onClick={() => {
                        saveIgnored(new Set(ignored).add(groupSig(groupHead)));
                        onToast("Grupo descartado: ya no sale como repetido");
                      }}
                    >
                      No son la misma
                    </button>
                    {(() => {
                      const sel = groupHead.filter((x) => selected.has(x.id));
                      return sel.length > 0 && sel.length < groupHead.length ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          title="Quitar de la biblioteca las copias marcadas (el archivo no se borra del disco)"
                          onClick={() => void removeFromLibrary(sel)}
                        >
                          Quitar {sel.length === 1 ? "la marcada" : `las ${sel.length} marcadas`}
                        </button>
                      ) : null;
                    })()}
                    <button
                      type="button"
                      className="btn btn-sm btn-accent"
                      disabled={groupHead.length < 2}
                      title="Juntar las copias en una, eligiendo lo mejor de cada una"
                      onClick={() => mergeGroup(groupHead)}
                    >
                      {(() => {
                        const n = groupHead.filter((x) => selected.has(x.id)).length;
                        return n >= 2 && n < groupHead.length ? `Fusionar ${n} seleccionadas…` : "Fusionar…";
                      })()}
                    </button>
                    </span>
                  </div>
                )}
                <div
                  className={`nrow ${isSel ? "nrow-sel" : ""} ${t.missing ? "nrow-missing" : ""} ${
                    err ? "nrow-error" : ""
                  }`}
                  draggable={!t.missing}
                  onDragStart={(e) => dragStart(e, t.id)}
                  onClick={() => toggle(t.id)}
                  role="checkbox"
                  aria-checked={isSel}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === " " || e.key === "Enter") {
                      e.preventDefault();
                      toggle(t.id);
                    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      e.preventDefault();
                      const el = e.currentTarget.parentElement;
                      const rowsEls = el?.parentElement?.querySelectorAll<HTMLElement>(".nrow");
                      if (!rowsEls) return;
                      const list = Array.from(rowsEls);
                      const at = list.indexOf(e.currentTarget);
                      list[at + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
                    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      setCtx({ t, x: r.left + 40, y: r.bottom });
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCtx({ t, x: e.clientX, y: e.clientY });
                  }}
                  title={
                    err
                      ? `Error: ${err}`
                      : `${t.title}${trimmed ? ` · recorte ${fmtTrim(t.trimStart)}–${fmtTrim(t.trimEnd ?? t.durationSecs)}` : ""}${t.limited ? " · limitada por pico" : ""}`
                  }
                >
                  <input aria-hidden="true" type="checkbox" checked={isSel} readOnly tabIndex={-1} />
                  <span className="nrow-cover" aria-hidden="true">
                    {t.cover ? <img src={coverSrc(t.cover)} alt="" loading="lazy" draggable={false} /> : <IconNote size={13} />}
                  </span>
                  <div className="nrow-main">
                    <span className="nrow-title">
                      {t.title || t.originalName || "Sin título"}
                      {t.language && (
                        <span className="lang-flag" title={languageName(t.language)}>
                          {languageFlag(t.language)}
                        </span>
                      )}
                      {qualityBadge(t)}
                    </span>
                    <span className="nrow-sub">
                      {dups && pick && inBase.has(t.id) && <span className="ndup-here">en «{view.label}»</span>}
                      {t.mediaType ? (
                        <span
                          className="ntype-chip"
                          style={{ color: mediaRule(t.mediaType).color, background: `${mediaRule(t.mediaType).color}22` }}
                        >
                          {mediaTypeLabel(t.mediaType)}
                        </span>
                      ) : (t.energy ?? 0) > 0 ? (
                        <span className="energy-dots ntype-energy" title={`Energía ${t.energy} de 5`}>
                          {"●".repeat(t.energy!)}
                          <span className="off">{"●".repeat(5 - t.energy!)}</span>
                        </span>
                      ) : null}
                      {t.artist || "Artista desconocido"}
                      {t.genre && <> · {t.genre}</>}
                      {fmtAlta(t.addedAt) && <> · alta {fmtAlta(t.addedAt)}</>}
                      {t.tags.length > 0 && <span className="ntags"> · {t.tags.join(", ")}</span>}
                      {t.missing && <em> · archivo no disponible</em>}
                      {t.trimManual && <em> · recorte manual</em>}
                    </span>
                  </div>
                  <span className="ntime" title={t.trimStart > 0.05 || t.trimEnd != null ? `Archivo ${fmtTrim(t.durationSecs)} · suena ${fmtTrim(effectiveDuration(t))}` : undefined}>
                    {fmtMin(effectiveDuration(t))}
                  </span>
                  <span
                    className={`nlufs ${
                      t.limited ? "nlufs-limited" : t.lufs == null ? "nlufs-none" : ""
                    }`}
                  >
                    {t.lufs == null ? "—" : t.lufs.toFixed(1)}
                  </span>
                  <span className={`ngain ${t.gainDb == null ? "ngain-none" : ""}`}>
                    {fmtGain(t.gainDb)}
                  </span>
                  <button
                    aria-label="Marcadores (inicio, final, intro, mix y fade)"
                    type="button"
                    className="nact"
                    title="Marcadores (inicio, final, intro, mix y fade)"
                    onClick={(e) => {
                      e.stopPropagation();
                      onTrim(t.id);
                    }}
                  >
                    <IconWave size={13} />
                  </button>
                </div>
                </Fragment>
              );
            })}
            {visible.length === 0 && (
              <span className="empty-note">
                {tracks.length === 0
                  ? "La biblioteca está vacía. Importa canciones o arrástralas desde el explorador."
                  : view.blockId
                    ? "Esta lista está vacía. Pasa canciones desde la otra columna."
                    : "Ninguna canción coincide con el filtro."}
              </span>
            )}
          </div>
        </div>
      </div>

      {ctx && (
        <ContextMenu x={ctx.x} y={ctx.y} onClose={() => setCtx(null)} title={ctx.t.title || ctx.t.originalName || "Sin título"}>
            {(() => {
              const t = ctx.t;
              const go = (fn: () => void) => () => {
                setCtx(null);
                fn();
              };
              const main = (what: string, ...args: unknown[]) =>
                void callMain("mandoDo", what, args).catch((e) => window.alert(e instanceof Error ? e.message : String(e)));
              return (
                <>
                  <button type="button" className="ctx-item" disabled={t.missing} onClick={go(() => main("cue-track", t.id))}>
                    Escuchar en el cue
                  </button>
                  <button type="button" className="ctx-item" disabled={t.missing} onClick={go(() => main("add", t.id, -1))}>
                    Poner como siguiente
                  </button>
                  <button type="button" className="ctx-item" disabled={t.missing} onClick={go(() => main("add", t.id, 1e9))}>
                    Añadir al final de la playlist
                  </button>
                  <div className="ctx-sep" />
                  <button type="button" className="ctx-item" onClick={go(() => setPropsId(t.id))}>
                    Propiedades…
                  </button>
                  <button type="button" className="ctx-item" onClick={go(() => setEditMeta({ id: t.id, n: Date.now() }))}>
                    Editar metadatos…
                  </button>
                  <button type="button" className="ctx-item" onClick={go(() => onTrim(t.id))}>
                    Marcadores y recorte…
                  </button>
                  <button type="button" className="ctx-item" disabled={busy || t.missing} onClick={go(() => onAnalyze([t.id]))}>
                    Analizar volumen
                  </button>
                  <button type="button" className="ctx-item" disabled={busy} onClick={go(() => onFindLinks([t.id]))}>
                    Buscar enlaces
                  </button>
                  {other.blockId && (
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={go(() => onMove(selected.has(t.id) ? Array.from(selected) : [t.id], side === "a" ? "b" : "a"))}
                    >
                      Pasar a «{other.label}»{selected.has(t.id) && selected.size > 1 ? ` (${selected.size})` : ""}
                    </button>
                  )}
                  {view.blockId && (
                    <button
                      type="button"
                      className="ctx-item ctx-danger"
                      onClick={go(() => {
                        const ids = selected.has(t.id) ? Array.from(selected) : [t.id];
                        onRemoveFromList(ids, view.blockId!);
                      })}
                    >
                      Quitar de «{view.label}»{selected.has(t.id) && selected.size > 1 ? ` (${selected.size})` : ""}
                    </button>
                  )}
                  <div className="ctx-sep" />
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={go(() => setDups({ key: dupKey(t), label: t.title || t.originalName || "" }))}
                    disabled={!dupKey(t)}
                  >
                    Buscar duplicados de esta{(dupCounts.get(dupKey(t)) ?? 0) > 1 ? ` (${dupCounts.get(dupKey(t))})` : ""}
                  </button>
                  {(dupCounts.get(dupKey(t)) ?? 0) > 1 && (
                    <button type="button" className="ctx-item" onClick={go(() => mergeGroup(dupsOf(t)))}>
                      Fusionar con sus duplicados ({dupCounts.get(dupKey(t))})…
                    </button>
                  )}
                  {selected.size > 1 && selected.has(t.id) && (
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={go(() => setMerging({ list: tracks.filter((x) => selected.has(x.id)) }))}
                    >
                      Fusionar las seleccionadas ({selected.size})…
                    </button>
                  )}
                  <button type="button" className="ctx-item" onClick={go(() => setDups("all"))}>
                    {pick ? `Ver las repetidas de «${view.label}»` : "Ver todas las repetidas de la biblioteca"}
                  </button>
                  <div className="ctx-sep" />
                  <button
                    type="button"
                    className="ctx-item ctx-danger"
                    onClick={go(() => void removeFromLibrary(selected.has(t.id) && selected.size > 1 ? tracks.filter((x) => selected.has(x.id)) : [t]))}
                  >
                    Quitar de la biblioteca{selected.has(t.id) && selected.size > 1 ? ` (${selected.size})` : ""}…
                  </button>
                  <button type="button" className="ctx-item" onClick={go(() => toggle(t.id))}>
                    {selected.has(t.id) ? "Quitar de la selección" : "Seleccionar"}
                  </button>
                </>
              );
            })()}
        </ContextMenu>
      )}
      {propsId && (
        <TrackDetailsModal
          trackId={propsId}
          navIds={navIds(propsId)}
          onNavigate={setPropsId}
          onClose={() => setPropsId("")}
          onEdit={(id) => {
            setPropsId("");
            setEditMeta({ id, n: Date.now() });
          }}
        />
      )}
      {editMeta && (
        <TrackMetaEditor
          key={editMeta.n}
          trackId={editMeta.id}
          navIds={navIds(editMeta.id)}
          tracks={tracks}
          blocks={blocks}
          languages={languages}
          onClose={() => setEditMeta(null)}
          onSaved={onSavedMeta}
          showToast={onToast}
        />
      )}

      <div className="npane-foot">
        <span className="side-hint">
          {selected.size > 0
            ? `${selected.size} seleccionadas`
            : `${visible.length} visibles · ${effectiveDurationLabel(visible)}`}
        </span>
        <label
          className="nskip"
          title="No volver a analizar canciones que ya tengan un análisis previo"
        >
          <input
            type="checkbox"
            checked={skipAnalyzed}
            disabled={busy}
            onChange={(e) => onSkipAnalyzed(e.target.checked)}
          />
          Omitir ya analizadas
        </label>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy || selected.size === 0}
          onClick={() => onAnalyze(Array.from(selected))}
        >
          Analizar selección
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy || (selected.size === 0 && visible.length === 0)}
          title="Busca los enlaces de Spotify, Apple Music, YouTube, YouTube Music, Tidal y Amazon Music que falten (Deezer → Odesli y, si falta, Apple y las API con clave). Sin selección: todas las visibles."
          onClick={() => onFindLinks(selected.size ? Array.from(selected) : visible.map((t) => t.id))}
        >
          Buscar enlaces
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy || selected.size === 0 || !other.blockId}
          title={other.blockId ? undefined : "Elige una lista en la otra columna"}
          onClick={() => onMove(Array.from(selected), side === "a" ? "b" : "a")}
        >
          {side === "a" ? `Pasar a «${other.blockId ? other.label : "…"}» →` : `← Pasar a «${other.blockId ? other.label : "…"}»`}
        </button>
      </div>
      {merging && merging.list.length > 1 && (
        <MergeDialog tracks={merging.list} initial={merging.initial} blocks={blocks} onClose={() => setMerging(null)} onMerge={doMerge} />
      )}
    </section>
  );
}

/** Repetidas: mismo título (sin tildes, mayúsculas, signos ni lo que va entre
 *  paréntesis o corchetes o tras « - »: «(live)», «- Live», «(feat. …)»,
 *  «- Remastered 2011»…), mismo artista principal (o sin artista) y la misma
 *  duración (±3 s). Devuelve el grupo de cada ficha (vacío = sin grupo). */
const DUP_SECS = 3;
function dupTitle(t: Track): string {
  const raw = t.title || (t.originalName || "").replace(/\.[a-z0-9]{2,5}$/i, "");
  return fold(raw)
    .replace(/^\s*\d{1,3}\s*[-.)_]?\s+/, " ")
    .replace(/\([^)]*\)?/g, " ")
    .replace(/\[[^\]]*\]?/g, " ")
    .replace(/\s[-–—]\s.*$/, " ")
    .replace(/\b(feat|ft)\b\.?.*$/, " ")
    .replace(/[^a-z0-9ñ]+/g, " ")
    .trim();
}
function dupArtist(t: Track): string {
  return fold((t.artist || "").split(/,|&|;|\/|\sy\s|\sx\s|\bfeat\b|\bft\b|\bvs\b/i)[0] || "")
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9ñ]+/g, " ")
    .trim();
}
export function dupGroups(tracks: Track[]): Map<string, string> {
  const byTitle = new Map<string, Track[]>();
  for (const t of tracks) {
    const k = dupTitle(t);
    if (!k) continue;
    const l = byTitle.get(k);
    if (l) l.push(t);
    else byTitle.set(k, [t]);
  }
  const out = new Map<string, string>();
  for (const [title, list] of byTitle) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.durationSecs - b.durationSecs);
    const groups: { first: number; artist: string; ids: string[] }[] = [];
    for (const t of list) {
      const a = dupArtist(t);
      const d = t.durationSecs;
      const g =
        d > 0
          ? groups.find((x) => Math.abs(d - x.first) <= DUP_SECS && (!a || !x.artist || a === x.artist))
          : undefined;
      if (g) {
        g.ids.push(t.id);
        if (!g.artist) g.artist = a;
      } else groups.push({ first: d, artist: a, ids: [t.id] });
    }
    groups.forEach((g, n) => {
      if (g.ids.length > 1) for (const id of g.ids) out.set(id, `${title}#${n}`);
    });
  }
  return out;
}

type LibSort = "title" | "artist" | "album" | "genre" | "quality" | "duration" | "added" | "lufs" | "energy";
/** `dir` = sentido con el que se abre (calidad: peor primero; alta: más nuevas primero). */
const LIB_SORTS: { id: LibSort; label: string; dir: 1 | -1 }[] = [
  { id: "title", label: "Título", dir: 1 },
  { id: "artist", label: "Artista", dir: 1 },
  { id: "album", label: "Álbum", dir: 1 },
  { id: "genre", label: "Estilo", dir: 1 },
  { id: "quality", label: "Calidad", dir: 1 },
  { id: "duration", label: "Duración", dir: 1 },
  { id: "added", label: "Fecha de alta", dir: -1 },
  { id: "lufs", label: "Volumen (LUFS)", dir: 1 },
  { id: "energy", label: "Energía", dir: -1 },
];
function sortDirLabel(key: LibSort, dir: 1 | -1): string {
  if (key === "quality") return dir === 1 ? "Peor calidad primero" : "Mejor calidad primero";
  if (key === "added") return dir === 1 ? "Más antiguas primero" : "Más nuevas primero";
  if (key === "duration" || key === "lufs" || key === "energy") return dir === 1 ? "De menor a mayor" : "De mayor a menor";
  return dir === 1 ? "De la A a la Z" : "De la Z a la A";
}

function effectiveDurationLabel(tracks: Track[]): string {
  const total = tracks.reduce((acc, t) => acc + effectiveDuration(t), 0);
  const h = Math.floor(total / 3600);
  const m = Math.round((total % 3600) / 60);
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

interface RunningState {
  total: number;
  done: number;
  errors: number;
  label: string;
}

interface NormalizerProps {
  tracks: Track[];
  blocks: Block[];
  targetLufs: number;
  truePeakDb: number;
  hidden: boolean;
  onHide: () => void;
  onStatus: (status: NormalizerStatus | null) => void;
  apiRef: { current: NormalizerApi | null };
  onRefresh: () => Promise<void>;
  /** Idiomas de la emisora (para el editor de metadatos) */
  languages?: string[];
  onPick: () => void;
  onTarget: (lufs: number, peak: number) => void;
  showToast: (msg: string) => void;
  mixer: PreviewPlayer | null;
  /** En su propia ventana: la cabecera hace de barra de titulo */
  windowed?: boolean;
}

/** Lo que el normalizador necesita para el cue. */
export type PreviewPlayer = Pick<SoundMixer, "playPreview" | "stopPreview">;

export interface NormalizerStatus {
  total: number;
  done: number;
  errors: number;
  label: string;
  paused: boolean;
}

export interface NormalizerApi {
  pause: () => void;
  resume: () => void;
  cancel: () => void;
}

export function Normalizer({
  tracks,
  blocks,
  targetLufs,
  truePeakDb,
  hidden,
  onHide,
  onStatus,
  apiRef,
  onRefresh,
  languages = [],
  onPick,
  onTarget,
  showToast,
  mixer,
  windowed = false,
}: NormalizerProps) {
  const [all, setAll] = useState<Track[]>(tracks);
  const [selA, setSelA] = useState<Set<string>>(new Set());
  const [selB, setSelB] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  const [running, setRunning] = useState<RunningState | null>(null);
  /** Búsqueda de enlaces en lote: avance y cancelación */
  const [linksRun, setLinksRun] = useState<{ done: number; total: number; found: number } | null>(null);
  const linksStop = useRef(false);
  const findLinks = async (ids: string[]) => {
    const byId = new Map(all.map((t) => [t.id, t]));
    // Solo las que no tienen los seis y no están desactivadas ni sin archivo
    const todo = ids.filter((id) => {
      const t = byId.get(id);
      return t && !t.disabled && linksCount(t.links) < PLATFORMS.length;
    });
    if (!todo.length) {
      showToast("Esas canciones ya tienen todos los enlaces");
      return;
    }
    linksStop.current = false;
    let found = 0;
    const errs = new Set<string>();
    setLinksRun({ done: 0, total: todo.length, found: 0 });
    for (let i = 0; i < todo.length; i++) {
      if (linksStop.current) break;
      const t = byId.get(todo[i])!;
      try {
        const { links: l, notes } = await trackLinksLookup(t.id);
        // Solo los fallos de servicio (claves, cuota, conexión), no «no está».
        for (const n of notes) if (!/no está|solo llegan/.test(n)) errs.add(n);
        const before = linksCount(t.links);
        const after = linksCount(l);
        if (after > before) {
          await updateTrack(t.id, { links: l });
          found += after - before;
        }
      } catch {
        /* sigue con la siguiente */
      }
      setLinksRun({ done: i + 1, total: todo.length, found });
    }
    setLinksRun(null);
    showToast(
      `Enlaces: ${found} nuevo${found === 1 ? "" : "s"} en ${todo.length} canciones${linksStop.current ? " (detenido)" : ""}` +
        (errs.size ? ` · Avisos: ${[...errs].slice(0, 4).join(" · ")}` : ""),
    );
  };
  const [paused, setPaused] = useState(false);
  const [skipAnalyzed, setSkipAnalyzed] = useState(false);
  const [trimId, setTrimId] = useState("");
  const [target, setTarget] = useState(String(targetLufs));
  const [peak, setPeak] = useState(String(truePeakDb));
  const cancelRef = useRef(false);
  const pausedRef = useRef(false);
  const busyRef = useRef(false);

  useEffect(() => setAll(tracks), [tracks]);
  useEffect(() => setTarget(String(targetLufs)), [targetLufs]);
  useEffect(() => setPeak(String(truePeakDb)), [truePeakDb]);

  useEffect(() => {
    apiRef.current = {
      pause: () => {
        if (!busyRef.current) return;
        pausedRef.current = true;
        setPaused(true);
      },
      resume: () => {
        pausedRef.current = false;
        setPaused(false);
      },
      cancel: () => {
        cancelRef.current = true;
        pausedRef.current = false;
        setPaused(false);
      },
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef]);

  useEffect(() => {
    onStatus(running ? { ...running, paused } : null);
  }, [running, paused, onStatus]);

  useEffect(() => {
    return () => onStatus(null);
  }, [onStatus]);

  const trimTrack = useMemo(() => all.find((t) => t.id === trimId) ?? null, [all, trimId]);

  const commitTarget = () => {
    const lufs = Math.max(-40, Math.min(-5, Number(target.replace(",", ".")) || -9));
    const tp = Math.max(-6, Math.min(0, Number(peak.replace(",", ".")) || -1));
    setTarget(String(lufs));
    setPeak(String(tp));
    if (lufs !== targetLufs || tp !== truePeakDb) onTarget(lufs, tp);
  };

  // Cada columna muestra lo que elijas; pasar canciones = meterlas en el
  // bloque de la otra columna (moviendo o copiando).
  const [views, setViews] = useState<Record<Side, PaneView>>({
    a: { blockId: null, label: "Toda la música" },
    b: { blockId: null, label: "Toda la música" },
  });
  const onView = useCallback((side: Side, v: PaneView) => {
    setViews((prev) =>
      prev[side].blockId === v.blockId && prev[side].label === v.label ? prev : { ...prev, [side]: v },
    );
  }, []);
  const [transfer, setTransfer] = useState<"move" | "copy">("move");

  const move = async (ids: string[], to: Side) => {
    const target = views[to].blockId;
    if (!target) {
      showToast("Elige una lista en la columna de destino para pasarle canciones");
      return;
    }
    const from = views[to === "a" ? "b" : "a"].blockId;
    const remove = transfer === "move" && from ? from : null;
    const valid = ids.filter((id) => all.some((t) => t.id === id));
    if (valid.length === 0) return;
    try {
      const count = await moveTracksBlock(valid, target, remove);
      const set = new Set(valid);
      setAll((prev) =>
        prev.map((t) =>
          set.has(t.id)
            ? { ...t, blocks: [...t.blocks.filter((b) => b !== remove && b !== target), target] }
            : t,
        ),
      );
      if (to === "b") setSelA(new Set());
      else setSelB(new Set());
      const verb = remove ? (count === 1 ? "movida" : "movidas") : count === 1 ? "copiada" : "copiadas";
      showToast(
        count === 0
          ? `Ya estaban en «${views[to].label}»`
          : `${count} ${count === 1 ? "canción" : "canciones"} ${verb} a «${views[to].label}»`,
      );
      void onRefresh();
    } catch (e) {
      showToast(`No se pudieron pasar: ${String(e)}`);
    }
  };

  // Quitar canciones de una lista (siguen en la biblioteca y en sus otras listas).
  const removeFromList = async (ids: string[], blockId: string) => {
    const name = blocks.find((b) => b.id === blockId)?.name ?? "la lista";
    const list = all.filter((t) => ids.includes(t.id) && t.blocks.includes(blockId));
    if (list.length === 0) return;
    if (!(await confirmAsk(`¿Quitar ${list.length === 1 ? `«${list[0].title}»` : `${list.length} canciones`} de «${name}»? Siguen en la biblioteca.`, "Quitar")))
      return;
    try {
      for (const t of list) await setTrackBlocks(t.id, t.blocks.filter((b) => b !== blockId));
      const set = new Set(list.map((t) => t.id));
      setAll((prev) => prev.map((t) => (set.has(t.id) ? { ...t, blocks: t.blocks.filter((b) => b !== blockId) } : t)));
      setSelA(new Set());
      setSelB(new Set());
      showToast(`${list.length} ${list.length === 1 ? "canción quitada" : "canciones quitadas"} de «${name}»`);
      void onRefresh();
    } catch (e) {
      showToast(`No se pudo quitar: ${String(e)}`);
    }
  };

  const run = async (ids: string[]) => {
    if (running || busyRef.current) return;
    busyRef.current = true;
    const wanted = Array.from(new Set(ids));
    const available = wanted.filter((id) => {
      const t = all.find((x) => x.id === id);
      return t && !t.missing;
    });
    const skipped = skipAnalyzed
      ? available.filter((id) => {
          const t = all.find((x) => x.id === id);
          return t != null && t.analyzedAt > 0;
        }).length
      : 0;
    const valid = skipAnalyzed
      ? available.filter((id) => {
          const t = all.find((x) => x.id === id);
          return t != null && t.analyzedAt <= 0;
        })
      : available;
    if (valid.length === 0) {
      busyRef.current = false;
      showToast(
        skipped > 0
          ? skipped === 1
            ? "La canción seleccionada ya estaba analizada"
            : `Las ${skipped} canciones seleccionadas ya estaban analizadas`
          : "Selecciona canciones con archivo disponible",
      );
      return;
    }
    const goal = Math.max(-40, Math.min(-5, Number(target.replace(",", ".")) || targetLufs));
    const ceiling = Math.max(-6, Math.min(0, Number(peak.replace(",", ".")) || truePeakDb));
    cancelRef.current = false;
    pausedRef.current = false;
    setPaused(false);
    setErrors(new Map());
    let failed = 0;
    setRunning({ total: valid.length, done: 0, errors: 0, label: "" });
    for (let i = 0; i < valid.length; i++) {
      while (pausedRef.current && !cancelRef.current) {
        await new Promise((resolve) => window.setTimeout(resolve, 150));
      }
      if (cancelRef.current) break;
      const id = valid[i];
      const t = all.find((x) => x.id === id);
      setRunning({ total: valid.length, done: i, errors: failed, label: t?.title ?? "" });
      try {
        const res: AnalysisResult = await analyzeTrack(id, goal, ceiling);
        setAll((prev) => prev.map((x) => (x.id === id ? { ...x, ...res } : x)));
      } catch (e) {
        failed += 1;
        setErrors((prev) => {
          const next = new Map(prev);
          next.set(id, String(e));
          return next;
        });
      }
      setRunning({ total: valid.length, done: i + 1, errors: failed, label: t?.title ?? "" });
    }
    const cancelled = cancelRef.current;
    const skippedNote =
      skipped > 0 ? ` · ${skipped} ${skipped === 1 ? "omitida" : "omitidas"}` : "";
    busyRef.current = false;
    pausedRef.current = false;
    setPaused(false);
    setRunning(null);
    void onRefresh();
    showToast(
      (cancelled
        ? `Análisis detenido: ${valid.length - failed} completadas`
        : failed > 0
          ? `Análisis terminado: ${valid.length - failed} correctas, ${failed} con error`
          : `${valid.length} canciones analizadas`) + skippedNote,
    );
  };

  const applySavedTrim = (t: Track) => {
    setAll((prev) => prev.map((x) => (x.id === t.id ? t : x)));
    void onRefresh();
  };

  return (
    <div className={`norm-overlay ${hidden ? "norm-hidden" : ""}`} aria-hidden={hidden}>
      <header className="norm-head" data-tauri-drag-region={windowed || undefined}>
        <div className="norm-brand" data-tauri-drag-region={windowed || undefined}>
          <IconWave size={20} />
          <div>
            <strong>Normalizador de bibliotecas</strong>
            <span>Ganancia no destructiva · auto-cue de silencios</span>
          </div>
        </div>

        <div className="norm-goal">
          <label>
            Objetivo
            <input
              type="number"
              step="0.5"
              min={-40}
              max={-5}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              onBlur={commitTarget}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitTarget();
              }}
            />
            <span>LUFS</span>
          </label>
          <label>
            Techo de pico
            <input
              type="number"
              step="0.5"
              min={-6}
              max={0}
              value={peak}
              onChange={(e) => setPeak(e.target.value)}
              onBlur={commitTarget}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitTarget();
              }}
            />
            <span>dBTP</span>
          </label>
          <span className="norm-hint">
            La ganancia se calcula al analizar: si cambias el objetivo, vuelve a analizar. Si el pico
            supera el techo, se recorta y la pista queda marcada como limitada.
          </span>
        </div>

        <button
          type="button"
          className="btn btn-sm"
          disabled={running !== null}
          onClick={() => void run([...selA, ...selB])}
          title="Analizar las canciones seleccionadas en A y B"
        >
          Analizar selección ({selA.size + selB.size})
        </button>
        <label
          className="nskip norm-skip"
          title="No volver a analizar canciones que ya tengan un análisis previo"
        >
          <input
            type="checkbox"
            checked={skipAnalyzed}
            disabled={running !== null}
            onChange={(e) => setSkipAnalyzed(e.target.checked)}
          />
          Omitir ya analizadas
        </label>
        {running && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => (paused ? apiRef.current?.resume() : apiRef.current?.pause())}
          >
            {paused ? "Reanudar" : "Pausar"}
          </button>
        )}
        {windowed ? (
          <>
            <div className="top-drag" data-tauri-drag-region />
            <WindowControls />
          </>
        ) : (
          <button
            aria-label="Ocultar la librería; el análisis sigue en segundo plano"
            type="button"
            className="ghost-btn"
            onClick={onHide}
            title="Ocultar la librería; el análisis sigue en segundo plano"
          >
            <IconX size={18} />
          </button>
        )}
      </header>

      <div className="norm-body">
        <Pane
          side="a"
          tracks={all}
          blocks={blocks}
          initialBlock={blocks[0]?.id ?? ""}
          onView={onView}
          other={views.b}
          selected={selA}
          onSelected={setSelA}
          onMove={(ids, to) => void move(ids, to)}
          onAnalyze={(ids) => void run(ids)}
          onTrim={setTrimId}
          onPick={onPick}
          busy={running !== null}
          errors={errors}
          skipAnalyzed={skipAnalyzed}
          onSkipAnalyzed={setSkipAnalyzed}
          onFindLinks={(ids) => void findLinks(ids)}
          onRemoveFromList={(ids, blockId) => void removeFromList(ids, blockId)}
          onToast={showToast}
          languages={languages}
          onSavedMeta={onRefresh}
        />

        <div className="norm-move">
          <button
            type="button"
            className="nmove-btn"
            disabled={running !== null || selA.size === 0 || !views.b.blockId}
            onClick={() => void move(Array.from(selA), "b")}
            title={views.b.blockId ? `Pasar la selección a «${views.b.label}»` : "Elige una lista a la derecha"}
          >
            →
          </button>
          <button
            type="button"
            className="nmove-btn"
            disabled={running !== null || selB.size === 0 || !views.a.blockId}
            onClick={() => void move(Array.from(selB), "a")}
            title={views.a.blockId ? `Pasar la selección a «${views.a.label}»` : "Elige una lista a la izquierda"}
          >
            ←
          </button>
          <div className="nmove-mode" role="radiogroup" aria-label="Al pasar canciones">
            <button
              type="button"
              role="radio"
              aria-checked={transfer === "move"}
              className={transfer === "move" ? "on" : ""}
              onClick={() => setTransfer("move")}
              title="Salen de la lista de origen y entran en el de destino"
            >
              Mover
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={transfer === "copy"}
              className={transfer === "copy" ? "on" : ""}
              onClick={() => setTransfer("copy")}
              title="Quedan en los dos listas"
            >
              Copiar
            </button>
          </div>
          <span className="nmove-hint">Arrastra<br />entre<br />columnas</span>
        </div>

        <Pane
          side="b"
          tracks={all}
          blocks={blocks}
          initialBlock={blocks[1]?.id ?? ""}
          onView={onView}
          other={views.a}
          selected={selB}
          onSelected={setSelB}
          onMove={(ids, to) => void move(ids, to)}
          onAnalyze={(ids) => void run(ids)}
          onTrim={setTrimId}
          onPick={onPick}
          busy={running !== null}
          errors={errors}
          skipAnalyzed={skipAnalyzed}
          onSkipAnalyzed={setSkipAnalyzed}
          onFindLinks={(ids) => void findLinks(ids)}
          onRemoveFromList={(ids, blockId) => void removeFromList(ids, blockId)}
          onToast={showToast}
          languages={languages}
          onSavedMeta={onRefresh}
        />
      </div>

      {linksRun && (
        <div className="norm-progress">
          <div className="norm-bar">
            <span style={{ width: `${(linksRun.done / Math.max(1, linksRun.total)) * 100}%` }} />
          </div>
          <span className="norm-progress-txt">
            Buscando enlaces · {linksRun.done}/{linksRun.total} · {linksRun.found} encontrados
          </span>
          <button type="button" className="ghost-btn" onClick={() => (linksStop.current = true)}>
            Detener
          </button>
        </div>
      )}
      {running && (
        <div className="norm-progress">
          <div className="norm-bar">
            <span style={{ width: `${(running.done / Math.max(1, running.total)) * 100}%` }} />
          </div>
          <span className="norm-progress-txt">
            {paused ? "En pausa · " : ""}
            {running.done}/{running.total}
            {running.errors > 0 ? ` · ${running.errors} con error` : ""}
            {running.label ? ` · ${running.label}` : ""}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => (paused ? apiRef.current?.resume() : apiRef.current?.pause())}
          >
            {paused ? "Reanudar" : "Pausar"}
          </button>
          <button type="button" className="ghost-btn" onClick={() => apiRef.current?.cancel()}>
            Cancelar
          </button>
        </div>
      )}

      <div className="norm-foot">
        <span>
          {all.length} canciones en la biblioteca. Pasar canciones entre bloques no mueve ni borra
          archivos.
        </span>
        <span>Cada columna muestra lo que elijas: una lista, una carpeta, un estilo…</span>
      </div>

      {trimTrack && (
        <TrackEditor
          track={trimTrack}
          mixer={mixer}
          onClose={() => setTrimId("")}
          onSaved={applySavedTrim}
          showToast={showToast}
        />
      )}
    </div>
  );
}
