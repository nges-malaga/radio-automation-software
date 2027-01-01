import { useEffect, useMemo, useRef, useState } from "react";
import { importFilesDedup, setTrackBlocks } from "../api";
import type { Source, SourceConfig, SourceItem, SourceProgress } from "../sources/types";
import type { Block, Track } from "../types";
import { ImportTarget, useImportTarget } from "./ImportTarget";

interface Props {
  source: Source<SourceItem>;
  config: SourceConfig;
  tracks: Track[];
  blocks: Block[];
  /** Lo escrito en el buscador de la biblioteca */
  query: string;
  onAdded: () => Promise<void>;
}

type Show = "all" | "audio" | "video";
type Job = SourceProgress & { error?: string };

const SHOW: [Show, string][] = [
  ["all", "Todo"],
  ["audio", "Audio"],
  ["video", "Vídeo"],
];
/** Vídeos que se pintan de una vez: el catálogo los da todos juntos */
const MAX_VIDEOS = 200;

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Lista de una fuente, que se vuelve a pedir al cambiar lo escrito. `minLetters`: con menos no se pide. */
function useRows(source: Source<SourceItem> | null, q: string, minLetters: number, ctxRef: { current: Parameters<Source["search"]>[1] }, config: SourceConfig) {
  const [items, setItems] = useState<SourceItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { url, token } = config;
  useEffect(() => {
    setError("");
    if (!source || q.length < minLetters) {
      setItems(null);
      setBusy(false);
      return;
    }
    const stop = new AbortController();
    setBusy(true);
    const t = window.setTimeout(
      () => {
        source
          .search(q, ctxRef.current, stop.signal)
          .then((r) => !stop.signal.aborted && setItems(r))
          .catch((e) => {
            if (stop.signal.aborted) return;
            setItems(null);
            setError(textOf(e));
          })
          .finally(() => !stop.signal.aborted && setBusy(false));
      },
      q ? 350 : 0,
    );
    return () => {
      window.clearTimeout(t);
      stop.abort();
    };
  }, [q, source, minLetters, url, token, ctxRef]);
  return { items, busy, error };
}

