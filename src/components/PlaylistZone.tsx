import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Block, ListActView, Playlist, PlaylistRow, SuggestView } from "../types";
import type { PadAction } from "../actions";
import { mediaRule, mediaTypeLabel } from "../mediaTypes";
import { trackUrl } from "../api";
import { IconUp, IconDown, IconX, IconPlus, IconNote, IconPlay, IconTag, IconWave, IconNext, IconGrip, IconCue } from "../icons";
import { TrackDetailsModal } from "./TrackDetailsModal";
import { ContextMenu } from "./ContextMenu";
import { SuggestDock, type SuggestActions } from "./SuggestDock";
import { beginDrag, registerDropZone } from "../dnd";
import { IS_MANDO } from "../platform";

interface PlaylistZoneProps {
  playlists: Playlist[];
  /** Lista que se ve */
  activeId: string;
  /** Lista que suena (la activa: la que rellena el AutoDJ) */
  airId: string;
  rows: PlaylistRow[];
  /** Fila que sonara a continuacion en esta lista (-1 = ninguna) */
  nextRow: number;
  /** La siguiente esta en otra lista: "titulo · lista" */
  nextElsewhere: string;
  blocks: Block[];
  playingRow: number;
  autoIds: Set<string>;
  estStart: string[];
  onSelect: (id: string) => void;
  onNew: () => void;
  onRemovePlaylist: () => void;
  onClearPlaylist: () => void;
  onRename: (name: string) => void;
  onPlayRow: (index: number) => void;
  onReorder: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  onDropTrack: (trackId: string, at: number) => void;
  /** Suelta una lista: un hueco de rotación (una al azar); con Ctrl/Alt (`copy`), todas sus canciones */
  onDropBlock?: (blockId: string, at: number, copy?: boolean) => void;
  /** Bucle: al terminar vuelve a empezar */
  loop?: boolean;
  onToggleLoop?: () => void;
  /** Aviso junto al bucle (p. ej. sin efecto con el AutoDJ) */
  loopNote?: string;
  /** Archivos del Explorador: se importan si hace falta y entran en `at` */
  onDropFiles?: (paths: string[], at: number) => void;
  onPreview: (index: number) => void;
  onEditMeta: (index: number) => void;
  onEditCuts: (index: number) => void;
  onToggleBlock: (trackId: string, blockId: string) => void;
  onSetNext: (index: number) => void;
  onClearNext: () => void;
  onGenerate: () => void;
  /** Canciones emitidas que siguen visibles (opacas) antes de ocultarse */
  pastVisible: number;
  /** Fila que sale de la lista cuando termine de sonar */
  leavingRow: number;
  /** Acciones puestas entre las canciones */
  acts?: ListActView[];
  /** Las que se pueden poner */
  actions?: PadAction[];
  onAddAct?: (actionId: string, row: number) => void;
  onMoveAct?: (uid: string, row: number) => void;
  onRemoveAct?: (uid: string) => void;
  /** Sugerencias del directo (solo en la lista en antena) */
  suggest?: SuggestView;
  onSuggest?: SuggestActions;
}

const NO_ACTS: ListActView[] = [];


