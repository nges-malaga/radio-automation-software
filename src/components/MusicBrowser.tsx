import { SOURCES } from "../sources";
import type { SourceConfig } from "../sources/types";
import { SourcePanel } from "./SourcePanel";
import { UrlImport } from "./UrlImport";
import { TrackMetaEditor } from "./TrackMetaEditor";
import { ContextMenu } from "./ContextMenu";
import { fold } from "../fold";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { languageFlag, languageName } from "../languages";
import type { AiSettings, Block, HistoryEntry, MediaType, PlaylistImportReport, Track } from "../types";
import { inMusic, mediaTypeLabel, useMediaTypes, wantsEnergy } from "../mediaTypes";
import {
  tracksBulk,
  relinkTrack,
  setTrackBlocks,
  pickSingleAudioFile,
  pickPlaylistFile,
  importPlaylist,
  isVideoFile,
} from "../api";
import { TrackDetailsModal } from "./TrackDetailsModal";
import { beginDrag, registerDropZone } from "../dnd";
import { GalleryHeader, MusicGallery, coverSrc, matchesSel } from "./MusicGallery";
import { ExplorerView } from "./ExplorerView";
import { pickScanFolder, scanFolder, aiWindowPayloadSet, blockSetCover, blockCoverAi, pickImageFile } from "../api";
import { openAiWindow } from "../bridge";
import { listen } from "@tauri-apps/api/event";
import { IS_WEB } from "../platform";
import { closeOnBackdrop } from "../backdrop";

const LOSSLESS = new Set(["flac", "wav", "aif", "aiff", "alac", "ape", "wv"]);
const LOSSY = new Set(["mp3", "wma", "mp2", "aac", "m4a", "ogg", "opus"]);

/** Nota de calidad para ordenar (más alta = mejor): Hi-Res > sin pérdida > kbps; desconocida = 0. */
export function qualityScore(t: Track): number {
  let fmt = (t.format ?? "").toLowerCase();
  if ((fmt === "m4a" || fmt === "mp4") && ((t.audioKbps ?? 0) > 320 || (t.audioBits ?? 0) > 0)) fmt = "alac";
  if (LOSSLESS.has(fmt)) return (t.audioRate ?? 0) > 48000 || (t.audioBits ?? 0) > 16 ? 3000 : 2000;
  return t.audioKbps ?? 0;
}

/** Etiqueta de calidad: FLAC / Hi-Res, o aviso de MP3 de baja calidad. */
export function qualityBadge(t: Track): ReactNode {
  let fmt = (t.format ?? "").toLowerCase();
  // M4A por encima de 320 kbps (o con profundidad de bits) es ALAC: sin pérdida, como FLAC.
  if ((fmt === "m4a" || fmt === "mp4") && ((t.audioKbps ?? 0) > 320 || (t.audioBits ?? 0) > 0)) fmt = "alac";
  const rate = t.audioRate ?? 0;
  const bits = t.audioBits ?? 0;
  const detail = [rate ? `${(rate / 1000).toFixed(rate % 1000 ? 1 : 0)} kHz` : "", bits ? `${bits} bits` : "", t.audioKbps ? `${t.audioKbps} kbps` : ""]
    .filter(Boolean)
    .join(" · ");
  if (LOSSLESS.has(fmt)) {
    const hires = rate > 48000 || bits > 16;
    return (
      <span className={`badge-q ${hires ? "badge-q-hires" : "badge-q-lossless"}`} title={`Sin pérdida${detail ? ` · ${detail}` : ""}`}>
        {fmt.toUpperCase()}
        {hires ? " Hi-Res" : ""}
      </span>
    );
  }
  if (LOSSY.has(fmt)) {
    // Con pérdida: ≤128 kbps mala calidad; 256-320 aceptable; nunca al nivel de FLAC.
    const k = t.audioKbps ?? 0;
    const tier = k === 0 ? "unk" : k <= 128 ? "low" : k < 256 ? "mid" : "ok";
    const text = tier === "low" ? "mala calidad" : tier === "mid" ? "calidad justa" : tier === "ok" ? "aceptable" : "con pérdida";
    const tip =
      tier === "ok"
        ? "Con pérdida: aceptable, pero por debajo de FLAC o Hi-Res"
        : tier === "low"
          ? "Con pérdida y bitrate bajo: mala calidad para emitir"
          : "Con pérdida: mejor sustituir por FLAC si es posible";
    return (
      <span className={`badge-q badge-q-${tier === "low" ? "low" : tier === "ok" ? "ok" : "mid"}`} title={`${tip}${detail ? ` · ${detail}` : ""}`}>
        {fmt.toUpperCase()}
        {k ? ` ${k}` : ""} · {text}
      </span>
    );
  }
  return null;
}
import {
  IconPlus,
  IconX,
  IconPlay,
  IconSearch,
  IconTrash,
  IconImport,
  IconScan,
  IconEdit,
  IconLink,
  IconBolt,
  IconList,
  IconSort,
  IconVideo,
  IconFolder,
  IconMore,
  IconTag,
  IconWave,
  IconSparkles,
  IconNote,
} from "../icons";
import { Help } from "./Help";
import { FilterBar } from "./FilterBar";
import { EMPTY_FILTER, filterCount, matchFilter } from "../trackFilters";
import type { TrackFilter } from "../trackFilters";

type Mode = "blocks" | "music" | "explorer" | "tags" | "history" | "url" | `src:${string}`;
type SortKey = "title" | "artist" | "album" | "genre" | "added" | "duration";
type Sort = { key: SortKey; dir: 1 | -1 };

/** Campos por los que se ordena y cómo se llama cada sentido */
const SORTS: { key: SortKey; label: string; up: string; down: string }[] = [
  { key: "title", label: "Nombre", up: "De la A a la Z", down: "De la Z a la A" },
  { key: "artist", label: "Artista", up: "De la A a la Z", down: "De la Z a la A" },
  { key: "album", label: "Álbum", up: "De la A a la Z", down: "De la Z a la A" },
  { key: "genre", label: "Estilo", up: "De la A a la Z", down: "De la Z a la A" },
  { key: "added", label: "Fecha de alta", up: "Las más antiguas primero", down: "Las más recientes primero" },
  { key: "duration", label: "Duración", up: "Las más cortas primero", down: "Las más largas primero" },
];
const SORT_KEY = "omnicaster.browser.sort";

function readSort(): Sort {
  try {
    const v = JSON.parse(localStorage.getItem(SORT_KEY) ?? "null") as Sort | null;
    if (v && SORTS.some((x) => x.key === v.key)) return { key: v.key, dir: v.dir === -1 ? -1 : 1 };
  } catch {
    /* sin almacenamiento */
  }
  return { key: "title", dir: 1 };
}

/** Fecha de alta en la biblioteca, corta (dd/mm/aa). */
const fmtAdded = (secs: number | undefined) =>
  secs && secs > 86_400 ? new Date(secs * 1000).toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "—";
const NONE = "__none";
/** Selecciones especiales de la vista Etiquetas: energía (0–5) y tipo de medio */
const ENERGY_SEL = "__energy:";
const TYPE_SEL = "__type:";
const ENERGY_LABELS = ["Sin energía", "Muy tranquila", "Suave", "Media", "Animada", "Muy enérgica"];

interface MusicBrowserProps {
  tracks: Track[];
  blocks: Block[];
  history: HistoryEntry[];
  autoBlocks: string[];
  languages: string[];
  ai: AiSettings;
  onToggleAutoBlock: (blockId: string) => void;
  onCreateBlock: (name: string) => Promise<void>;
  onRenameBlock: (id: string, name: string) => Promise<void>;
  /** Tras cambiar algo de una lista (p. ej. su portada) */
  onBlocksChanged?: () => Promise<void>;
  onDeleteBlock: (id: string) => Promise<void>;
  onScan: () => Promise<number>;
  onPickFiles: () => void;
  onAdd: (track: Track) => void;
  onDelete: (track: Track) => void;
  onTrackSaved: () => Promise<void>;
  onEditCuts: (track: Track) => void;
  /** Peticion de edicion de metadatos desde otra zona de la app */
  pendingEdit: { id: string; n: number; ids?: string[] } | null;
  onPendingEditDone: () => void;
  /** Asigna una cancion a una lista (arrastrando desde la lista de emision). */
  onAssignTrackBlock?: (trackId: string, blockId: string) => void;
  /** Cue automático al seleccionar una cancion. */
  onPreviewTrack?: (track: Track) => void;
  /** Bloque sobre el que se estan soltando archivos */
  dropBlockId?: string;
  /** Cue a peticion (menu del Explorador) */
  onPreviewNow?: (track: Track) => void;
  /** Importa archivos del Explorador: a la biblioteca, a una lista o a la lista de emision */
  onImportPaths?: (paths: string[], opts: { blockId?: string; toPlaylist?: boolean }) => void;
  /** Catálogo propio (dirección y token), para la pestaña de fuentes */
  sourceConfig?: SourceConfig;
  showToast: (msg: string) => void;
  /** Orden y grupos de las listas guardados en los ajustes (compartidos entre
   *  equipos). `undefined` = los ajustes aún no han llegado. */
  blockLayout?: BlockLayoutItem[] | null;
  onBlockLayoutChange?: (layout: BlockLayoutItem[]) => void;
}

