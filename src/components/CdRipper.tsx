import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import type { Block, Track } from "../types";
import {
  cdCancel, cdCover, cdEject, cdLookup, cdRip, cdRipState, cdSearch, cdStatus, formFrom, isDup, libraryKeys, missing, mmss, withArtist,
  type CdAlbum, type CdDisc, type CdForm, type CdRipState, type CdStatus,
} from "../cd";
import { Help } from "./Help";

interface Props {
  tracks: Track[];
  blocks: Block[];
  /** Han entrado canciones en la biblioteca */
  onAdded: () => void;
  showToast: (msg: string) => void;
}

const POLL_MS = 4000;

/**
 * CD de música en el quiosco: al meter uno avisa en una esquina (sin tapar el
 * directo), busca sus datos, los deja revisar y lo graba en FLAC en la
 * biblioteca. Mientras hay disco queda un botón en la barra de arriba.
 */
export function CdRipper({ tracks, blocks, onAdded, showToast }: Props) {
  const [st, setSt] = useState<CdStatus | null>(null);
  const [disc, setDisc] = useState<CdDisc | null>(null);
  const [found, setFound] = useState<CdAlbum[]>([]);
  const [picked, setPicked] = useState(-1);
  const [form, setForm] = useState<CdForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);
  const [card, setCard] = useState(false);
  const [blockId, setBlockId] = useState("");
  const [rip, setRip] = useState<CdRipState | null>(null);
  const keys = useMemo(() => libraryKeys(tracks), [tracks]);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const discRef = useRef("");
  const deviceRef = useRef("");
  const coverReq = useRef(0);
  const cb = useRef({ onAdded, showToast });
  cb.current = { onAdded, showToast };

  /** Pone una propuesta en la ficha y busca su mejor portada. */
  const apply = useCallback((d: CdDisc, list: CdAlbum[], i: number) => {
    setPicked(i);
    const a = list[i];
    if (!a) return;
    setForm(formFrom(d, a, keysRef.current));
    const n = ++coverReq.current;
    void cdCover(a)
      .then((url) => n === coverReq.current && setForm((f) => (f ? { ...f, cover: url } : f)))
      .catch(() => undefined);
  }, []);

  // Disco nuevo: avisar y buscarlo por su identificador
  const onDisc = useCallback(
    async (d: CdDisc) => {
      deviceRef.current = d.device;
      setDisc(d);
      setFound([]);
      setPicked(-1);
      setForm(formFrom(d, null, keysRef.current));
      setNote("");
      setRip(null);
      setCard(true);
      setBusy(true);
      try {
        const list = await cdLookup(d);
        if (discRef.current !== d.discId) return;
        setFound(list);
        if (list.length) apply(d, list, 0);
        else setNote("Este disco no está fichado. Escribe el álbum y el artista (o solo uno) y pulsa «Buscar»; si no aparece, rellena las pistas a mano.");
      } catch (e) {
        if (discRef.current === d.discId) setNote(`${String(e)}. Puedes rellenar los datos a mano.`);
      } finally {
        if (discRef.current === d.discId) setBusy(false);
      }
    },
    [apply],
  );

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const look = async () => {
      try {
        const s = await cdStatus();
        if (!alive) return;
        setSt((o) => (o && o.drive === s.drive && o.ready === s.ready && o.error === s.error && o.disc?.discId === s.disc?.discId ? o : s));
        const id = s.disc?.discId ?? "";
        if (id !== discRef.current) {
          discRef.current = id;
          if (s.disc) void onDisc(s.disc);
          else setCard(false);
        }
      } catch {
        // sin lector: se vuelve a mirar luego
      }
      if (alive) timer = window.setTimeout(() => void look(), POLL_MS);
    };
    void look();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [onDisc]);

  // Avance de la grabación
  const doneRef = useRef(0);
  const runningRef = useRef(false);
  useEffect(() => {
    const on = (r: CdRipState) => {
      setRip(r);
      if (r.done.length !== doneRef.current) {
        doneRef.current = r.done.length;
        if (r.done.length) cb.current.onAdded();
      }
      if (runningRef.current && !r.running) {
        const n = r.done.length;
        cb.current.showToast(
          r.cancelled ? `Grabación del CD parada: ${n} en la biblioteca` : r.failed.length ? `No se pudo grabar todo el CD: ${n} de ${r.total} en la biblioteca` : `CD grabado: ${n} ${n === 1 ? "canción" : "canciones"} en la biblioteca`,
        );
        // Lo ya grabado queda desmarcado, para poder repetir solo lo que falte
        setForm((f) => (f ? { ...f, rows: f.rows.map((x) => (r.done.includes(x.number) ? { ...x, on: false } : x)) } : f));
        // Todo bien: sacar el disco
        if (!r.cancelled && !r.failed.length && deviceRef.current) void cdEject(deviceRef.current).catch(() => undefined);
      }
      runningRef.current = r.running;
    };
    void cdRipState().then((r) => r.running && on(r)).catch(() => undefined);
    const off = listen<CdRipState>("cd://rip", (e) => on(e.payload));
    return () => void off.then((f) => f());
  }, []);

  const search = async () => {
    if (!disc || !form || busy) return;
    setBusy(true);
    setNote("");
    try {
      const list = await cdSearch(disc, form.album, form.artist);
      if (discRef.current !== disc.discId) return;
      setFound(list);
      if (list.length) apply(disc, list, 0);
      else {
        setPicked(-1);
        setNote(`No hay ningún álbum con ese nombre y ${disc.tracks.length} pistas. Prueba solo con el artista o solo con el álbum, o rellena las pistas a mano.`);
      }
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (!disc || !form) return;
    try {
      doneRef.current = 0;
      await cdRip({
        disc,
        album: form.album.trim(),
        albumArtist: form.artist.trim(),
        year: form.year.trim(),
        genre: form.genre.trim(),
        cover: form.cover,
        discNumber: form.disc,
        discTotal: form.discs,
        blockId,
        tracks: form.rows.filter((r) => r.on).map((r) => ({ number: r.number, title: r.title.trim(), artist: r.artist.trim(), isrc: r.isrc })),
      });
    } catch (e) {
      showToast(String(e));
    }
  };

  const setRow = (i: number, p: Partial<CdForm["rows"][number]>) =>
    setForm((f) =>
      f
        ? {
            ...f,
            rows: f.rows.map((r, k) => {
              if (k !== i) return r;
              const n = { ...r, ...p };
              // Otro título: el código ISRC de la propuesta ya no vale
              if (p.title !== undefined && p.title !== r.title) n.isrc = "";
              return { ...n, dup: isDup(keysRef.current, n.title, n.artist) };
            }),
          }
        : f,
    );

  const running = !!rip?.running;
  if (!st?.drive || (!disc && !rip)) return null;
  if (!st.disc && !running && !open) return null;

  const pct = rip && rip.total ? Math.round(((Math.min(rip.done.length + rip.failed.length, rip.total) + (running ? rip.fraction : 0)) / rip.total) * 100) : 0;
  const falta = form ? missing(form) : "";
  const count = form?.rows.filter((r) => r.on).length ?? 0;
  const show = () => {
    setCard(false);
    setOpen(true);
  };

  return (
    <>
      <button type="button" className={`btn btn-sm top-action ${running ? "top-action-busy" : ""}`} onClick={show} title={running ? `Grabando «${rip?.album || "CD"}»` : "Hay un CD de música: grabarlo en la biblioteca"}>
        {running ? `CD ${Math.min(pct, 100)} %` : "Grabar CD"}
      </button>
      {createPortal(
        <>
          {card && !open && disc && (
            <div className="cd-card" role="status">
              {form?.cover ? <img src={form.cover} alt="" /> : <div className="cd-disc" aria-hidden="true" />}
              <div className="cd-card-txt">
                <strong>{busy ? "CD de música" : form?.album || "CD de música sin identificar"}</strong>
                <span>{busy ? "Buscando sus datos…" : [form?.artist, `${disc.tracks.length} pistas`].filter(Boolean).join(" · ")}</span>
                <div className="cd-card-btns">
                  <button type="button" className="btn btn-sm btn-accent" onClick={show}>Revisar y grabar</button>
                  <button type="button" className="ghost-btn" onClick={() => setCard(false)}>Ahora no</button>
                </div>
              </div>
            </div>
          )}
          {open && form && disc && (
            <div className="modal-backdrop">
              <div className="modal cd-modal" role="dialog" aria-modal="true" aria-label="Grabar CD">
                <div className="modal-head">
                  <h3>
                    Grabar CD <span className="cd-dim">{disc.tracks.length} pistas · {mmss(disc.tracks.reduce((n, t) => n + t.durationSecs, 0))}</span>
                  </h3>
                  <Help>
                    Se graba en FLAC tal cual está en el CD (44,1 kHz, 16 bits), releyendo los trozos con errores. Los datos salen de
                    MusicBrainz y Deezer comparando la duración de cada pista; la portada, de Apple Music o Spotify. Puedes cerrar esta
                    ventana mientras graba. Al terminar, el disco sale solo.
                  </Help>
                  <button type="button" className="ghost-btn" onClick={() => setOpen(false)}>{running ? "Seguir en segundo plano" : "Cerrar"}</button>
                </div>
                <div className="modal-body">
                  {!st.ready && <p className="form-error">Falta el lector de CD de música en este equipo. En la terminal (Ctrl+Alt+T): <code>sudo apt install cdparanoia</code></p>}
                  <fieldset className="cd-fields" disabled={running}>
                    <div className="cd-cover">
                      {form.cover ? <img src={form.cover} alt="Portada" onError={() => setForm((f) => (f ? { ...f, cover: "" } : f))} /> : <div className="cd-disc cd-disc-lg" aria-hidden="true" />}
                      {form.cover && <button type="button" className="ghost-btn" onClick={() => { coverReq.current++; setForm({ ...form, cover: "" }); }}>Quitar portada</button>}
                    </div>
                    <form className="cd-form" onSubmit={(e) => { e.preventDefault(); void search(); }}>
                      <label className="cd-w">Álbum<input value={form.album} onChange={(e) => setForm({ ...form, album: e.target.value })} /></label>
                      <label className="cd-w">Artista del álbum<input value={form.artist} onChange={(e) => setForm(withArtist(form, e.target.value))} /></label>
                      <button type="submit" className="btn btn-sm cd-find" disabled={busy || !(form.album.trim() || form.artist.trim())}>{busy ? "Buscando…" : "Buscar"}</button>
                      <label>Año<input value={form.year} inputMode="numeric" maxLength={4} onChange={(e) => setForm({ ...form, year: e.target.value.replace(/\D/g, "") })} /></label>
                      <label>Estilo<input value={form.genre} onChange={(e) => setForm({ ...form, genre: e.target.value })} /></label>
                      <label className="cd-list">Añadir a la lista
                        <select value={blockId} onChange={(e) => setBlockId(e.target.value)}>
                          <option value="">Solo biblioteca</option>
                          {blocks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                        </select>
                      </label>
                    </form>
                  </fieldset>
                  {note && !running && <p className="hint cd-note">{note}</p>}
                  {found.length > 1 && !running && (
                    <div className="cd-found" role="radiogroup" aria-label="Ediciones encontradas">
                      {found.map((a, i) => (
                        <button key={`${a.source}${a.id}${a.disc}`} type="button" role="radio" aria-checked={picked === i} className={`cd-opt ${picked === i ? "cd-opt-on" : ""}`} onClick={() => apply(disc, found, i)}>
                          <b>{a.album}{a.discs > 1 ? ` (disco ${a.disc})` : ""}</b>
                          <span>{[a.artist, a.year, a.exact ? "disco reconocido" : a.diffSecs !== null ? `±${a.diffSecs.toFixed(1)} s por pista` : ""].filter(Boolean).join(" · ")}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="cd-tracks">
                    <div className="cd-row cd-row-head">
                      <input type="checkbox" aria-label="Marcar todas" disabled={running} checked={count === form.rows.length} onChange={(e) => setForm({ ...form, rows: form.rows.map((r) => ({ ...r, on: e.target.checked })) })} />
                      <span>N.º</span><span>Título</span><span>Artista</span><span>Dur.</span><span />
                    </div>
                    {form.rows.map((r, i) => {
                      const fail = rip?.failed.find((x) => x.number === r.number);
                      const now = running && rip?.number === r.number && !rip.done.includes(r.number) && !fail;
                      return (
                        <div key={r.number} className={`cd-row ${r.on ? "" : "cd-off"}`}>
                          <input type="checkbox" aria-label={`Grabar la pista ${r.number}`} disabled={running} checked={r.on} onChange={(e) => setRow(i, { on: e.target.checked })} />
                          <span>{r.number}</span>
                          <input aria-label={`Título de la pista ${r.number}`} disabled={running} value={r.title} onChange={(e) => setRow(i, { title: e.target.value })} />
                          <input aria-label={`Artista de la pista ${r.number}`} disabled={running} value={r.artist} onChange={(e) => setRow(i, { artist: e.target.value })} />
                          <span>{mmss(r.durationSecs)}</span>
                          <span className="cd-st">
                            {now ? `${Math.round((rip?.fraction ?? 0) * 100)} %`
                              : fail ? <em className="cd-bad" title={fail.error}>Error</em>
                              : rip?.damaged.includes(r.number) ? <em className="cd-warn" title="El disco está dañado en esta pista: escúchala antes de emitirla">Con saltos</em>
                              : rip?.done.includes(r.number) ? <em className="cd-ok">Grabada</em>
                              : r.dup ? <em className="cd-warn" title="Hay una canción con este título y artista en la biblioteca">Ya está</em> : null}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div className="cd-foot">
                  {running ? (
                    <>
                      <progress max={100} value={pct} aria-label="Avance del CD" />
                      <span className="cd-dim">Pista {(rip?.index ?? 0) + 1} de {rip?.total}</span>
                      <button type="button" className="btn btn-sm" onClick={() => void cdCancel()}>Parar</button>
                    </>
                  ) : (
                    <>
                      <span className="cd-dim cd-grow">{falta}</span>
                      <button type="button" className="btn btn-sm" disabled={!st.disc} onClick={() => void cdEject(disc.device).then(() => setOpen(false)).catch((e) => showToast(String(e)))}>Expulsar</button>
                      <button type="button" className="btn btn-sm btn-accent" disabled={!!falta || !st.ready || busy || !st.disc} onClick={() => void start()}>
                        Grabar {count} {count === 1 ? "pista" : "pistas"} en FLAC
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
        </>,
        document.body,
      )}
    </>
  );
}