function fmtDur(secs: number): string {
  if (!secs || secs <= 0) return "--:--";
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function PlaylistZone({
  playlists,
  activeId,
  airId,
  rows,
  nextRow,
  nextElsewhere,
  blocks,
  playingRow,
  autoIds,
  estStart,
  onSelect,
  onNew,
  onRemovePlaylist,
  onClearPlaylist,
  onRename,
  onPlayRow,
  onReorder,
  onRemove,
  onDropTrack,
  onDropBlock,
  onDropFiles,
  onPreview,
  onEditMeta,
  onEditCuts,
  onToggleBlock,
  onSetNext,
  onClearNext,
  onGenerate,
  pastVisible,
  leavingRow,
  loop = false,
  onToggleLoop,
  loopNote = "",
  acts = NO_ACTS,
  actions = [],
  onAddAct,
  onMoveAct,
  onRemoveAct,
  suggest,
  onSuggest,
}: PlaylistZoneProps) {
  const PAST_VISIBLE = Math.max(0, Math.round(pastVisible));
  const isAir = activeId === airId;
  const active = playlists.find((p) => p.id === activeId) ?? playlists[0];
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(active?.name ?? "");
  // Soltar en la lista (con el puntero; ver dnd.ts): canciones, bloques y filas.
  const dropRef = useRef({ onDropTrack, onDropBlock, onDropFiles, onReorder, onAddAct, onMoveAct, count: rows.length });
  dropRef.current = { onDropTrack, onDropBlock, onDropFiles, onReorder, onAddAct, onMoveAct, count: rows.length };
  useEffect(() => {
    const at = (el: HTMLElement, after: boolean) => {
      if (el.dataset.dropZone === "playlist-end") return dropRef.current.count;
      const i = Number(el.dataset.index ?? 0);
      // Sobre una acción: en su mismo hueco.
      return after && !el.classList.contains("plact") ? i + 1 : i;
    };
    const zone = {
      accepts: (p: { kind: string; blockId?: string }) => p.kind === "track" || p.kind === "row" || p.kind === "action" || p.kind === "act" || p.kind === "files" || (p.kind === "blockItem" && !!p.blockId),
      drop: (p: import("../dnd").DragPayload, el: HTMLElement, pos: { after: boolean; copy: boolean }) => {
        const to = at(el, pos.after);
        const h = dropRef.current;
        if (p.kind === "track") h.onDropTrack(p.trackId, to);
        else if (p.kind === "action") h.onAddAct?.(p.actionId, to);
        else if (p.kind === "act") h.onMoveAct?.(p.uid, to);
        else if (p.kind === "blockItem") h.onDropBlock?.(p.blockId, to, pos.copy);
        else if (p.kind === "files") h.onDropFiles?.(p.paths, to);
        else if (p.kind === "row") {
          const t = p.index < to ? to - 1 : to;
          if (t !== p.index) h.onReorder(p.index, t);
        }
      },
    };
    const a = registerDropZone("playlist-row", zone);
    const b = registerDropZone("playlist-end", zone);
    return () => {
      a();
      b();
    };
  }, []);
  const [actMenu, setActMenu] = useState<{ x: number; y: number; row: number } | null>(null);
  const [detailsId, setDetailsId] = useState("");
  const [ctx, setCtx] = useState<{ index: number; x: number; y: number } | null>(null);
  // Mando (iPad): sin clic derecho; el menú de la fila sale con una pulsación larga.
  const press = useRef<{ t: number; x: number; y: number } | null>(null);
  const endPress = () => {
    if (press.current) window.clearTimeout(press.current.t);
    press.current = null;
  };
  const [blockMenu, setBlockMenu] = useState<string | null>(null);
  // Cambios de lista pedidos y aún no confirmados: se pintan a medio opacar
  // hasta que Studio los aplica (así no queda la duda de si se pulsó).
  const [pend, setPend] = useState<Record<string, boolean>>({});
  const pk = (trackId: string, blockId: string) => `${trackId}|${blockId}`;
  const inBlock = (r: PlaylistRow, blockId: string) => {
    const k = pk(r.id, blockId);
    return k in pend ? pend[k] : r.blocks.includes(blockId);
  };
  const toggleBlock = (r: PlaylistRow, blockId: string) => {
    const k = pk(r.id, blockId);
    const want = !inBlock(r, blockId);
    setPend((p) => ({ ...p, [k]: want }));
    onToggleBlock(r.id, blockId);
    // Si no llega la confirmación, se vuelve a lo que diga Studio.
    window.setTimeout(() => setPend((p) => (p[k] === want ? (({ [k]: _drop, ...rest }) => rest)(p) : p)), 15000);
  };
  useEffect(() => {
    setPend((p) => {
      const keys = Object.keys(p);
      if (!keys.length) return p;
      let changed = false;
      const next = { ...p };
      for (const k of keys) {
        const [tid, bid] = k.split("|");
        const row = rows.find((x) => x.id === tid);
        if (!row || row.blocks.includes(bid) === p[k]) {
          delete next[k];
          changed = true;
        }
      }
      return changed ? next : p;
    });
  }, [rows]);
  const blockMenuRef = useRef<HTMLDivElement | null>(null);
  // El menú «añadir a una lista» se pinta encima de todo (fuera del desplazamiento de la lista).
  const [blockPos, setBlockPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const [showAllPast, setShowAllPast] = useState(false);
  // Emitidas que se ocultan (o que se muestran al pulsar «ver»): el aviso queda
  // siempre en la frontera entre esas y las que se ven normalmente.
  const pastCut = Math.max(0, playingRow - PAST_VISIBLE);
  const hiddenPast = showAllPast ? 0 : pastCut;
  // Al mostrar u ocultar las emitidas, el aviso (la frontera entre las ya
  // emitidas y las que vienen) se queda en el mismo sitio de la pantalla:
  // antes las filas que aparecían encima lo empujaban y se veía el principio
  // de la lista.
  const pastNoteRef = useRef<HTMLButtonElement | null>(null);
  const pastAnchor = useRef<number | null>(null);
  const togglePast = () => {
    const box = rowsRef.current;
    const note = pastNoteRef.current;
    pastAnchor.current = box && note ? note.getBoundingClientRect().top - box.getBoundingClientRect().top : null;
    setShowAllPast((v) => !v);
  };
  useLayoutEffect(() => {
    const box = rowsRef.current;
    const note = pastNoteRef.current;
    const before = pastAnchor.current;
    pastAnchor.current = null;
    if (!box || !note || before === null) return;
    const now = note.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop += now - before;
  }, [showAllPast]);
  // Un clic en la portada abre los detalles; doble clic emite la cancion.
  const coverClick = useRef<number | null>(null);

  // Al cambiar de cancion, deja a la vista las ultimas emitidas y la que suena.
  useEffect(() => {
    const box = rowsRef.current;
    if (!box || playingRow < 0) return;
    const first = Math.max(0, playingRow - PAST_VISIBLE);
    const el = box.querySelector<HTMLElement>(`[data-row="${first}"]`);
    if (!el) return;
    box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top;
    // Solo al cambiar de cancion o de lista: al soltar o reordenar, la lista
    // no debe saltar a otra parte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playingRow, activeId]);

  useEffect(() => {
    if (!editing) setDraft(active?.name ?? "");
  }, [active?.name, editing]);

  const commitRename = () => {
    setEditing(false);
    const clean = draft.trim();
    if (clean && clean !== active?.name) onRename(clean);
  };

  const totalSecs = rows.reduce((acc, r) => acc + r.durationSecs, 0);

  const blockName = (id: string) => blocks.find((b) => b.id === id)?.name ?? "Lista";
  /** Hueco de rotación aún por sonar: se ve la lista (su portada), no la canción. */
  const slotOf = (r: PlaylistRow, i: number): Block | undefined =>
    r.slot && i !== playingRow && !(playingRow >= 0 && i < playingRow)
      ? blocks.find((b) => b.id === r.slot) ?? { id: r.slot, name: "Lista", trackCount: 0 }
      : undefined;

  // Cierra el menu contextual con Escape.
  useEffect(() => {
    if (!ctx) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtx(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [ctx]);


  // Las filas solo se vuelven a pintar si cambia algo suyo: el panel principal
  // se redibuja cada segundo (contador de la canción) y con listas largas
  // repintar todas las filas era trabajo continuo. Las acciones van por una
  // referencia para no depender de las funciones nuevas de cada render.
  const L = useRef({ onPlayRow, onReorder, onRemove, onPreview, onRemoveAct, toggleBlock, togglePast, endPress });
  L.current = { onPlayRow, onReorder, onRemove, onPreview, onRemoveAct, toggleBlock, togglePast, endPress };
  const estKey = estStart.join("|");
  const autoKey = rows.filter((r) => autoIds.has(r.id)).map((r) => r.id).join("|");
  /** Fila de una acción: se arrastra como las canciones, pero no cuenta como pista. */
  const actRow = (a: ListActView, row: number) => (
    <div
      key={a.uid}
      className={`plact ${playingRow >= 0 && row <= playingRow ? "plrow-past" : ""} ${a.problem ? "bad" : ""}`}
      style={{ "--act": a.color } as React.CSSProperties}
      data-drop-zone={row < rows.length ? "playlist-row" : "playlist-end"}
      data-index={row}
      onPointerDown={(e) => beginDrag(e, { kind: "act", uid: a.uid, label: a.name })}
    >
      <span className="plact-tag">ACCIÓN</span>
      <b className="plact-name">{a.name}</b>
      <span className="plact-info">{a.problem ? `No se lanzará: ${a.problem}` : a.holds ? "La lista espera a que termine" : "A la vez que la siguiente canción"}</span>
      <button type="button" className="act-btn act-danger" data-no-drag onClick={() => L.current.onRemoveAct?.(a.uid)} aria-label={`Quitar la acción ${a.name} de la lista`} title="Quitar de la lista">
        <IconX size={13} />
      </button>
    </div>
  );
  const rowsView = useMemo(
    () => rows.map((r, i) => i < hiddenPast ? null : (
            <Fragment key={`${r.id}-${i}`}>
            {pastCut > 0 && i === pastCut && (
              <button
                type="button"
                className="plrow-pastnote"
                ref={pastNoteRef}
                onClick={() => L.current.togglePast()}
              >
                {showAllPast
                  ? `▲ ${pastCut} ${pastCut === 1 ? "canción emitida" : "canciones emitidas"} · ocultar`
                  : `${pastCut} ${pastCut === 1 ? "canción emitida oculta" : "canciones emitidas ocultas"} · ver`}
              </button>
            )}
            {acts.filter((a) => a.row === i).map((a) => actRow(a, i))}
            <div
              data-row={i}
              className={`plrow ${i === playingRow ? "plrow-now" : ""} ${i === nextRow ? "plrow-next" : ""} ${i === leavingRow ? "plrow-leaving" : ""} ${playingRow >= 0 && i < playingRow ? "plrow-past" : ""} `}
              data-drop-zone="playlist-row"
              data-index={i}
              onPointerDown={(e) => {
                if (!IS_MANDO) return beginDrag(e, { kind: "row", index: i, trackId: r.id, label: `${r.title}${r.artist ? ` — ${r.artist}` : ""}` });
                L.current.endPress();
                const x = e.clientX;
                const y = e.clientY;
                press.current = { x, y, t: window.setTimeout(() => ((press.current = null), setCtx({ index: i, x, y })), 550) };
              }}
              onPointerMove={(e) => {
                const p = press.current;
                if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) L.current.endPress();
              }}
              onPointerUp={() => L.current.endPress()}
              onPointerCancel={() => L.current.endPress()}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setCtx({ index: i, x: e.clientX, y: e.clientY });
              }}
            >
              <span className="col-hour">{estStart[i] ?? ""}</span>
              <button type="button" className="plrow-num" onClick={() => L.current.onPlayRow(i)} title="Emitir desde esta pista">
                {i + 1}
              </button>
              <button
                type="button"
                className="plrow-cover"
                onClick={() => {
                  if (coverClick.current !== null) window.clearTimeout(coverClick.current);
                  coverClick.current = window.setTimeout(() => {
                    coverClick.current = null;
                    setDetailsId(r.id);
                  }, 260);
                }}
                onDoubleClick={() => {
                  if (coverClick.current !== null) window.clearTimeout(coverClick.current);
                  coverClick.current = null;
                  L.current.onPlayRow(i);
                }}
                title="Clic: detalles · doble clic: emitir esta canción"
                aria-label={`Ver detalles de ${r.title}`}
              >
                <span className="plrow-cover-ph">
                  <IconNote size={14} />
                </span>
                {slotOf(r, i) ? (
                  slotOf(r, i)!.cover ? (
                    <img src={trackUrl({ file: slotOf(r, i)!.cover! })} alt="" loading="lazy" onError={(e) => e.currentTarget.remove()} />
                  ) : (
                    <span className="plrow-slot-ph">⟲</span>
                  )
                ) : r.cover && (
                  <img
                    src={trackUrl({ file: r.cover })}
                    alt=""
                    loading="lazy"
                    onError={(e) => e.currentTarget.remove()}
                  />
                )}
              </button>
              <button type="button" className="plrow-main" onDoubleClick={() => L.current.onPlayRow(i)} title="Doble clic: emitir esta canción">
                {slotOf(r, i) ? (
                  <>
                    <span className="plrow-line">
                      <span className="plrow-title">{slotOf(r, i)!.name}</span>
                      <span className="badge-energy badge-slot" title="Rotación: suena una canción al azar de esta lista; cuál, se ve en SIGUIENTE">
                        ROTACIÓN
                      </span>
                      {i === nextRow && <span className="badge-next">SIGUIENTE</span>}
                    </span>
                    <span className="plrow-sub">Una al azar de la lista</span>
                  </>
                ) : (
                <>
                <span className="plrow-line">
                  <span className="plrow-title">{r.title}</span>
                  {r.slot && (
                    <span className="badge-energy badge-slot" title={`Rotación de «${blockName(r.slot)}»`}>
                      ⟲ {blockName(r.slot)}
                    </span>
                  )}
                  {r.video && <span className="badge-video">VÍDEO</span>}
                  {autoIds.has(r.id) && <span className="badge-auto">AUTO</span>}
                  {r.mediaType ? (
                    <span
                      className="badge-energy badge-mtype"
                      style={{ color: mediaRule(r.mediaType).color || undefined, background: mediaRule(r.mediaType).color ? `${mediaRule(r.mediaType).color}22` : undefined }}
                    >
                      {mediaTypeLabel(r.mediaType).toUpperCase()}
                    </span>
                  ) : (r.energy ?? 0) > 0 ? (
                    <span className="badge-energy" title={`Energía ${r.energy} de 5 (metadatos IA)`}>
                      <span className="energy-dots">
                        {"●".repeat(r.energy!)}
                        <span className="off">{"●".repeat(5 - r.energy!)}</span>
                      </span>
                    </span>
                  ) : (
                    <span className="badge-energy badge-noenergy" title="Sin energía asignada (falta la metadatos IA)">
                      sin energía
                    </span>
                  )}
                  {i === playingRow && <span className="badge-live">AL AIRE</span>}
                  {i === nextRow && <span className="badge-next">SIGUIENTE</span>}
                  {i === leavingRow && <span className="badge-leaving">SALE AL TERMINAR</span>}
                </span>
                <span className="plrow-sub">{r.artist}</span>
                </>
                )}
              </button>
              <div className="plrow-blocks" ref={blockMenu === r.id ? blockMenuRef : undefined}>
                {(slotOf(r, i)
                  ? []
                  : [...r.blocks, ...blocks.map((b) => b.id).filter((id) => !r.blocks.includes(id) && pend[pk(r.id, id)] === true)]
                ).map((blockId) => (
                  <button
                    key={blockId}
                    type="button"
                    className={`plrow-block ${pk(r.id, blockId) in pend ? "plrow-pending" : ""} ${pend[pk(r.id, blockId)] === false ? "plrow-pending-off" : ""}`}
                    title={`Quitar «${blockName(blockId)}» (clic para quitar, clic derecho para más)`}
                    onClick={(e) => {
                      e.stopPropagation();
                      L.current.toggleBlock(r, blockId);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      L.current.toggleBlock(r, blockId);
                    }}
                  >
                    {blockName(blockId)}
                    <span className="plrow-block-x">×</span>
                  </button>
                ))}
                <button
                  aria-label="Añadir a una lista"
                  type="button"
                  className="plrow-block plrow-block-add"
                  title="Añadir a una lista"
                  onClick={(e) => {
                    e.stopPropagation();
                    const b = e.currentTarget.getBoundingClientRect();
                    setBlockPos({ left: b.left, top: b.bottom + 4 });
                    setBlockMenu((prev) => (prev === r.id ? null : r.id));
                  }}
                >
                  <IconPlus size={11} />
                </button>
                {blockMenu === r.id && (
                  <ContextMenu
                    x={blockPos.left}
                    y={blockPos.top}
                    onClose={() => setBlockMenu(null)}
                    className={IS_MANDO ? "ctx-mando" : ""}
                    title="Añadir a una lista"
                  >
                    {blocks.length === 0 && (
                      <span className="hint">Todavía no hay listas. Créalas en Música › Listas.</span>
                    )}
                    {blocks.map((block) => {
                      const inside = inBlock(r, block.id);
                      const waiting = pk(r.id, block.id) in pend;
                      return (
                        <button
                          key={block.id}
                          type="button"
                          className="ctx-item"
                          onClick={(e) => {
                            e.stopPropagation();
                            L.current.toggleBlock(r, block.id);
                          }}
                        >
                          <span className={`plrow-block-check ${inside ? "on" : ""} ${waiting ? "pending" : ""}`}>
                            {inside ? "✓" : ""}
                          </span>
                          {block.name}
                        </button>
                      );
                    })}
                  </ContextMenu>
                )}
              </div>
              <span className="col-dur">{fmtDur(r.durationSecs)}</span>
              <div className="plrow-acts">
                {IS_MANDO && (
                  <span
                    className="act-btn plrow-drag"
                    aria-label={`Arrastrar ${r.title}`}
                    title="Arrastra para moverla en la lista"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      L.current.endPress();
                      beginDrag(e, { kind: "row", index: i, trackId: r.id, label: `${r.title}${r.artist ? ` — ${r.artist}` : ""}` });
                    }}
                  >
                    <IconGrip size={16} />
                  </span>
                )}
                {IS_MANDO && (
                  <button type="button" className="act-btn plrow-cue" onClick={() => L.current.onPreview(i)} aria-label={`Cue de ${r.title}`} title="Escuchar en el cue">
                    <IconCue size={15} />
                  </button>
                )}
                <button type="button" className="act-btn" onClick={() => L.current.onReorder(i, i - 1)} disabled={i === 0} aria-label={`Subir ${r.title}`}>
                  <IconUp size={13} />
                </button>
                <button type="button" className="act-btn" onClick={() => L.current.onReorder(i, i + 1)} disabled={i === rows.length - 1} aria-label={`Bajar ${r.title}`}>
                  <IconDown size={13} />
                </button>
                <button type="button" className="act-btn act-danger" onClick={() => L.current.onRemove(i)} aria-label={`Quitar ${r.title} de la lista`}>
                  <IconX size={13} />
                </button>
              </div>
            </div>
            </Fragment>
          )),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, playingRow, nextRow, leavingRow, estKey, autoKey, blocks, pend, blockMenu, blockPos, hiddenPast, pastCut, showAllPast, acts],
  );

  return (
    <section className="panel flex-1 playlist-panel" aria-label="Lista de emisión">
      <div className="panel-head">
        <div className="tabs">
          {playlists.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`tab ${p.id === active?.id ? "tab-on" : ""} ${p.id === airId ? "tab-air" : ""}`}
              onClick={() => onSelect(p.id)}
              title={p.id === airId ? `${p.name} · lista activa (la que suena)` : p.name}
            >
              {p.id === airId && <span className="tab-air-dot" aria-label="Activa" />}
              {p.name}
            </button>
          ))}
          <button type="button" className="tab tab-new" onClick={onNew} title="Nueva lista de emisión">
            <IconPlus size={13} />
            Nueva
          </button>
        </div>
        <div className="head-actions">
          {!isAir && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onGenerate}
              title="Rellenar esta lista con el AutoDJ (no toca la que suena)"
            >
              Generar lista
            </button>
          )}
          {editing ? (
            <input
              aria-label="Nombre de la lista"
              className="name-input"
              value={draft}
              autoFocus
              size={10}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename();
                if (e.key === "Escape") setEditing(false);
              }}
            />
          ) : (
            <button type="button" className="ghost-btn" onClick={() => setEditing(true)} title="Renombrar lista">
              {active?.name}
            </button>
          )}
          {onToggleLoop && (
            <button
              type="button"
              className={`btn btn-sm pl-loop ${loop ? "pl-loop-on" : ""}`}
              aria-pressed={loop}
              onClick={onToggleLoop}
              title={loop ? "Bucle activado: al terminar, vuelve a empezar (clic para quitarlo)" : "Bucle: al terminar la lista, vuelve a empezar (como una rueda de programación)"}
            >
              ⟲ Bucle
            </button>
          )}
          {suggest && onSuggest && (
            <button
              type="button"
              className="ghost-btn"
              title="Canciones que encajan con lo que se está hablando en el directo"
              disabled={suggest.busy}
              onClick={onSuggest.ask}
            >
              {suggest.busy ? "Buscando…" : "Sugerir"}
            </button>
          )}
          {onAddAct && actions.length > 0 && rows.length > 0 && (
            <button
              type="button"
              className="ghost-btn"
              title={isAir && playingRow >= 0 ? "Poner una acción detrás de la canción que suena (luego se puede arrastrar)" : "Poner una acción al final de la lista (luego se puede arrastrar)"}
              onClick={(e) => {
                const b = e.currentTarget.getBoundingClientRect();
                setActMenu({ x: b.left, y: b.bottom + 4, row: playingRow >= 0 ? playingRow + 1 : rows.length });
              }}
            >
              + Acción
            </button>
          )}
          {rows.length > 0 && (
            <button
              type="button"
              className="ghost-btn ghost-danger"
              onClick={onClearPlaylist}
              title="Quitar todas las pistas de esta lista"
            >
              Vaciar
            </button>
          )}
          {playlists.length > 1 && (
            <button type="button" className="ghost-btn ghost-danger" onClick={onRemovePlaylist}>
              Eliminar lista
            </button>
          )}
        </div>
      </div>

      <div className="pl-meta">
        {!isAir && <span className="pl-notair">No está sonando · la lista activa es la marcada con ●</span>}
        {!isAir && <span className="sep">·</span>}
        <span>{rows.length} pistas</span>
        <span className="sep">·</span>
        <span>total {fmtDur(totalSecs)}</span>
        {autoIds.size > 0 && (
          <>
            <span className="sep">·</span>
            <span className="auto-note">{autoIds.size} añadidas por el AutoDJ</span>
          </>
        )}
        {rows.some((r) => r.slot) && (
          <>
            <span className="sep">·</span>
            <span>{rows.filter((r) => r.slot).length} en rotación</span>
          </>
        )}
        {loop && loopNote && (
          <>
            <span className="sep">·</span>
            <span className="pl-notair">{loopNote}</span>
          </>
        )}
      </div>

      {nextElsewhere && (
        <div className="pl-nextelse">
          <span>Siguiente: {nextElsewhere}</span>
          <button type="button" className="ghost-btn" onClick={onClearNext}>
            Quitar
          </button>
        </div>
      )}

      <div className="pl-head">
        <span className="col-hour">HORA</span>
        <span className="col-num">#</span>
        <span className="col-cover" />
        <span className="col-main">TÍTULO</span>
        <span className="col-blocks">LISTAS</span>
        <span className="col-dur">DURACIÓN</span>
        <span className="col-acts" />
      </div>

      {rows.length === 0 ? (
        <div
          className="empty-note"
          data-drop-zone="playlist-end"
        >
          Lista vacía. Arrastra canciones desde la biblioteca o activa el
          AutoDJ para que se llene sola. Si sueltas una lista, entra como rotación
          (una canción suya al azar); con Ctrl, todas sus canciones.
        </div>
      ) : (
        <div className="rows flex-1" ref={rowsRef} data-drop-zone="playlist-end">
          {rowsView}
          {acts.filter((a) => a.row >= rows.length).map((a) => actRow(a, rows.length))}
          <div className="pl-end-drop" data-drop-zone="playlist-end" aria-hidden="true" />
        </div>
      )}

      {suggest?.open && onSuggest && <SuggestDock view={suggest} on={onSuggest} />}

      {ctx && rows[ctx.index] && (
        <ContextMenu x={ctx.x} y={ctx.y} onClose={() => setCtx(null)} className={IS_MANDO ? "ctx-mando" : ""}>
            <div className="ctx-title" title={rows[ctx.index].title}>
              {rows[ctx.index].title}
            </div>
            {ctx.index !== playingRow && (
              <button
                type="button"
                className="ctx-item"
                onClick={() => {
                  onSetNext(ctx.index);
                  setCtx(null);
                }}
              >
                <IconNext size={13} /> Marcar como siguiente
              </button>
            )}
            <button
              type="button"
              className="ctx-item"
              onClick={() => {
                onPreview(ctx.index);
                setCtx(null);
              }}
            >
              <IconPlay size={13} /> Cue
            </button>
            <button
              type="button"
              className="ctx-item"
              onClick={() => {
                onEditCuts(ctx.index);
                setCtx(null);
              }}
            >
              <IconWave size={13} /> Marcadores
            </button>
            <button
              type="button"
              className="ctx-item"
              onClick={() => {
                onEditMeta(ctx.index);
                setCtx(null);
              }}
            >
              <IconTag size={13} /> Editar metadatos
            </button>
            {onAddAct && actions.length > 0 && (
              <button
                type="button"
                className="ctx-item"
                onClick={() => {
                  setActMenu({ x: ctx.x, y: ctx.y, row: ctx.index + 1 });
                  setCtx(null);
                }}
              >
                <IconPlus size={13} /> Poner una acción detrás…
              </button>
            )}
            <div className="ctx-title">Añadir a una lista</div>
            <div className="ctx-blocks">
              {blocks.length === 0 && <span className="hint">No hay listas creadas.</span>}
              {blocks.map((block) => {
                const row = rows[ctx.index];
                const inside = inBlock(row, block.id);
                const waiting = pk(row.id, block.id) in pend;
                return (
                  <button
                    key={block.id}
                    type="button"
                    className="ctx-item"
                    aria-checked={inside}
                    role="menuitemcheckbox"
                    onClick={() => toggleBlock(row, block.id)}
                  >
                    <span className={`plrow-block-check ${inside ? "on" : ""} ${waiting ? "pending" : ""}`}>{inside ? "✓" : ""}</span>
                    {block.name}
                  </button>
                );
              })}
            </div>
            <div className="ctx-sep" />
            <button
              type="button"
              className="ctx-item ctx-danger"
              onClick={() => {
                onRemove(ctx.index);
                setCtx(null);
              }}
            >
              <IconX size={13} /> Quitar de la lista
            </button>
        </ContextMenu>
      )}

      {actMenu && (
        <ContextMenu x={actMenu.x} y={actMenu.y} onClose={() => setActMenu(null)} className={IS_MANDO ? "ctx-mando" : ""} title="Acción">
          <div className="ctx-title">{actMenu.row >= rows.length ? "Al final de la lista" : `Detrás de «${rows[actMenu.row - 1]?.title ?? ""}»`}</div>
          {actions.map((a) => (
            <button
              key={a.id}
              type="button"
              className="ctx-item"
              onClick={() => {
                onAddAct?.(a.id, actMenu.row);
                setActMenu(null);
              }}
            >
              <span className="plact-dot" style={{ background: a.color }} /> {a.name}
            </button>
          ))}
        </ContextMenu>
      )}

      {detailsId && (
        <TrackDetailsModal trackId={detailsId} navIds={rows.map((r) => r.id)} onNavigate={setDetailsId} onClose={() => setDetailsId("")} />
      )}
    </section>
  );
}