interface ImportState {
  path: string;
  fileName: string;
  mode: "existing" | "new";
  blockId: string;
  newName: string;
  copy: boolean;
  busy: boolean;
  report: PlaylistImportReport | null;
}

interface CtxMenu {
  track: Track;
  /** Canciones a las que se aplica (varias si había una selección múltiple) */
  ids: string[];
  x: number;
  y: number;
}

type BlockLayoutItem = import("../types").BlockLayoutItem;

const BLOCK_LAYOUT_KEY = "miradio.blocks.layout";
const SIDE_WIDTH_KEY = "miradio.music.sideWidth";

function loadBlockLayout(): BlockLayoutItem[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(BLOCK_LAYOUT_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is BlockLayoutItem => {
      if (!item || typeof item !== "object") return false;
      const entry = item as Partial<BlockLayoutItem>;
      if (entry.kind === "block") return typeof entry.id === "string";
      return (
        entry.kind === "separator" &&
        typeof entry.id === "string" &&
        typeof entry.title === "string"
      );
    });
  } catch {
    return [];
  }
}

function layoutItemKey(item: BlockLayoutItem): string {
  return `${item.kind}:${item.id}`;
}

function loadSideWidth(): number {
  const value = Number(localStorage.getItem(SIDE_WIDTH_KEY));
  return Number.isFinite(value) && value >= 120 ? Math.min(480, value) : 186;
}

const MODES: { id: Mode; label: string }[] = [
  { id: "blocks", label: "Listas" },
  { id: "music", label: "Música" },
  { id: "explorer", label: "Explorador" },
  { id: "tags", label: "Etiquetas" },
  { id: "history", label: "Historial" },
  { id: "url", label: "Enlace directo" },
].filter((m) => !IS_WEB || (m.id !== "explorer" && m.id !== "history" && m.id !== "url")) as { id: Mode; label: string }[];

/** Cuantas canciones ya emitidas se ven a la vez. */
const HISTORY_LIMIT = 25;

