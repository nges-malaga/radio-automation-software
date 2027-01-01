import { useState } from "react";
import { importFilesDedup, setTrackBlocks, trackUrl } from "../api";
import type { Block, Track } from "../types";
import { ImportTarget, useImportTarget } from "./ImportTarget";
import { importFromUrl, type UrlImported } from "../urlImport";
import { Help } from "./Help";

interface Props {
  tracks: Track[];
  blocks: Block[];
  onAdded: () => Promise<void>;
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Pestaña «Enlace directo»: se pega una dirección y el audio entra en la biblioteca. */
export function UrlImport({ tracks, blocks, onAdded }: Props) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<UrlImported | null>(null);
  const [target, setTarget] = useImportTarget(blocks);
  const track = done && tracks.find((t) => t.id === done.id);

  const go = async () => {
    setBusy(true);
    setError("");
    setDone(null);
    try {
      const r = await importFromUrl(url, setProgress, async (path) => {
        const res = await importFilesDedup([path], "a", target?.id ?? null, true);
        if (!res.ids[0]) throw new Error("El archivo se bajó, pero no se pudo dar de alta");
        await onAdded();
        return res.ids[0];
      });
      // Ya estaba: no se baja otra vez, pero sí va a la lista elegida
      const old = r.duplicate && target ? tracks.find((t) => t.id === r.id) : undefined;
      if (old && target && !old.blocks.includes(target.id)) {
        await setTrackBlocks(old.id, [...old.blocks, target.id]);
        await onAdded();
      }
      setDone(r);
      setUrl("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="src-panel">
      <form
        className="deezer-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && url.trim()) void go();
        }}
      >
        <div className="search-box">
          <input
            type="text"
            inputMode="url"
            aria-label="Enlace del archivo de audio"
            placeholder="Pega el enlace del archivo (https://…)"
            value={url}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setUrl(e.target.value);
              setError("");
            }}
          />
        </div>
        {busy ? (
          <progress className="src-progress" max={1} value={progress ?? undefined} aria-label="Bajando el archivo" />
        ) : (
          <button type="submit" className="btn btn-sm" disabled={!url.trim()}>
            Importar
          </button>
        )}
        <Help>
          Para promos de sellos, tiendas o cualquier enlace que descargue un archivo de audio (FLAC, MP3, WAV, OGG, M4A…).
          Si ya está en la biblioteca, no se duplica.
        </Help>
      </form>
      <ImportTarget blocks={blocks} value={target} onChange={setTarget} />
      {error && <p className="form-error" role="alert">{error}</p>}
      {done && (
        <div className="deezer-row src-row" role="status">
          {track?.cover ? <img src={trackUrl({ file: track.cover })} alt="" width={48} height={48} /> : <div className="deezer-nocover" />}
          <div className="deezer-info">
            <strong>{track ? `${track.artist} — ${track.title}` : done.path.split(/[\\/]/).pop()}</strong>
            {track && (
              <span>
                {track.album ? `${track.album} · ` : ""}
                {fmt(track.durationSecs)}
              </span>
            )}
          </div>
          <span className="src-badge">{done.duplicate ? "Ya estaba" : `✓ ${(done.path.split(".").pop() ?? "").toUpperCase()}`}</span>
        </div>
      )}
    </div>
  );
}
