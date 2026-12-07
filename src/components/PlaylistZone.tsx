import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Block, Playlist, PlaylistRow } from "../types";
import { mediaRule, mediaTypeLabel } from "../mediaTypes";
import { trackUrl } from "../api";
import { IconUp, IconDown, IconX, IconPlus, IconNote, IconPlay, IconTag, IconWave, IconNext, IconGrip, IconCue } from "../icons";
import { TrackDetailsModal } from "./TrackDetailsModal";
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
}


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
}: PlaylistZoneProps) {
  const PAST_VISIBLE = Math.max(0, Math.round(pastVisible));
  const isAir = activeId === airId;
  const active = playlists.find((p) => p.id === activeId) ?? playlists[0];
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(active?.name ?? "");
  // Soltar en la lista (con el puntero; ver dnd.ts): canciones, bloques y filas.
  const dropRef = useRef({ onDropTrack, onDropBlock, onDropFiles, onReorder, count: rows.length });
  dropRef.current = { onDropTrack, onDropBlock, onDropFiles, onReorder, count: rows.length };
  useEffect(() => {
    const at = (el: HTMLElement, after: boolean) => {
      if (el.dataset.dropZone === "playlist-end") return dropRef.current.count;
      const i = Number(el.dataset.index ?? 0);
      return after ? i + 1 : i;
    };
    const zone = {
      accepts: (p: { kind: string; blockId?: string }) => p.kind === "track" || p.kind === "row" || p.kind === "files" || (p.kind === "blockItem" && !!p.blockId),
      drop: (p: import("../dnd").DragPayload, el: HTMLElement, pos: { after: boolean; copy: boolean }) => {
        const to = at(el, pos.after);
        const h = dropRef.current;
        if (p.kind === "track") h.onDropTrack(p.trackId, to);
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
  const [detailsId, setDetailsId] = useState("");
  const [ctx, setCtx] = useState<{ index: number; x: number; y: number } | null>(null);
  // Mando (iPad): sin clic derecho; el menú de la fila sale con una pulsación larga.
  const press = useRef<{ t: number; x: number; y: number } | null>(null);
  // El menú contextual siempre entero en pantalla: si no cabe debajo, sube;
  // si no cabe en ningún sitio, ocupa el alto disponible y se desplaza dentro.
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = ctxMenuRef.current;
    if (!ctx || !el) return;
    const place = () => {
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const vw = window.visualViewport?.width ?? window.innerWidth;
      el.style.maxHeight = `${vh - 16}px`;
      const r = el.getBoundingClientRect();
      el.style.top = `${Math.max(8, Math.min(ctx.y, vh - r.height - 8))}px`;
      el.style.left = `${Math.max(8, Math.min(ctx.x, vw - r.width - 8))}px`;
    };
    place();
    // Si el contenido cambia de tamaño (listas, fuentes), se vuelve a colocar.
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [ctx]);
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
  const blockMenuEl = useRef<HTMLDivElement | null>(null);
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

  // Cierra el menu de bloques al pulsar fuera.
  useEffect(() => {
    if (!blockMenu) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!blockMenuRef.current?.contains(t) && !blockMenuEl.current?.contains(t)) setBlockMenu(null);
    };
    document.addEventListener("pointerdown", onDoc);
    return () => document.removeEventListener("pointerdown", onDoc);
  }, [blockMenu]);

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
          {rows.map((r, i) => i < hiddenPast ? null : (
            <Fragment key={`${r.id}-${i}`}>
            {pastCut > 0 && i === pastCut && (
              <button
                type="button"
                className="plrow-pastnote"
                ref={pastNoteRef}
                onClick={togglePast}
              >
                {showAllPast
                  ? `▲ ${pastCut} ${pastCut === 1 ? "canción emitida" : "canciones emitidas"} · ocultar`
                  : `${pastCut} ${pastCut === 1 ? "canción emitida oculta" : "canciones emitidas ocultas"} · ver`}
              </button>
            )}
            <div
              data-row={i}
              className={`plrow ${i === playingRow ? "plrow-now" : ""} ${i === nextRow ? "plrow-next" : ""} ${i === leavingRow ? "plrow-leaving" : ""} ${playingRow >= 0 && i < playingRow ? "plrow-past" : ""} `}
              data-drop-zone="playlist-row"
              data-index={i}
              onPointerDown={(e) => {
                if (!IS_MANDO) return beginDrag(e, { kind: "row", index: i, trackId: r.id, label: `${r.title}${r.artist ? ` — ${r.artist}` : ""}` });
                endPress();
                const x = e.clientX;
                const y = e.clientY;
                press.current = { x, y, t: window.setTimeout(() => ((press.current = null), setCtx({ index: i, x, y })), 550) };
              }}
              onPointerMove={(e) => {
                const p = press.current;
                if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) endPress();
              }}
              onPointerUp={endPress}
              onPointerCancel={endPress}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setCtx({ index: i, x: e.clientX, y: e.clientY });
              }}
            >
              <span className="col-hour">{estStart[i] ?? ""}</span>
              <button type="button" className="plrow-num" onClick={() => onPlayRow(i)} title="Emitir desde esta pista">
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
                  onPlayRow(i);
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
              <button type="button" className="plrow-main" onDoubleClick={() => onPlayRow(i)} title="Doble clic: emitir esta canción">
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
                      toggleBlock(r, blockId);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      toggleBlock(r, blockId);
                    }}
                  >
                    {blockName(blockId)}
                    <span className="plrow-block-x">×</span>
                  </button>
                ))}
                <button
                  type="button"
                  className="plrow-block plrow-block-add"
                  title="Añadir a una lista"
                  onClick={(e) => {
                    e.stopPropagation();
                    const b = e.currentTarget.getBoundingClientRect();
                    setBlockPos({
                      left: Math.max(8, Math.min(b.left, window.innerWidth - 220)),
                      top: b.bottom + 250 > window.innerHeight ? Math.max(8, b.top - 250) : b.bottom + 4,
                    });
                    setBlockMenu((prev) => (prev === r.id ? null : r.id));
                  }}
                >
                  <IconPlus size={11} />
                </button>
                {blockMenu === r.id && createPortal(
                  <div className="plrow-block-menu plrow-block-menu-fixed" role="menu" ref={blockMenuEl} style={{ left: blockPos.left, top: blockPos.top }}>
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
                          className="plrow-block-item"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleBlock(r, block.id);
                          }}
                        >
                          <span className={`plrow-block-check ${inside ? "on" : ""} ${waiting ? "pending" : ""}`}>
                            {inside ? "✓" : ""}
                          </span>
                          {block.name}
                        </button>
                      );
                    })}
                  </div>,
                  document.body,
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
                      endPress();
                      beginDrag(e, { kind: "row", index: i, trackId: r.id, label: `${r.title}${r.artist ? ` — ${r.artist}` : ""}` });
                    }}
                  >
                    <IconGrip size={16} />
                  </span>
                )}
                {IS_MANDO && (
                  <button type="button" className="act-btn plrow-cue" onClick={() => onPreview(i)} aria-label={`Cue de ${r.title}`} title="Escuchar en el cue">
                    <IconCue size={15} />
                  </button>
                )}
                <button type="button" className="act-btn" onClick={() => onReorder(i, i - 1)} disabled={i === 0} aria-label={`Subir ${r.title}`}>
                  <IconUp size={13} />
                </button>
                <button type="button" className="act-btn" onClick={() => onReorder(i, i + 1)} disabled={i === rows.length - 1} aria-label={`Bajar ${r.title}`}>
                  <IconDown size={13} />
                </button>
                <button type="button" className="act-btn act-danger" onClick={() => onRemove(i)} aria-label={`Quitar ${r.title} de la lista`}>
                  <IconX size={13} />
                </button>
              </div>
            </div>
            </Fragment>
          ))}
          <div className="pl-end-drop" data-drop-zone="playlist-end" aria-hidden="true" />
        </div>
      )}

      {ctx && rows[ctx.index] && createPortal(
        <div
          className="ctx-backdrop"
          onClick={() => setCtx(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setCtx(null);
          }}
        >
          <div
            className={`ctx-menu ${IS_MANDO ? "ctx-mando" : ""}`}
            ref={ctxMenuRef}
            style={{ left: ctx.x, top: ctx.y }}
            onClick={(e) => e.stopPropagation()}
            role="menu"
          >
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
          </div>
        </div>,
        document.body,
      )}

      {detailsId && (
        <TrackDetailsModal trackId={detailsId} navIds={rows.map((r) => r.id)} onNavigate={setDetailsId} onClose={() => setDetailsId("")} />
      )}
    </section>
  );
}
