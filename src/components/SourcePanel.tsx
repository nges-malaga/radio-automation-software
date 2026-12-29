import { useEffect, useMemo, useRef, useState } from "react";
import { importFilesDedup } from "../api";
import type { Source, SourceConfig, SourceItem, SourceProgress } from "../sources/types";
import type { Track } from "../types";

interface Props {
  source: Source<SourceItem>;
  config: SourceConfig;
  tracks: Track[];
  /** Lo escrito en el buscador de la biblioteca */
  query: string;
  onAdded: () => Promise<void>;
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Resultados de una fuente, con su botón para traer cada canción a la biblioteca. */
export function SourcePanel({ source, config, tracks, query, onAdded }: Props) {
  const [items, setItems] = useState<SourceItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [jobs, setJobs] = useState<Record<string, SourceProgress & { error?: string }>>({});
  const ctx = useMemo(
    () => ({
      config,
      tracks,
      catalogue: async (path: string) => {
        const r = await importFilesDedup([path], "a", null, true);
        if (r.added + r.existing === 0) throw new Error("El archivo se bajó, pero no se pudo dar de alta");
        await onAdded();
      },
    }),
    [config, tracks, onAdded],
  );
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const q = query.trim();
  const { url, token } = config;
  useEffect(() => {
    setError("");
    if (q.length < 2) {
      setItems(null);
      setBusy(false);
      return;
    }
    const stop = new AbortController();
    setBusy(true);
    const t = window.setTimeout(() => {
      source
        .search(q, ctxRef.current, stop.signal)
        .then((r) => !stop.signal.aborted && setItems(r))
        .catch((e) => {
          if (stop.signal.aborted) return;
          setItems(null);
          setError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => !stop.signal.aborted && setBusy(false));
    }, 350);
    return () => {
      window.clearTimeout(t);
      stop.abort();
    };
  }, [q, source, url, token]);

  const bring = (item: SourceItem) => {
    const set = (p: SourceProgress & { error?: string }) => setJobs((prev) => ({ ...prev, [item.id]: p }));
    source.import(item, set, ctxRef.current).catch((e) => set({ fase: "error", progreso: 0, error: e instanceof Error ? e.message : String(e) }));
  };

  return (
    <div className="src-panel">
      {error ? (
        <p className="form-error" role="alert">{error}</p>
      ) : q.length < 2 ? (
        <p className="hint">Escribe al menos 2 letras en el buscador.</p>
      ) : busy && !items ? (
        <p className="hint">Buscando…</p>
      ) : items?.length === 0 ? (
        <p className="hint">No hay nada en el catálogo con «{q}».</p>
      ) : null}
      <ul className="deezer-list src-list" aria-busy={busy}>
        {(items ?? []).map((it) => {
          const job = jobs[it.id];
          const running = job && (job.fase === "en cola" || job.fase === "trabajando");
          return (
            <li key={it.id} className="deezer-row src-row">
              {it.cover ? <img src={it.cover} alt="" width={48} height={48} loading="lazy" /> : <div className="deezer-nocover" />}
              <div className="deezer-info">
                <strong title={`${it.artist} — ${it.title}`}>
                  {it.artist} — {it.title}
                </strong>
                <span>
                  {it.album ? `${it.album} · ` : ""}
                  {fmt(it.duration)}
                </span>
                {job?.error && <span className="src-error" role="alert">{job.error}</span>}
              </div>
              {it.inLibrary || job?.fase === "listo" ? (
                <span className="src-badge">✓ {it.quality === "mp3" ? "MP3" : "FLAC"}</span>
              ) : running ? (
                <progress
                  className="src-progress"
                  max={1}
                  value={job.fase === "en cola" ? undefined : job.progreso}
                  aria-label={`Importando ${it.title}: ${job.fase}`}
                />
              ) : (
                <button type="button" className="btn btn-sm" onClick={() => bring(it)}>
                  {job?.fase === "error" ? "Reintentar" : "Importar"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