function fmtTime(secs: number): string {
  if (!secs || secs <= 0) return "--:--";
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function fileStem(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Cabecera de una lista: portada (propia o la de su primera canción) y cómo cambiarla. */
function ListHeader({
  block,
  fallback,
  count,
  onChanged,
  showToast,
}: {
  block: Block;
  fallback: string;
  count: number;
  onChanged: () => void;
  showToast: (m: string) => void;
}) {
  const [busy, setBusy] = useState<"" | "upload" | "ai">("");
  const own = !!block.cover;
  const src = block.cover || fallback;
  const run = async (kind: "upload" | "ai" | "clear") => {
    try {
      if (kind === "upload") {
        const file = await pickImageFile(`Portada de «${block.name}»`, ["jpg", "jpeg", "png", "webp"]);
        if (!file) return;
        setBusy("upload");
        await blockSetCover(block.id, file);
      } else if (kind === "ai") {
        setBusy("ai");
        await blockCoverAi(block.id);
        showToast(`Portada generada para «${block.name}»`);
      } else {
        await blockSetCover(block.id, null);
      }
      onChanged();
    } catch (e) {
      showToast(String(e));
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="list-head">
      <span className="list-cover" title={own ? "Portada de la lista" : src ? "Sin portada propia: se usa la carátula de la primera canción" : "Sin portada"}>
        {src ? <img src={coverSrc(src)} alt="" draggable={false} /> : busy !== "ai" && <span>{block.name.slice(0, 2).toUpperCase()}</span>}
        {busy === "ai" && <span className="list-cover-busy">Generando…</span>}
      </span>
      <div className="list-head-info">
        <strong title={block.name}>{block.name}</strong>
        <span>
          {count === 1 ? "1 canción" : `${count} canciones`}
          {!own && src ? " · portada de la primera canción" : ""}
        </span>
        <div className="list-head-acts">
          <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void run("upload")}>
            {own ? "Cambiar portada…" : "Subir portada…"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!!busy}
            onClick={() => void run("ai")}
            title="La genera la IA de la nube a partir del nombre y el contenido de la lista; llega también a OmniCaster Music"
          >
            {busy === "ai" ? "Generando…" : own ? "Regenerar con IA" : "Generar con IA"}
          </button>
          {own && (
            <button type="button" className="btn btn-sm btn-ghost" disabled={!!busy} onClick={() => void run("clear")}>
              Quitar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** ISRC válido: 2 letras, 3 alfanuméricos y 7 cifras (los guiones no cuentan). */

function MusicBrowserBase({
  tracks,
  blocks,
  history,
  autoBlocks,
  languages,
  ai,
  onToggleAutoBlock,
  onCreateBlock,
  onRenameBlock,
  onBlocksChanged,
  onDeleteBlock,
  onScan,
  onPickFiles,
  onAdd,
  onDelete,
  onTrackSaved,
  onEditCuts,
  pendingEdit,
  onPendingEditDone,
  onAssignTrackBlock,
  onPreviewTrack,
  dropBlockId = "",
  onPreviewNow,
  onImportPaths,
  sourceConfig,
  showToast,
  blockLayout: sharedLayout,
  onBlockLayoutChange,
}: MusicBrowserProps) {
  // Lo primero que se ve al abrir: las listas.
  const [mode, setMode] = useState<Mode>("blocks");
  const sources = IS_WEB || !sourceConfig ? [] : SOURCES.filter((s) => s.ready(sourceConfig));
  const source = sources.find((s) => mode === `src:${s.id}`);
  if (mode.startsWith("src:") && !source) setMode("blocks");
  // Musica: de donde se viene (para «volver»)
  const [musicBack, setMusicBack] = useState<string[]>([]);
  const [selection, setSelection] = useState("");
  const [query, setQuery] = useState("");
  /** Filtro discreto del operario: idioma y energía */
  const [qfilter, setQfilter] = useState<TrackFilter>(EMPTY_FILTER);
  const [sort, setSort] = useState<Sort>(readSort);
  const [show, setShow] = useShowPrefs();
  const [selectedId, setSelectedId] = useState("");
  const [ctx, setCtx] = useState<CtxMenu | null>(null);
  /** Selección múltiple (Ctrl+clic, Mayús+clic, Ctrl+A) */
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const anchorRef = useRef("");
  const [confirmDel, setConfirmDel] = useState(false);
  const [edit, setEdit] = useState<{ id: string; navIds: string[]; n: number } | null>(null);
  const [propsId, setPropsId] = useState("");
  const [propsNav, setPropsNav] = useState<string[]>([]);
  const [imp, setImp] = useState<ImportState | null>(null);
  const [newBlock, setNewBlock] = useState("");
  // Alta de listas y grupos: un boton discreto con menu y un campo al elegir.
  const [addMenu, setAddMenu] = useState(false);
  const [adding, setAdding] = useState<"" | "block" | "sep">("");
  const [renamingId, setRenamingId] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [scanning, setScanning] = useState(false);
  const [sideWidth, setSideWidth] = useState(loadSideWidth);
  const resizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const [blockLayout, setBlockLayout] = useState<BlockLayoutItem[]>(loadBlockLayout);
  const [newSeparator, setNewSeparator] = useState("");
  const [renamingSeparator, setRenamingSeparator] = useState("");
  const [separatorValue, setSeparatorValue] = useState("");
  const [visibleCount, setVisibleCount] = useState(250);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setVisibleCount(250);
  }, [mode, selection, query, sort.key, sort.dir, tracks.length]);

  // El analizador de IA vive en su ventana aparte: cuando acepta cambios
  // avisa por aqui y la biblioteca se refresca sin recargar nada mas.
  const savedRef = useRef(onTrackSaved);
  useEffect(() => {
    savedRef.current = onTrackSaved;
  }, [onTrackSaved]);
  useEffect(() => {
    const un = listen("ai://saved", () => {
      void savedRef.current();
    });
    return () => {
      void un.then((f) => f()).catch(() => undefined);
    };
  }, []);

  const blockNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of blocks) m.set(b.id, b.name);
    return m;
  }, [blocks]);

  // El orden y los grupos viven en los ajustes (se sincronizan con la nube y
  // los demás equipos). Antes solo se guardaban en este equipo: si los ajustes
  // aún no tienen nada, se sube lo que hubiera aquí.
  const layoutJson = JSON.stringify(blockLayout);
  const sharedJson = sharedLayout ? JSON.stringify(sharedLayout) : "";
  const lastShared = useRef("");
  useEffect(() => {
    if (sharedLayout === undefined) return; // ajustes sin cargar
    if (sharedJson && sharedJson !== lastShared.current) {
      // Llega de fuera (otro equipo, la nube): manda.
      lastShared.current = sharedJson;
      if (sharedJson !== layoutJson) setBlockLayout(sharedLayout as BlockLayoutItem[]);
      return;
    }
    if (blocks.length === 0 || layoutJson === sharedJson) return;
    lastShared.current = layoutJson;
    onBlockLayoutChange?.(blockLayout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedJson, layoutJson, blocks.length]);
  useEffect(() => {
    try {
      localStorage.setItem(BLOCK_LAYOUT_KEY, layoutJson);
    } catch {
      /* sin almacenamiento */
    }
  }, [layoutJson]);

  // Mantiene el orden guardado y descarta listas que ya no existen. Al abrir
  // la app las listas aun no han llegado (lista vacia): entonces no se toca
  // nada, o se perderia el orden guardado.
  useEffect(() => {
    if (blocks.length === 0) return;
    setBlockLayout((prev) => {
      const valid = new Set(blocks.map((block) => block.id));
      const seen = new Set<string>();
      const next: BlockLayoutItem[] = [];
      for (const item of prev) {
        if (item.kind === "separator") {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          next.push(item);
        } else if (valid.has(item.id) && !seen.has(`block:${item.id}`)) {
          seen.add(`block:${item.id}`);
          next.push(item);
        }
      }
      for (const block of blocks) {
        if (!seen.has(`block:${block.id}`)) next.push({ kind: "block", id: block.id });
      }
      if (JSON.stringify(next) === JSON.stringify(prev)) return prev;
      return next;
    });
  }, [blocks]);

  const blockItems = useMemo(() => {
    const valid = new Set(blocks.map((block) => block.id));
    const seen = new Set<string>();
    const items: BlockLayoutItem[] = [];
    for (const item of blockLayout) {
      if (item.kind === "separator") {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      } else if (valid.has(item.id) && !seen.has(`block:${item.id}`)) {
        seen.add(`block:${item.id}`);
        items.push(item);
      }
    }
    for (const block of blocks) {
      if (!seen.has(`block:${block.id}`)) items.push({ kind: "block", id: block.id });
    }
    return items;
  }, [blockLayout, blocks]);

  const addSeparator = () => {
    const title = newSeparator.trim();
    if (!title) return;
    setBlockLayout([
      ...blockItems,
      { kind: "separator", id: `sep${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, title },
    ]);
    setNewSeparator("");
  };

  const commitSeparatorRename = () => {
    const id = renamingSeparator;
    const title = separatorValue.trim();
    setRenamingSeparator("");
    if (!id || !title) return;
    setBlockLayout((prev) =>
      prev.map((item) => (item.kind === "separator" && item.id === id ? { ...item, title } : item)),
    );
  };

  const removeSeparator = (id: string) => {
    setBlockLayout(blockItems.filter((item) => !(item.kind === "separator" && item.id === id)));
  };

  // Los separadores son contenedores: al mover uno se lleva sus bloques
  // (hasta el separador siguiente) y solo cae en el borde de otro grupo.
  const moveBlockItem = (fromKey: string, toKey: string, after = false) => {
    if (!fromKey || !toKey || fromKey === toKey) return;
    const items = blockItems;
    const from = items.findIndex((item) => layoutItemKey(item) === fromKey);
    if (from < 0) return;
    if (toKey === "__end__") {
      // Al final de la lista (con su grupo si es un separador).
      let end = from + 1;
      if (items[from].kind === "separator") while (end < items.length && items[end].kind !== "separator") end += 1;
      setBlockLayout([...items.slice(0, from), ...items.slice(end), ...items.slice(from, end)]);
      return;
    }
    const to = items.findIndex((item) => layoutItemKey(item) === toKey);
    if (to < 0) return;
    const isSep = (i: number) => items[i]?.kind === "separator";
    // Grupo de un indice: desde su separador (o el principio) hasta el siguiente.
    const groupOf = (i: number) => {
      let start = i;
      while (start > 0 && !isSep(start)) start -= 1;
      if (!isSep(start)) start = 0;
      let end = isSep(i) ? i + 1 : i;
      while (end < items.length && !isSep(end)) end += 1;
      return { start, end };
    };
    let moved: typeof items;
    let insertAt: number;
    if (isSep(from)) {
      const g = groupOf(from);
      const tg = groupOf(to);
      if (to >= g.start && to < g.end) return; // dentro de si mismo
      moved = items.slice(g.start, g.end);
      insertAt = after ? tg.end : tg.start;
      const rest = [...items.slice(0, g.start), ...items.slice(g.end)];
      if (insertAt > g.start) insertAt -= g.end - g.start;
      rest.splice(insertAt, 0, ...moved);
      setBlockLayout(rest);
      return;
    }
    moved = [items[from]];
    insertAt = after ? to + 1 : to;
    const rest = items.filter((_, i) => i !== from);
    if (insertAt > from) insertAt -= 1;
    rest.splice(insertAt, 0, ...moved);
    setBlockLayout(rest);
  };

  // Bloque cuya lista se esta viendo: soltar canciones en ella las suma a la lista.
  const listBlockId = mode === "blocks" && selection && selection !== NONE ? selection : "";
  const listBlock = listBlockId ? blocks.find((b) => b.id === listBlockId) : undefined;

  // Soltar sobre la lista de bloques (con el puntero; ver dnd.ts).
  const dropRef = useRef({ moveBlockItem, onAssignTrackBlock, onImportPaths });
  dropRef.current = { moveBlockItem, onAssignTrackBlock, onImportPaths };
  useEffect(() => {
    const offBlock = registerDropZone("block", {
      accepts: (p, el) =>
        p.kind === "track" || p.kind === "row" || p.kind === "files" || (p.kind === "blockItem" && !!p.blockId && p.key !== el.dataset.key),
      drop: (p, el, pos) => {
        const blockId = el.dataset.blockId ?? "";
        if (p.kind === "track" || p.kind === "row") dropRef.current.onAssignTrackBlock?.(p.trackId, blockId);
        else if (p.kind === "files") dropRef.current.onImportPaths?.(p.paths, { blockId });
        else if (p.kind === "blockItem") dropRef.current.moveBlockItem(p.key, el.dataset.key ?? "", pos.after);
      },
    });
    const offList = registerDropZone("block-list", {
      accepts: (p) => p.kind === "track" || p.kind === "row" || p.kind === "files",
      drop: (p, el) => {
        const blockId = el.dataset.blockId ?? "";
        if ((p.kind === "track" || p.kind === "row") && blockId) dropRef.current.onAssignTrackBlock?.(p.trackId, blockId);
        else if (p.kind === "files" && blockId) dropRef.current.onImportPaths?.(p.paths, { blockId });
      },
    });
    const offSep = registerDropZone("block-sep", {
      accepts: (p, el) => p.kind === "blockItem" && p.key !== el.dataset.key,
      drop: (p, el, pos) => {
        // Un grupo cae siempre delante del separador sobre el que se suelta.
        if (p.kind === "blockItem") dropRef.current.moveBlockItem(p.key, el.dataset.key ?? "", p.blockId ? pos.after : false);
      },
    });
    const offEnd = registerDropZone("block-end", {
      accepts: (p) => p.kind === "blockItem",
      drop: (p) => {
        if (p.kind === "blockItem") dropRef.current.moveBlockItem(p.key, "__end__");
      },
    });
    return () => {
      offBlock();
      offList();
      offSep();
      offEnd();
    };
  }, []);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    resizeRef.current = { startX: e.clientX, startWidth: sideWidth };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const resizeTo = (startX: number, startWidth: number, clientX: number) =>
    Math.max(120, Math.min(480, startWidth + clientX - startX));
  const moveResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = resizeRef.current;
    if (!state) return;
    setSideWidth(resizeTo(state.startX, state.startWidth, e.clientX));
  };
  const finishResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = resizeRef.current;
    if (!state) return;
    const width = resizeTo(state.startX, state.startWidth, e.clientX);
    resizeRef.current = null;
    setSideWidth(width);
    try {
      localStorage.setItem(SIDE_WIDTH_KEY, String(width));
    } catch {
      /* sin almacenamiento */
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  // La vista Música solo enseña música (no jingles, programas, podcasts ni cuñas).
  const MEDIA_TYPES = useMediaTypes();
  const musicTracks = useMemo(() => tracks.filter((t) => inMusic(t.mediaType)), [tracks, MEDIA_TYPES]);

  const artists = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tracks) {
      const a = t.artist.trim() || "Artista desconocido";
      m.set(a, (m.get(a) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], "es"));
  }, [tracks]);

  const tags = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tracks) {
      for (const tag of t.tags) m.set(tag, (m.get(tag) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], "es"));
  }, [tracks]);

  const blockCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tracks) {
      for (const b of t.blocks) m.set(b, (m.get(b) ?? 0) + 1);
    }
    return m;
  }, [tracks]);
  /** Carátula de la primera canción de cada lista (si la lista no tiene portada) */
  const blockFirstCover = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of tracks) {
      if (!t.cover) continue;
      for (const b of t.blocks) if (!m.has(b)) m.set(b, t.cover);
    }
    return m;
  }, [tracks]);


  const noTagCount = useMemo(() => tracks.filter((t) => t.tags.length === 0).length, [tracks]);
  // Energía (metadatos IA) de la música, para revisar a mano: [0 = sin energía, 1…5]
  const energyCounts = useMemo(() => {
    const c = [0, 0, 0, 0, 0, 0];
    for (const t of tracks) if (wantsEnergy(t.mediaType) && !t.disabled) c[Math.max(0, Math.min(5, t.energy ?? 0))]++;
    return c;
  }, [tracks, MEDIA_TYPES]);
  const typeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tracks) if (t.mediaType) m.set(t.mediaType, (m.get(t.mediaType) ?? 0) + 1);
    return m;
  }, [tracks]);

  // Canciones ya emitidas, de la mas reciente a la mas antigua.
  const playedTracks = useMemo(() => {
    if (history.length === 0) return [];
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const seen = new Set<string>();
    const out: { track: Track; playedAt: number }[] = [];
    for (const entry of history) {
      if (seen.has(entry.trackId)) continue;
      seen.add(entry.trackId);
      const track = byId.get(entry.trackId);
      if (!track) continue;
      out.push({ track, playedAt: entry.playedAt });
      if (out.length >= HISTORY_LIMIT) break;
    }
    return out;
  }, [history, tracks]);

  const filtered = useMemo(() => {
    let list = mode === "music" ? musicTracks : tracks;
    if (selection) {
      if (mode === "music") {
        list = list.filter((t) => matchesSel(t, selection));
      } else if (mode === "blocks") {
        list =
          selection === NONE
            ? list.filter((t) => t.blocks.length === 0)
            : list.filter((t) => t.blocks.includes(selection));
      } else if (mode === "tags") {
        if (selection.startsWith(ENERGY_SEL)) {
          const lvl = Number(selection.slice(ENERGY_SEL.length));
          list = list.filter((t) => wantsEnergy(t.mediaType) && !t.disabled && (t.energy ?? 0) === lvl);
        } else if (selection.startsWith(TYPE_SEL)) {
          const ty = selection.slice(TYPE_SEL.length);
          list = list.filter((t) => (t.mediaType ?? "") === ty);
        } else {
          list =
            selection === NONE
              ? list.filter((t) => t.tags.length === 0)
              : list.filter((t) => t.tags.includes(selection));
        }
      }
    }

    if (filterCount(qfilter)) list = list.filter((t) => matchFilter(t, qfilter));

    const q = fold(query.trim());
    if (q) {
      list = list.filter((t) =>
        fold([t.title, t.artist, t.album, t.genre, t.year, ...t.tags, t.originalName].join("\u0002")).includes(q),
      );
    }

    const dir = sort.dir;
    return [...list].sort((a, b) => {
      let d = 0;
      // Por fecha de alta: las que no tienen fecha, siempre al final.
      if (sort.key === "added") {
        const x = a.addedAt ?? 0;
        const y = b.addedAt ?? 0;
        if (!x !== !y) return x ? -1 : 1;
        d = x - y;
      } else if (sort.key === "duration") d = a.durationSecs - b.durationSecs;
      else if (sort.key === "album") d = a.album.localeCompare(b.album, "es");
      else if (sort.key === "artist") d = a.artist.localeCompare(b.artist, "es") || a.title.localeCompare(b.title, "es");
      else if (sort.key === "genre") d = a.genre.localeCompare(b.genre, "es");
      else d = a.title.localeCompare(b.title, "es");
      if (d === 0) d = a.artist.localeCompare(b.artist, "es");
      return d * dir;
    });
  }, [tracks, musicTracks, mode, selection, query, sort, qfilter]);

  // Coloca la seleccion en disco y abre (o trae al frente) su ventana. El
  // analisis trabaja ahi: si se minimiza, sigue en segundo plano.
  const openAnalyzer = useCallback(async () => {
    try {
      await aiWindowPayloadSet({ tracks: filtered, ai });
      await openAiWindow();
    } catch (e) {
      showToast(String(e));
    }
  }, [filtered, ai, showToast]);

  const changeMode = (m: Mode) => {
    setMode(m);
    setSelection("");
    setMusicBack([]);
    setCtx(null);
  };

  // Musica: entrar en un artista/album/estilo y volver.
  const openMusic = (next: string) => {
    setMusicBack((b) => [...b, selection]);
    setSelection(next);
  };
  const musicGoBack = () => {
    setMusicBack((b) => {
      const copy = b.slice();
      const prev = copy.pop() ?? "";
      setSelection(prev);
      return copy;
    });
  };

  const changeSort = (v: Sort) => {
    setSort(v);
    try {
      localStorage.setItem(SORT_KEY, JSON.stringify(v));
    } catch {
      /* sin almacenamiento */
    }
  };
  // El historial va por hora de emisión y las demás pestañas no tienen esta lista
  const sortable = !source && mode !== "url" && mode !== "explorer" && mode !== "history" && !(mode === "music" && !selection);

  const closeCtx = useCallback(() => setCtx(null), []);

  // Al cambiar de vista se olvida la selección múltiple.
  useEffect(() => {
    setPicked(new Set());
  }, [mode, selection]);

  // Ctrl+A: seleccionar todas las de la vista; Esc: quitar la selección.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (edit || ctx || propsId) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && mode !== "explorer" && mode !== "url" && !mode.startsWith("src:")) {
        e.preventDefault();
        const list = mode === "history" ? playedTracks.map((p) => p.track) : filtered;
        setPicked(new Set(list.map((t) => t.id)));
      } else if (e.key === "Escape" && picked.size > 0) {
        setPicked(new Set());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (!ctx) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtx(null);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", closeCtx);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", closeCtx);
    };
  }, [ctx, closeCtx]);

  const openCtx = (track: Track, x: number, y: number) => {
    // Con varias seleccionadas (y pinchando en una de ellas), el menú vale para todas.
    const many = picked.has(track.id) && picked.size > 1;
    const order = (mode === "history" ? playedTracks.map((p) => p.track) : filtered).map((t) => t.id);
    const ids = many ? order.filter((id) => picked.has(id)) : [track.id];
    if (!many) {
      setPicked(new Set([track.id]));
      anchorRef.current = track.id;
    }
    setConfirmDel(false);
    setCtx({
      track,
      ids: ids.length ? ids : [track.id],
      x,
      y,
    });
    setSelectedId(track.id);
  };

  // Lista desde la que se abre una canción: la de la biblioteca que se ve.
  const navFor = (id: string): string[] => {
    const ids = filtered.map((x) => x.id);
    return ids.includes(id) ? ids : [id];
  };
  // Edicion de metadatos solicitada desde la lista de emision.
  useEffect(() => {
    if (!pendingEdit) return;
    const t = tracks.find((x) => x.id === pendingEdit.id);
    if (t) {
      setEdit({ id: t.id, navIds: pendingEdit.ids && pendingEdit.ids.includes(t.id) ? pendingEdit.ids : navFor(t.id), n: Date.now() });
    }
    onPendingEditDone();
  }, [pendingEdit, tracks, onPendingEditDone]);

  const openEditor = (t: Track, navIds?: string[]) => {
    setEdit({ id: t.id, navIds: navIds ?? navFor(t.id), n: Date.now() });
  };

  const doRelink = async (id: string) => {
    const path = await pickSingleAudioFile();
    if (!path) return;
    try {
      await relinkTrack(id, path);
      await onTrackSaved();
      showToast("Canción relinkada a un nuevo archivo");
    } catch (e) {
      showToast(`No se pudo reubicar: ${String(e)}`);
    }
  };

  const openProperties = (t: Track) => {
    setPropsNav(navFor(t.id));
    setPropsId(t.id);
  };

  const toggleCtxBlock = async (blockId: string) => {
    const track = ctx?.track;
    if (!track) return;
    if (ctx.ids.length > 1) {
      // Varias: si ya están todas, se quitan; si no, se añaden a todas.
      const all = ctx.ids.every((id) => tracks.find((t) => t.id === id)?.blocks.includes(blockId));
      try {
        await tracksBulk(ctx.ids, all ? { removeBlock: blockId } : { addBlock: blockId });
        await onTrackSaved();
        setCtx(null);
      } catch (error) {
        showToast(`No se pudo cambiar la lista: ${String(error)}`);
      }
      return;
    }
    const next = track.blocks.includes(blockId)
      ? track.blocks.filter((id) => id !== blockId)
      : [...track.blocks, blockId];
    try {
      await setTrackBlocks(track.id, next);
      await onTrackSaved();
      setCtx(null);
    } catch (error) {
      showToast(`No se pudo cambiar la lista: ${String(error)}`);
    }
  };

  const setCtxMediaType = async (mediaType: MediaType) => {
    if (!ctx) return;
    try {
      await tracksBulk(ctx.ids, { mediaType });
      await onTrackSaved();
      setCtx(null);
    } catch (error) {
      showToast(`No se pudo cambiar el tipo: ${String(error)}`);
    }
  };

  const [scanInfo, setScanInfo] = useState("");
  const doScanFolder = async () => {
    const dir = await pickScanFolder().catch(() => null);
    if (!dir) return;
    setScanning(true);
    setScanInfo("Buscando archivos…");
    const off = listen<{ phase: string; done: number; total: number }>("library://scan", (e) => {
      const p = e.payload;
      setScanInfo(p.phase === "list" ? "Buscando archivos…" : `Leyendo ${p.done} de ${p.total}…`);
    });
    try {
      const n = await scanFolder(dir);
      if (n > 0) await onTrackSaved();
      showToast(
        n === 0
          ? "No había canciones nuevas en esa carpeta"
          : n === 1
            ? "1 canción añadida al catálogo"
            : `${n} canciones añadidas al catálogo`,
      );
    } catch (e) {
      showToast(`No se pudo escanear: ${String(e)}`);
    } finally {
      void off.then((fn) => fn());
      setScanInfo("");
      setScanning(false);
    }
  };

  const doScan = async () => {
    setScanning(true);
    try {
      const n = await onScan();
      if (n === 0) {
        showToast("La carpeta de música ya está completamente catalogada");
      } else {
        await onTrackSaved();
        showToast(
          n === 1
            ? "1 canción catalogada en la carpeta de música"
            : `${n} canciones catalogadas en la carpeta de música`,
        );
      }
    } catch (e) {
      showToast(`No se pudo escanear: ${String(e)}`);
    } finally {
      setScanning(false);
    }
  };

  const openPlaylistImport = async () => {
    try {
      const path = await pickPlaylistFile();
      if (!path) return;
      const fileName = baseName(path);
      const preferred = mode === "blocks" && selection && selection !== NONE ? selection : "";
      const existing = blocks.some((b) => b.id === preferred) ? preferred : blocks[0]?.id ?? "";
      setImp({
        path,
        fileName,
        mode: existing ? "existing" : "new",
        blockId: existing,
        newName: fileStem(fileName),
        copy: false,
        busy: false,
        report: null,
      });
    } catch (e) {
      showToast(`No se pudo abrir la lista: ${String(e)}`);
    }
  };

  const submitImport = async () => {
    if (!imp || imp.busy) return;
    setImp({ ...imp, busy: true });
    try {
      const res = await importPlaylist(
        imp.path,
        imp.mode === "existing" ? imp.blockId || null : null,
        imp.mode === "new" ? imp.newName.trim() || null : null,
        imp.copy,
      );
      await onTrackSaved();
      setMode("blocks");
      setSelection(res.blockId);
      setImp((s) => (s ? { ...s, busy: false, report: res } : s));
      showToast(`«${res.blockName}»: ${res.added + res.matched} canciones en la lista`);
    } catch (e) {
      showToast(`No se pudo importar la lista: ${String(e)}`);
      setImp((s) => (s ? { ...s, busy: false } : s));
    }
  };

  const tryCreateBlock = async () => {
    const name = newBlock.trim();
    if (!name) return;
    try {
      await onCreateBlock(name);
      setNewBlock("");
    } catch (e) {
      showToast(String(e));
    }
  };

  const submitRename = async () => {
    const id = renamingId;
    const name = renameValue.trim();
    setRenamingId("");
    if (!id || !name) return;
    try {
      await onRenameBlock(id, name);
    } catch (e) {
      showToast(String(e));
    }
  };

  const tryDeleteBlock = async (b: Block) => {
    try {
      await onDeleteBlock(b.id);
      if (selection === b.id) setSelection("");
    } catch (e) {
      showToast(String(e));
    }
  };

  const selectionLabel = (() => {
    if (!selection) return "Toda la música";
    if (mode === "blocks") return selection === NONE ? "Sin lista" : blockNames.get(selection) ?? "Lista";
    if (mode === "tags") {
      if (selection.startsWith(ENERGY_SEL)) {
        const lvl = Number(selection.slice(ENERGY_SEL.length));
        return lvl === 0 ? "Sin energía" : `Energía ${ENERGY_LABELS[lvl]}`;
      }
      if (selection.startsWith(TYPE_SEL)) return mediaTypeLabel(selection.slice(TYPE_SEL.length));
      return selection === NONE ? "Sin etiquetas" : selection;
    }
    if (mode === "history") return "Últimas canciones emitidas";
    return selection;
  })();


  // Fila de cancion (biblioteca o historial): misma interaccion en ambas listas.
  const rowFor = (t: Track, last?: ReactNode, list: Track[] = filtered) => (
    <div
                  key={t.id}
                  className={`brow ${selectedId === t.id || picked.has(t.id) ? "brow-on" : ""} ${t.missing ? "brow-missing" : ""}`}
                  role="listitem"
                  onPointerDown={(e) => beginDrag(e, { kind: "track", trackId: t.id, label: `${t.title}${t.artist ? ` — ${t.artist}` : ""}` })}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (e.ctrlKey || e.metaKey) {
                      // Ctrl+clic: añadir o quitar de la selección
                      setPicked((p) => {
                        const n = new Set(p.size ? p : selectedId ? [selectedId] : []);
                        if (n.has(t.id)) n.delete(t.id);
                        else n.add(t.id);
                        return n;
                      });
                      anchorRef.current = t.id;
                      setSelectedId(t.id);
                      return;
                    }
                    if (e.shiftKey && anchorRef.current) {
                      // Mayús+clic: todo lo que hay entre la anterior y esta
                      const ids = list.map((x) => x.id);
                      const a = ids.indexOf(anchorRef.current);
                      const b = ids.indexOf(t.id);
                      if (a >= 0 && b >= 0) {
                        setPicked(new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1)));
                        setSelectedId(t.id);
                        return;
                      }
                    }
                    setPicked(new Set([t.id]));
                    anchorRef.current = t.id;
                    setSelectedId(t.id);
                    onPreviewTrack?.(t);
                  }}
                  onDoubleClick={() => onAdd(t)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openCtx(t, e.clientX, e.clientY);
                  }}
                  title={`${t.title} — ${t.artist}`}
                >
                  <span className="brow-cover" role={isVideoFile(t.file) ? "img" : undefined} aria-label={isVideoFile(t.file) ? "Tiene vídeo" : undefined} aria-hidden={!isVideoFile(t.file)}>
                    {t.cover ? <img src={coverSrc(t.cover)} alt="" loading="lazy" draggable={false} /> : <IconNote size={13} />}
                    {isVideoFile(t.file) && (
                      <span className="brow-video" title="Tiene vídeo">
                        <IconVideo size={11} />
                      </span>
                    )}
                  </span>
                  <div className="bcell bcol-name">
                    <span className="brow-title">
                      {t.title}
                      {show.language && t.language && (
                        <span className="lang-flag" title={languageName(t.language)}>
                          {languageFlag(t.language)}
                        </span>
                      )}
                      {show.quality && qualityBadge(t)}
                      {show.type && t.mediaType && <span className="badge-type">{mediaTypeLabel(t.mediaType)}</span>}
                      {t.missing &&
                        (t.file.trim() ? (
                          <span className="badge-missing" title={`No está en este equipo: ${t.file}. Usa «Reubicar archivo» si lo moviste.`}>
                            sin archivo
                          </span>
                        ) : (
                          <span
                            className="badge-missing badge-pending"
                            title="Llegó de otro equipo sin audio: aparecerá cuando ese equipo termine de subirlo a la nube (déjalo encendido con OmniCaster abierto)."
                          >
                            audio pendiente
                          </span>
                        ))}
                      {t.disabled && <span className="badge-missing">desactivada</span>}
                    </span>
                    <span className="brow-sub">
                      {show.energy && (t.energy ?? 0) > 0 && (
                        <span className="energy-dots brow-energy" title={`Energía ${t.energy} de 5`}>
                          {"●".repeat(t.energy!)}
                          <span className="off">{"●".repeat(5 - t.energy!)}</span>
                        </span>
                      )}
                      {t.artist}
                      {show.genre && t.genre && <span className="brow-extra"> · {t.genre}</span>}
                      {show.year && t.year ? <span className="brow-extra"> · {t.year}</span> : null}
                      {show.tags && t.tags.length > 0 && <span className="brow-extra"> · {t.tags.join(", ")}</span>}
                    </span>
                  </div>
                  <span className="bcell bcol-album" title={t.album}>{t.album || "—"}</span>
                  <span className="bcell bcol-added">{fmtAdded(t.addedAt)}</span>
                  {last ?? <span className="bcell bcol-dur">{fmtTime(t.durationSecs)}</span>}
                  <div className="brow-acts">
                    <button
                      aria-label="Añadir a la lista"
                      type="button"
                      className="act-btn"
                      title="Añadir a la lista"
                      onClick={(e) => {
                        e.stopPropagation();
                        onAdd(t);
                      }}
                    >
                      <IconPlus size={14} />
                    </button>
                    <button
                      aria-label="Más acciones"
                      type="button"
                      className="act-btn"
                      title="Más acciones"
                      onClick={(e) => {
                        e.stopPropagation();
                        const r = e.currentTarget.getBoundingClientRect();
                        openCtx(t, r.right - 210, r.bottom + 4);
                      }}
                    >
                      <IconMore size={14} />
                    </button>
                  </div>
                </div>
  );

  return (
    <section className="panel browser-panel" aria-label="Música" data-file-drop="library">
      <div className="panel-head">
        <h2>Música</h2>
        <span className="panel-count">
          {tracks.length} canciones · {artists.length} artistas · {blocks.length} listas
        </span>
      </div>

      <div className="browser-tabs" role="tablist" aria-label="Modo de navegación">
        {[...MODES, ...sources.map((s) => ({ id: `src:${s.id}` as Mode, label: s.label }))].map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={mode === m.id}
            className={`browser-tab ${mode === m.id ? "browser-tab-on" : ""}`}
            onClick={() => changeMode(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="browser-toolbar">
        <div className="search-box">
          <IconSearch size={14} />
          <input
            aria-label="Buscar en la biblioteca"
            ref={searchRef}
            type="search"
            placeholder="Buscar en la biblioteca…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <FilterBar tracks={tracks} filter={qfilter} onChange={setQfilter} simple />
        {sortable && <SortPicker sort={sort} onChange={changeSort} />}
        <ShowPicker show={show} onChange={setShow} />
        <button
          type="button"
          className="btn btn-sm icon-only"
          onClick={onPickFiles}
          title="Importar archivos de audio o vídeo"
          aria-label="Importar archivos de audio o vídeo"
        >
          <IconImport size={14} />
        </button>
        {!IS_WEB && (
        <button
          type="button"
          className="btn btn-sm icon-only"
          onClick={() => void doScan()}
          disabled={scanning}
          title="Catalogar los archivos de la carpeta de música"
          aria-label="Catalogar los archivos de la carpeta de música"
        >
          <IconScan size={14} />
        </button>
        )}
        {!IS_WEB && (
        <button
          type="button"
          className="btn btn-sm icon-only"
          onClick={() => void doScanFolder()}
          disabled={scanning}
          title={
            scanInfo ||
            "Elegir una carpeta o un disco duro y añadir sus canciones (con subcarpetas) al catálogo general, sin copiarlas ni meterlas en listas"
          }
          aria-label="Escanear una carpeta o un disco duro"
        >
          <IconFolder size={14} />
        </button>
        )}
        {!IS_WEB && (
        <button
          type="button"
          className="btn btn-sm icon-only"
          onClick={() => void openPlaylistImport()}
          title="Importar un archivo .m3u/.m3u8 a una lista"
          aria-label="Importar M3U a una lista"
        >
          <IconList size={14} />
        </button>
        )}
        {!IS_WEB && (
        <button
          type="button"
          className="btn btn-sm icon-only"
          onClick={() => void openAnalyzer()}
          title="Completar metadatos con IA"
          aria-label="Completar metadatos con IA"
        >
          <IconSparkles size={14} />
        </button>
        )}
      </div>

      {source && sourceConfig ? (
        <div className="browser-body browser-body-full">
          <SourcePanel key={source.id} source={source} config={sourceConfig} tracks={tracks} blocks={blocks} query={query} onAdded={onTrackSaved} />
        </div>
      ) : mode === "url" ? (
        <div className="browser-body browser-body-full">
          <UrlImport tracks={tracks} blocks={blocks} onAdded={onTrackSaved} />
        </div>
      ) : mode === "explorer" ? (
        <div className="browser-body browser-body-full">
          <ExplorerView
            tracks={tracks}
            blocks={blocks}
            query={query}
            onPreview={onPreviewTrack}
            onPreviewNow={onPreviewNow}
            onAddToPlaylist={(paths) => onImportPaths?.(paths, { toPlaylist: true })}
            onImport={(paths, blockId) => onImportPaths?.(paths, { blockId })}
            showToast={showToast}
          />
        </div>
      ) : mode === "music" && !selection ? (
        <div className="browser-body browser-body-full">
          <MusicGallery tracks={musicTracks} query={query} onOpen={openMusic} />
        </div>
      ) : (
      <div
        className="browser-body"
        style={{ gridTemplateColumns: mode === "music" ? "minmax(0, 1fr)" : `${sideWidth}px 6px minmax(0, 1fr)` }}
      >
        {mode !== "music" && (
        <>
        <aside
          className={`browser-side ${dropBlockId ? "browser-side-drop" : ""}`}
          aria-label="Filtros"
        >
          {mode === "blocks" && (
            <>
              <button
                type="button"
                className={`nav-item nav-item-all ${selection === "" ? "nav-item-on" : ""}`}
                onClick={() => setSelection("")}
              >
                <span className="nav-name">Toda la biblioteca</span>
                <span className="nav-count">{tracks.length}</span>
              </button>
              {blockItems.map((item) => {
                const key = layoutItemKey(item);
                if (item.kind === "separator") {
                  return (
                    <div
                      key={key}
                      className="block-sep"
                      data-drop-zone="block-sep"
                      data-key={key}
                      onPointerDown={(e) => {
                        if (renamingSeparator === item.id) return;
                        beginDrag(e, { kind: "blockItem", key, blockId: "", label: item.title || "Separador" });
                      }}
                    >
                      <span className="block-sep-grip" aria-hidden="true">
                        ⋮⋮
                      </span>
                      {renamingSeparator === item.id ? (
                        <input
                          aria-label="Nombre del grupo"
                          className="block-sep-input"
                          value={separatorValue}
                          autoFocus
                          onChange={(e) => setSeparatorValue(e.target.value)}
                          onBlur={commitSeparatorRename}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitSeparatorRename();
                            if (e.key === "Escape") setRenamingSeparator("");
                          }}
                        />
                      ) : (
                        <span className="block-sep-title" title={item.title}>
                          {item.title}
                        </span>
                      )}
                      <button
                        aria-label="Renombrar separador"
                        type="button"
                        className="nav-act"
                        title="Renombrar separador"
                        onClick={() => {
                          setRenamingSeparator(item.id);
                          setSeparatorValue(item.title);
                        }}
                      >
                        <IconEdit size={11} />
                      </button>
                      <button
                        aria-label="Quitar grupo (las listas no se tocan)"
                        type="button"
                        className="nav-act nav-act-danger"
                        title="Quitar grupo (las listas no se tocan)"
                        onClick={() => removeSeparator(item.id)}
                      >
                        <IconTrash size={11} />
                      </button>
                    </div>
                  );
                }
                const b = blocks.find((block) => block.id === item.id);
                if (!b) return null;
                return (
                  <div
                    key={b.id}
                    data-block-drop={b.id}
                    className={`nav-item nav-item-block ${selection === b.id ? "nav-item-on" : ""} ${
                      dropBlockId === b.id ? "nav-item-drop" : ""
                    }`}
                    data-drop-zone="block"
                    data-key={key}
                    data-block-id={b.id}
                    onPointerDown={(e) => {
                      if (renamingId === b.id) return;
                      beginDrag(e, { kind: "blockItem", key, blockId: b.id, label: `Lista ${b.name}` });
                    }}
                    onClick={() => setSelection(b.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") setSelection(b.id);
                    }}
                    title={`${b.name} · ${blockCounts.get(b.id) ?? 0} canciones · arrastra para ordenar`}
                  >
                    {renamingId === b.id ? (
                      <input
                        aria-label="Nombre de la lista"
                        className="block-rename"
                        value={renameValue}
                        autoFocus
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onBlur={() => void submitRename()}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void submitRename();
                          if (e.key === "Escape") setRenamingId("");
                        }}
                      />
                    ) : (
                      <>
                        <span className="nav-cover" aria-hidden="true">
                          {b.cover || blockFirstCover.get(b.id) ? (
                            <img src={coverSrc(b.cover || blockFirstCover.get(b.id)!)} alt="" loading="lazy" draggable={false} />
                          ) : (
                            b.name.slice(0, 1).toUpperCase()
                          )}
                        </span>
                        <span className="nav-name">{b.name}</span>
                      </>
                    )}
                    <span className="nav-count">{blockCounts.get(b.id) ?? 0}</span>
                    <span className="nav-block-acts">
                      <button aria-label={
                          autoBlocks.includes(b.id)
                            ? "El AutoDJ elige de esta lista"
                            : "El AutoDJ ignora esta lista"
                        }
                        type="button"
                        className={`nav-bolt ${autoBlocks.includes(b.id) ? "nav-bolt-on" : ""}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleAutoBlock(b.id);
                        }}
                        title={
                          autoBlocks.includes(b.id)
                            ? "El AutoDJ elige de esta lista"
                            : "El AutoDJ ignora esta lista"
                        }
                      >
                        <IconBolt size={11} />
                      </button>
                      <button
                        aria-label="Renombrar lista"
                        type="button"
                        className="nav-act"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRenamingId(b.id);
                          setRenameValue(b.name);
                        }}
                        title="Renombrar lista"
                      >
                        <IconEdit size={11} />
                      </button>
                      <button
                        aria-label="Eliminar lista (las canciones no se tocan)"
                        type="button"
                        className="nav-act nav-act-danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          void tryDeleteBlock(b);
                        }}
                        title="Eliminar lista (las canciones no se tocan)"
                      >
                        <IconTrash size={11} />
                      </button>
                    </span>
                  </div>
                );
              })}
              <div className="block-end-drop" data-drop-zone="block-end" aria-hidden="true" />
              {adding ? (
                <div className="block-new">
                  <input
                    aria-label={adding === "block" ? "Nombre de la lista…" : "Nombre del grupo…"}
                    autoFocus
                    placeholder={adding === "block" ? "Nombre de la lista…" : "Nombre del grupo…"}
                    value={adding === "block" ? newBlock : newSeparator}
                    onChange={(e) => (adding === "block" ? setNewBlock(e.target.value) : setNewSeparator(e.target.value))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        if (adding === "block") void tryCreateBlock().then(() => setAdding(""));
                        else {
                          addSeparator();
                          setAdding("");
                        }
                      }
                      if (e.key === "Escape") setAdding("");
                    }}
                  />
                  <button aria-label="Cancelar (Esc)" type="button" className="btn btn-sm" title="Cancelar (Esc)" onClick={() => setAdding("")}>
                    <IconX size={12} />
                  </button>
                </div>
              ) : (
                <div className="block-add-wrap">
                  <button
                    type="button"
                    className="block-add"
                    title="Nueva lista o nuevo grupo"
                    aria-haspopup="menu"
                    aria-expanded={addMenu}
                    onClick={() => setAddMenu((v) => !v)}
                  >
                    <IconPlus size={11} /> Nuevo
                  </button>
                  {addMenu && (
                    <div className="block-add-menu" role="menu" onMouseLeave={() => setAddMenu(false)}>
                      <button type="button" role="menuitem" onClick={() => { setAddMenu(false); setAdding("block"); }}>
                        Nueva lista
                      </button>
                      <button type="button" role="menuitem" onClick={() => { setAddMenu(false); setAdding("sep"); }}>
                        Nuevo grupo
                      </button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {mode === "tags" && (
            <>
              <button
                type="button"
                className={`nav-item nav-item-all ${selection === "" ? "nav-item-on" : ""}`}
                onClick={() => setSelection("")}
              >
                <IconTag size={12} />
                <span className="nav-name">Todas las etiquetas</span>
                <span className="nav-count">{tracks.length}</span>
              </button>
              {tags.length === 0 && (
                <p className="hint side-hint">
                  Las etiquetas se añaden en «Editar metadatos», separadas por comas.
                </p>
              )}
              {tags.map(([name, count]) => (
                <button
                  key={name}
                  type="button"
                  className={`nav-item ${selection === name ? "nav-item-on" : ""}`}
                  onClick={() => setSelection(name)}
                  title={name}
                >
                  <span className="nav-name">{name}</span>
                  <span className="nav-count">{count}</span>
                </button>
              ))}
              {tags.length > 0 && (
                <button
                  type="button"
                  className={`nav-item ${selection === NONE ? "nav-item-on" : ""}`}
                  onClick={() => setSelection(NONE)}
                >
                  <span className="nav-name">Sin etiquetas</span>
                  <span className="nav-count">{noTagCount}</span>
                </button>
              )}
              <div className="nav-section">Energía (metadatos IA)</div>
              {[0, 1, 2, 3, 4, 5].map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  className={`nav-item ${selection === ENERGY_SEL + lvl ? "nav-item-on" : ""}`}
                  onClick={() => setSelection(ENERGY_SEL + lvl)}
                  title={lvl === 0 ? "Música sin energía asignada: para revisarla a mano" : undefined}
                >
                  <span className="nav-name">
                    {lvl === 0 ? (
                      <em>Sin energía</em>
                    ) : (
                      <>
                        <span className="energy-dots">
                          {"●".repeat(lvl)}
                          <span className="off">{"●".repeat(5 - lvl)}</span>
                        </span>{" "}
                        {ENERGY_LABELS[lvl]}
                      </>
                    )}
                  </span>
                  <span className="nav-count">{energyCounts[lvl]}</span>
                </button>
              ))}
              {typeCounts.size > 0 && <div className="nav-section">Tipo de medio</div>}
              {MEDIA_TYPES.filter((m) => m.id && typeCounts.has(m.id)).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`nav-item ${selection === TYPE_SEL + m.id ? "nav-item-on" : ""}`}
                  onClick={() => setSelection(TYPE_SEL + m.id)}
                >
                  <span className="nav-name">{m.label}</span>
                  <span className="nav-count">{typeCounts.get(m.id)}</span>
                </button>
              ))}
            </>
          )}
        </aside>

        <div
          className="browser-split"
          role="separator"
          aria-orientation="vertical"
          aria-label="Ancho de la lista de carpetas y listas"
          tabIndex={0}
          onPointerDown={startResize}
          onPointerMove={moveResize}
          onPointerUp={finishResize}
          onPointerCancel={finishResize}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const width = Math.max(120, Math.min(480, sideWidth + (e.key === "ArrowLeft" ? -16 : 16)));
            setSideWidth(width);
            try {
              localStorage.setItem(SIDE_WIDTH_KEY, String(width));
            } catch {
              /* sin almacenamiento */
            }
          }}
        />

        </>
        )}
        <div
          className={`browser-main ${listBlockId && dropBlockId === listBlockId ? "browser-main-drop" : ""}`}
          {...(listBlockId
            ? { "data-drop-zone": "block-list", "data-block-id": listBlockId, "data-block-drop": listBlockId }
            : {})}
        >
          {mode === "music" ? (
            <GalleryHeader
              tracks={musicTracks}
              selection={selection}
              count={filtered.length}
              backTo={musicBack[musicBack.length - 1] ?? ""}
              onBack={musicGoBack}
              onOpen={openMusic}
            />
          ) : listBlock ? (
            <ListHeader
              block={listBlock}
              fallback={filtered.find((t) => t.cover)?.cover ?? ""}
              count={filtered.length}
              onChanged={() => void onBlocksChanged?.()}
              showToast={showToast}
            />
          ) : (
            <div className="browser-crumbs">
              <span className="crumb">{selectionLabel}</span>
              <span className="crumb-count">{filtered.length} canciones</span>
            </div>
          )}

          {mode === "history" ? (
            <div className="browser-rows" role="list" onClick={() => {
              setSelectedId("");
              setPicked(new Set());
            }}>
              {playedTracks.length === 0 ? (
                <div className="empty-note">
                  Todavía no ha sonado ninguna canción. Aquí se verán las últimas que se han
                  emitido.
                </div>
              ) : (
                playedTracks.map(({ track, playedAt }) =>
                  rowFor(
                    track,
                    <span className="bcell bcol-dur brow-when">
                      {new Date(playedAt * 1000).toLocaleString("es-ES", {
                        day: "2-digit",
                        month: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>,
                    playedTracks.map((x) => x.track),
                  ),
                )
              )}
            </div>
          ) : filtered.length === 0 ? (
            <div className="empty-note">
              {tracks.length === 0
                ? "La biblioteca está vacía. Importa canciones, escanea tu carpeta de música o importa una lista M3U."
                : "No hay canciones con este filtro."}
            </div>
          ) : (
            <div
              className="browser-rows"
              role="list"
              onClick={() => {
                setSelectedId("");
                setPicked(new Set());
              }}
              onScroll={(e) => {
                const el = e.currentTarget;
                if (el.scrollTop + el.clientHeight < el.scrollHeight - 240) return;
                if (visibleCount >= filtered.length) return;
                setVisibleCount((count) => Math.min(filtered.length, count + 250));
              }}
            >
              {filtered.slice(0, visibleCount).map((t) => rowFor(t))}
              {visibleCount < filtered.length && (
                <div className="empty-note">Desplázate para cargar más canciones…</div>
              )}
            </div>
          )}
        </div>
      </div>
      )}

      {ctx && (
        <ContextMenu x={ctx.x} y={ctx.y} onClose={closeCtx}>
            {(() => {
              const many = ctx.ids.length > 1;
              const sel = many ? tracks.filter((t) => ctx.ids.includes(t.id)) : [ctx.track];
              const inBlock = (id: string) => {
                const n = sel.filter((t) => t.blocks.includes(id)).length;
                return n === 0 ? "" : n === sel.length ? "✓" : "–";
              };
              const typeMark = (id: string) => {
                const n = sel.filter((t) => (t.mediaType ?? "") === id).length;
                return n === 0 ? "" : n === sel.length ? "✓" : "–";
              };
              const allDisabled = sel.every((t) => t.disabled);
              return (
                <>
                  <div className="ctx-title" title={many ? undefined : ctx.track.title}>
                    {many ? `${ctx.ids.length} canciones seleccionadas` : ctx.track.title}
                  </div>
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      for (const t of sel) onAdd(t);
                      closeCtx();
                    }}
                  >
                    <IconPlus size={13} /> Añadir a la lista{many ? ` (${sel.length})` : ""}
                  </button>
                  {!many && (
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={() => {
                        // Cue a peticion (funciona con la automatica apagada).
                        onPreviewNow?.(ctx.track);
                        closeCtx();
                      }}
                    >
                      <IconPlay size={13} /> Cue
                    </button>
                  )}
                  <div className="ctx-title">Añadir a una lista</div>
                  <div className="ctx-blocks">
                    {blocks.length === 0 && <span className="hint">No hay listas creadas.</span>}
                    {blocks.map((block) => (
                      <button key={block.id} type="button" className="ctx-item" onClick={() => void toggleCtxBlock(block.id)}>
                        <span className="plrow-block-check">{inBlock(block.id)}</span>
                        {block.name}
                      </button>
                    ))}
                  </div>
                  <div className="ctx-title">Tipo de medio</div>
                  <div className="ctx-blocks">
                    {MEDIA_TYPES.map((m) => (
                      <button key={m.id} type="button" className="ctx-item" onClick={() => void setCtxMediaType(m.id)}>
                        <span className={`ctx-radio ${typeMark(m.id) === "✓" ? "ctx-radio-on" : typeMark(m.id) ? "ctx-radio-some" : ""}`} />
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <div className="ctx-sep" />
                  {!many && (
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={() => {
                        void openProperties(ctx.track);
                        closeCtx();
                      }}
                    >
                      <IconTag size={13} /> Propiedades
                    </button>
                  )}
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      // Con varias, se editan una a una pasando con ‹ › (Alt+← →).
                      openEditor(sel[0], many ? ctx.ids : undefined);
                      closeCtx();
                    }}
                  >
                    <IconEdit size={13} /> {many ? "Editar metadatos una a una" : "Editar metadatos"}
                  </button>
                  {!many && (
                    <>
                      <button
                        type="button"
                        className="ctx-item"
                        onClick={() => {
                          onEditCuts(ctx.track);
                          closeCtx();
                        }}
                      >
                        <IconWave size={13} /> Marcadores
                      </button>
                      <button
                        type="button"
                        className="ctx-item"
                        onClick={() => {
                          void doRelink(ctx.track.id);
                          closeCtx();
                        }}
                      >
                        <IconLink size={13} /> Reubicar archivo
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={async () => {
                      try {
                        await tracksBulk(ctx.ids, { disabled: !allDisabled });
                        await onTrackSaved();
                      } catch (e) {
                        showToast(String(e));
                      }
                      closeCtx();
                    }}
                  >
                    {allDisabled ? "Activar" : "Desactivar"}
                    {many ? ` (${sel.length})` : ""}
                  </button>
                  <div className="ctx-sep" />
                  <button
                    type="button"
                    className="ctx-item ctx-danger"
                    onClick={() => {
                      // Varias: se pide una segunda pulsación para confirmar.
                      if (many && !confirmDel) {
                        setConfirmDel(true);
                        return;
                      }
                      for (const t of sel) onDelete(t);
                      setPicked(new Set());
                      closeCtx();
                    }}
                  >
                    <IconTrash size={13} />{" "}
                    {many
                      ? confirmDel
                        ? `Pulsa otra vez para quitar ${sel.length} canciones`
                        : `Quitar ${sel.length} canciones de la biblioteca`
                      : "Quitar de la biblioteca"}
                  </button>
                </>
              );
            })()}
        </ContextMenu>
      )}

      {propsId && (
        <TrackDetailsModal
          trackId={propsId}
          navIds={propsNav}
          onNavigate={setPropsId}
          onClose={() => setPropsId("")}
          onEdit={(id) => {
            const t = tracks.find((x) => x.id === id);
            setPropsId("");
            if (t) openEditor(t, propsNav.includes(id) ? propsNav : undefined);
          }}
        />
      )}

      {edit && (
        <TrackMetaEditor
          key={edit.n}
          trackId={edit.id}
          navIds={edit.navIds}
          tracks={tracks}
          blocks={blocks}
          languages={languages}
          onClose={() => setEdit(null)}
          onSaved={onTrackSaved}
          showToast={showToast}
        />
      )}

      {imp && (
        <div className="modal-backdrop" {...closeOnBackdrop(() => setImp(null))}>
          <div
            className="modal modal-wide"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Importar M3U a una lista"
          >
            <div className="modal-head">
              <h3>Importar M3U a una lista</h3>
              <button type="button" className="ghost-btn" onClick={() => setImp(null)}>
                Cerrar
              </button>
            </div>
            <div className="modal-body">
              <Help>
                <strong>{imp.fileName}</strong>
                <br />
                Las canciones que ya estén en la biblioteca se añaden a la lista; las que no,
                se catalogan.
              </Help>

              {imp.report ? (
                <>
                  <fieldset className="fieldset">
                    <legend>Resultado</legend>
                    <p className="report-line">
                      Bloque <strong>«{imp.report.blockName}»</strong>:{" "}
                      {imp.report.matched + imp.report.added} de {imp.report.total} canciones.
                    </p>
                    <p className="hint">
                      {imp.report.matched} ya estaban en la biblioteca · {imp.report.added} nuevas
                      catalogadas
                      {imp.report.streams > 0 ? ` · ${imp.report.streams} streams ignorados` : ""}
                    </p>
                    {imp.report.missing.length > 0 && (
                      <>
                        <p className="hint report-warn">
                          {imp.report.missing.length} archivos de la lista no existen en el disco:
                        </p>
                        <div className="missing-list">
                          {imp.report.missing.map((m) => (
                            <span key={m} className="missing-item" title={m}>{m}</span>
                          ))}
                        </div>
                      </>
                    )}
                  </fieldset>
                  <div className="edit-actions">
                    <span className="spacer" />
                    <button type="button" className="btn btn-sm" onClick={() => setImp(null)}>
                      Hecho
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <fieldset className="fieldset">
                    <legend>Lista de destino</legend>
                    <label className="radio-row">
                      <input
                        type="radio"
                        checked={imp.mode === "existing"}
                        disabled={blocks.length === 0}
                        onChange={() => setImp({ ...imp, mode: "existing" })}
                      />
                      <span>Añadir a una lista existente</span>
                      <select
                        value={imp.blockId}
                        disabled={imp.mode !== "existing" || blocks.length === 0}
                        onChange={(e) => setImp({ ...imp, blockId: e.target.value })}
                      >
                        {blocks.map((b) => (
                          <option key={b.id} value={b.id}>{b.name}</option>
                        ))}
                      </select>
                    </label>
                    <label className="radio-row">
                      <input
                        type="radio"
                        checked={imp.mode === "new"}
                        onChange={() => setImp({ ...imp, mode: "new" })}
                      />
                      <span>Crear una lista nueva</span>
                      <input
                        type="text"
                        value={imp.newName}
                        disabled={imp.mode !== "new"}
                        onChange={(e) => setImp({ ...imp, newName: e.target.value })}
                      />
                    </label>
                    <p className="hint">Si ya existe una lista con ese nombre, se reutiliza.</p>
                  </fieldset>

                  <fieldset className="fieldset">
                    <legend>Archivos</legend>
                    <label className="check-field">
                      <input
                        type="checkbox"
                        checked={imp.copy}
                        onChange={(e) => setImp({ ...imp, copy: e.target.checked })}
                      />
                      Copiar los archivos a la carpeta de música
                    </label>
                    <Help>
                      Desmarcado (recomendado si tu música ya está organizada): las canciones
                      enlazan el archivo en su sitio, sin duplicarlo.
                    </Help>
                  </fieldset>

                  <div className="edit-actions">
                    {imp.busy ? (
                      <span className="hint">Importando… puede tardar si hay muchas canciones.</span>
                    ) : (
                      <>
                        <span className="spacer" />
                        <button type="button" className="btn btn-sm" onClick={() => void submitImport()}>
                          Importar
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

    </section>
  );
}

export const MusicBrowser = memo(MusicBrowserBase);

// ------------------------------------------------------------ qué se ve en cada canción

type ShowPrefs = { quality: boolean; language: boolean; energy: boolean; type: boolean; genre: boolean; year: boolean; tags: boolean };
const SHOW_DEFAULT: ShowPrefs = { quality: true, language: true, energy: true, type: false, genre: false, year: false, tags: false };
const SHOW_LABELS: [keyof ShowPrefs, string][] = [
  ["quality", "Calidad (FLAC, Hi-Res, kbps)"],
  ["language", "Idioma"],
  ["energy", "Energía"],
  ["type", "Tipo (cuña, sintonía…)"],
  ["genre", "Estilo"],
  ["year", "Año"],
  ["tags", "Etiquetas"],
];

function useShowPrefs(): [ShowPrefs, (v: ShowPrefs) => void] {
  const [v, setV] = useState<ShowPrefs>(() => {
    try {
      return { ...SHOW_DEFAULT, ...(JSON.parse(localStorage.getItem("omnicaster.browser.show") ?? "{}") as Partial<ShowPrefs>) };
    } catch {
      return SHOW_DEFAULT;
    }
  });
  const set = (n: ShowPrefs) => {
    setV(n);
    try {
      localStorage.setItem("omnicaster.browser.show", JSON.stringify(n));
    } catch {
      /* sin almacenamiento */
    }
  };
  return [v, set];
}

/** Botón junto al buscador: por qué campo y en qué sentido se ordena la lista. */
function SortPicker({ sort, onChange }: { sort: Sort; onChange: (v: Sort) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", off);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", off);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const now = SORTS.find((x) => x.key === sort.key) ?? SORTS[0];
  const text = `Ordenar: ${now.label} · ${sort.dir === 1 ? now.up : now.down}`;
  return (
    <div className="show-picker sort-picker" ref={ref}>
      <button
        type="button"
        className={`btn btn-sm icon-only ${open ? "btn-accent" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title={text}
        aria-label={text}
        aria-expanded={open}
      >
        <IconSort size={14} />
      </button>
      {open && (
        <div className="show-picker-menu" role="group" aria-label="Ordenar la lista">
          <div className="show-picker-head">Ordenar por</div>
          {SORTS.map((x) => (
            <label key={x.key} className="show-picker-item">
              {/* La fecha de alta empieza por las más recientes */}
              <input type="radio" name="browser-sort" checked={sort.key === x.key} onChange={() => onChange({ key: x.key, dir: x.key === "added" ? -1 : 1 })} />
              {x.label}
            </label>
          ))}
          <div className="show-picker-head show-picker-sep">Sentido</div>
          {([1, -1] as const).map((d) => (
            <label key={d} className="show-picker-item">
              <input type="radio" name="browser-sort-dir" checked={sort.dir === d} onChange={() => onChange({ key: sort.key, dir: d })} />
              {d === 1 ? now.up : now.down}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

/** Botón junto al buscador: elegir qué etiquetas se ven en cada canción. */
function ShowPicker({ show, onChange }: { show: ShowPrefs; onChange: (v: ShowPrefs) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", off);
    return () => document.removeEventListener("mousedown", off);
  }, [open]);
  const n = SHOW_LABELS.filter(([k]) => show[k]).length;
  return (
    <div className="show-picker" ref={ref}>
      <button
        type="button"
        className={`btn btn-sm show-picker-btn ${open ? "btn-accent" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title="Qué etiquetas se ven en cada canción"
        aria-expanded={open}
      >
        Ver <span className="show-picker-n">{n}</span>
      </button>
      {open && (
        <div className="show-picker-menu" role="menu">
          <div className="show-picker-head">Mostrar en cada canción</div>
          {SHOW_LABELS.map(([k, label]) => (
            <label key={k} className="show-picker-item">
              <input type="checkbox" checked={show[k]} onChange={(e) => onChange({ ...show, [k]: e.target.checked })} />
              {label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