/** Resultados de una fuente, con su botón para traer cada canción a la biblioteca (o cada vídeo a su carpeta). */
export function SourcePanel({ source, config, tracks, blocks, query, onAdded }: Props) {
  const [show, setShow] = useState<Show>("all");
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const [target, setTarget] = useImportTarget(blocks);
  const blockId = target?.id ?? null;
  const ctx = useMemo(
    () => ({
      config,
      tracks,
      toList: !!blockId,
      catalogue: async (path: string) => {
        const r = await importFilesDedup([path], "a", blockId, true);
        if (r.added + r.existing === 0) throw new Error("El archivo se bajó, pero no se pudo dar de alta");
        await onAdded();
      },
    }),
    [config, tracks, blockId, onAdded],
  );
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const q = query.trim();
  const videos = source.videos ?? null;
  const audio = useRows(show === "video" ? null : source, q, 2, ctxRef, config);
  // En «Vídeo», sin escribir nada salen todos
  const clips = useRows(show === "audio" ? null : videos, q, show === "video" ? 0 : 2, ctxRef, config);

  const bring = (from: Source<SourceItem>, key: string, item: SourceItem) => {
    const set = (p: Job) => setJobs((prev) => ({ ...prev, [key]: p }));
    from.import(item, set, ctxRef.current).catch((e) => set({ fase: "error", progreso: 0, error: textOf(e) }));
  };

  // Otra lista: lo ya traído se puede mandar también a ella
  const pickTarget = (id: string) => {
    setTarget(id);
    setJobs((prev) => Object.fromEntries(Object.entries(prev).filter(([, j]) => j.fase !== "listo")));
  };
  const addToList = (key: string, track: Track) => {
    if (!blockId) return;
    setTrackBlocks(track.id, [...track.blocks, blockId])
      .then(onAdded)
      .catch((e) => setJobs((prev) => ({ ...prev, [key]: { fase: "error", progreso: 0, error: textOf(e) } })));
  };

  const row = (from: Source<SourceItem>, it: SourceItem, video: boolean) => {
    const key = `${from.id}:${it.id}`;
    const job = jobs[key];
    // La ficha de ahora, no la de cuando se buscó
    const mine = it.trackId ? tracks.find((t) => t.id === it.trackId) : undefined;
    const running = job && (job.fase === "en cola" || job.fase === "trabajando");
    return (
      <li key={key} className="deezer-row src-row">
        {it.cover ? <img src={it.cover} alt="" width={48} height={48} loading="lazy" /> : <div className="deezer-nocover" />}
        <div className="deezer-info">
          <strong title={`${it.artist} — ${it.title}`}>
            {video && (
              <span className="src-video" role="img" aria-label="Vídeo">
                🎬
              </span>
            )}
            {it.artist} — {it.title}
          </strong>
          <span>
            {it.album ? `${it.album} · ` : ""}
            {fmt(it.duration)}
          </span>
          {job?.error && <span className="src-error" role="alert">{job.error}</span>}
        </div>
        {mine && target && job?.fase !== "listo" && !mine.blocks.includes(target.id) ? (
          <button type="button" className="btn btn-sm" onClick={() => addToList(key, mine)} title={`Ya está en la biblioteca: añadirla a «${target.name}»`}>
            + Lista
          </button>
        ) : it.inLibrary || job?.fase === "listo" ? (
          <span className="src-badge">✓ {mine && target ? "En la lista" : job?.yaEstaba ? "Ya estaba" : it.quality.toUpperCase()}</span>
        ) : running ? (
          <progress
            className="src-progress"
            max={1}
            value={job.fase === "en cola" ? undefined : job.progreso}
            aria-label={`${video ? "Descargando" : "Importando"} ${it.title}: ${job.fase}`}
          />
        ) : (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => bring(from, key, it)}
            aria-label={video ? `Descargar el vídeo ${it.title}` : undefined}
            title={video ? target ? `Baja el vídeo y lo mete en la lista «${target.name}»` : "Baja el vídeo a la subcarpeta «video» de la carpeta de música. No entra en la programación." : undefined}
          >
            {job?.fase === "error" ? "Reintentar" : video ? "↓ Vídeo" : "Importar"}
          </button>
        )}
      </li>
    );
  };

  const busy = audio.busy || clips.busy;
  const found = (audio.items?.length ?? 0) + (clips.items?.length ?? 0);
  const answered = (audio.items || clips.items) && !busy;
  return (
    <div className="src-panel">
      <div className="src-bar">
        {videos && (
          <div className="seg src-show" role="group" aria-label="Qué se muestra del catálogo">
            {SHOW.map(([id, label]) => (
              <button key={id} type="button" className={`seg-btn${show === id ? " seg-on" : ""}`} aria-pressed={show === id} onClick={() => setShow(id)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <ImportTarget blocks={blocks} value={target} onChange={pickTarget} />
      </div>
      {audio.error && <p className="form-error" role="alert">{audio.error}</p>}
      {clips.error && clips.error !== audio.error && <p className="form-error" role="alert">Vídeos: {clips.error}</p>}
      {show !== "video" && q.length < 2 ? (
        <p className="hint">Escribe al menos 2 letras en el buscador.</p>
      ) : busy && !found ? (
        <p className="hint">Buscando…</p>
      ) : answered && !found && !audio.error && !clips.error ? (
        <p className="hint">{q ? `No hay nada en el catálogo con «${q}».` : "No hay vídeos en el catálogo."}</p>
      ) : null}
      <ul className="deezer-list src-list" aria-busy={busy}>
        {(audio.items ?? []).map((it) => row(source, it, false))}
        {videos && (clips.items ?? []).slice(0, MAX_VIDEOS).map((it) => row(videos, it, true))}
      </ul>
      {(clips.items?.length ?? 0) > MAX_VIDEOS && (
        <p className="hint">Se muestran {MAX_VIDEOS} vídeos de {clips.items!.length}: escribe en el buscador para acotar.</p>
      )}
    </div>
  );
}
