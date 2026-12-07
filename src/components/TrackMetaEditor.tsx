import { useState } from "react";
import type { Block, HourWindow, MediaType, Track, TrackLinks, TrackPatch } from "../types";
import { clearTrackCover, pickCoverImage, pickSingleAudioFile, relinkTrack, setTrackBlocks, setTrackCover, trackLinksLookup, trackUrl, updateTrack } from "../api";
import { DeezerSearch } from "./DeezerSearch";
import { NavArrows } from "./NavArrows";
import { ScheduleEditor, newScheduleBlock } from "./ScheduleEditor";
import { Help } from "./Help";
import { PLATFORMS, PlatformIcon, linkOk } from "../platformLinks";
import { languageFlag, languageName } from "../languages";
import { useMediaTypes } from "../mediaTypes";
import { closeOnBackdrop } from "../backdrop";
import { IconLink, IconSearch } from "../icons";

/**
 * Editor de metadatos de una canción (con ‹ › para pasar por una lista).
 * Lo usan el navegador de música del panel y la Librería: se abre encima de
 * la ventana desde la que se pide, sin saltar a otra.
 */

/** Campos que puede rellenar Deezer */
type DzField = "title" | "artist" | "album" | "year" | "genre" | "isrc";

interface EditState {
  id: string;
  title: string;
  artist: string;
  albumArtist: string;
  album: string;
  genre: string;
  year: string;
  isrc: string;
  links: TrackLinks;
  /** Lo que había antes de «Rellenar desde Deezer» (para deshacer campo a campo) */
  dz?: Partial<Record<DzField, string>>;
  /** Carátula anterior a la de Deezer */
  dzCover?: { prev: EditState["coverChange"] };
  tagsText: string;
  language: string;
  disabled: boolean;
  energy: number;
  mood: string;
  themesText: string;
  hours: HourWindow[];
  mediaType: MediaType;
  blocks: string[];
  /** Lista desde la que se abrió (para ‹ › entre canciones) */
  navIds: string[];
  /** Cómo estaba al abrir (para guardar solo si se ha cambiado algo) */
  orig: string;
  busy: boolean;
  /** Caratula actual (ruta) */
  cover: string;
  /** Cambio pendiente: imagen local, URL (Deezer) o quitarla */
  coverChange: { kind: "file" | "url"; source: string } | { kind: "clear" } | null;
}

const isrcOk = (v: string) => /^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(v.replace(/[-\s]/g, "").toUpperCase());

export function TrackMetaEditor({
  trackId,
  navIds,
  tracks,
  blocks,
  languages,
  onClose,
  onSaved,
  showToast,
}: {
  trackId: string;
  navIds: string[];
  tracks: Track[];
  blocks: Block[];
  languages: string[];
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  showToast: (msg: string) => void;
}) {
  const MEDIA_TYPES = useMediaTypes();
  const editKey = (e: Omit<EditState, "orig" | "busy" | "navIds">) =>
    JSON.stringify([e.title, e.artist, e.albumArtist, e.album, e.genre, e.year, e.isrc, e.links, e.tagsText, e.language, e.disabled, e.energy, e.mood, e.themesText, e.hours, e.mediaType, e.blocks, e.coverChange]);
  const makeEdit = (t: Track, navIds: string[]): EditState => {
    const e = {
      id: t.id,
      title: t.title,
      artist: t.artist,
      albumArtist: t.albumArtist ?? "",
      album: t.album,
      genre: t.genre,
      year: t.year,
      isrc: t.isrc ?? "",
      links: { ...(t.links ?? {}) },
      tagsText: t.tags.join(", "),
      language: t.language ?? "",
      disabled: !!t.disabled,
      energy: t.energy ?? 0,
      mood: t.mood ?? "",
      themesText: (t.themes ?? []).join(", "),
      hours: (t.hours ?? []).map((h) => ({ ...h })),
      mediaType: t.mediaType ?? "",
      blocks: [...t.blocks],
      cover: t.cover,
      coverChange: null,
    };
    return { ...e, busy: false, navIds, orig: editKey(e) };
  };

  const [edit, setEdit] = useState<EditState | null>(() => {
    const t = tracks.find((x) => x.id === trackId);
    return t ? makeEdit(t, navIds.includes(trackId) ? navIds : [trackId]) : null;
  });
  const [deezerOpen, setDeezerOpen] = useState(false);

  const [linksBusy, setLinksBusy] = useState(false);
  /** Lo que había antes de Deezer en un campo, con «Deshacer» (si sigue cambiado). */
  const wasDz = (f: DzField) => {
    const prev = edit?.dz?.[f];
    if (!edit || prev === undefined || prev === edit[f]) return null;
    return (
      <span className="field-was" title={prev ? `Antes: ${prev}` : "Antes estaba vacío"}>
        <span className="field-was-v">Antes: {prev ? <em>{prev}</em> : <em>(vacío)</em>}</span>
        <button
          type="button"
          className="link-btn"
          onClick={(e) => {
            e.preventDefault();
            setEdit((s) => (s ? { ...s, [f]: prev } : s));
          }}
        >
          Deshacer
        </button>
      </span>
    );
  };

  /** Guarda; con `next`, en vez de cerrar pasa a esa canción. */
  const saveEdit = async (next?: Track) => {
    if (!edit) return;
    setEdit({ ...edit, busy: true });
    try {
      const patch: TrackPatch = {
        title: edit.title.trim() || "Sin título",
        artist: edit.artist.trim(),
        albumArtist: edit.albumArtist.trim(),
        album: edit.album.trim(),
        genre: edit.genre.trim(),
        year: edit.year.trim(),
        isrc: edit.isrc.replace(/[-\s]/g, "").toUpperCase(),
        links: Object.fromEntries(PLATFORMS.map((p) => [p.key, (edit.links[p.key] ?? "").trim()])) as TrackLinks,
        language: edit.language,
        disabled: edit.disabled,
        energy: edit.energy,
        hours: edit.hours.map((h) => ({ id: h.id, days: h.days, start: h.start, end: h.end })),
        mediaType: edit.mediaType,
        mood: edit.mood.trim(),
        themes: edit.themesText
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        tags: edit.tagsText
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      };
      const note = await updateTrack(edit.id, patch);
      await setTrackBlocks(edit.id, edit.blocks);
      // La caratula va despues: si cambio el album, se guarda en el nuevo.
      const cc = edit.coverChange;
      if (cc?.kind === "clear") await clearTrackCover(edit.id);
      else if (cc) await setTrackCover(edit.id, cc.source);
      await onSaved();
      if (next) {
        setEdit(makeEdit(next, edit.navIds));
        showToast(note || `«${edit.title.trim() || "Sin título"}» guardada`);
      } else {
        onClose();
        showToast(note || "Canción actualizada");
      }
    } catch (e) {
      showToast(`No se pudo guardar: ${String(e)}`);
      setEdit((s) => (s ? { ...s, busy: false } : s));
    }
  };

  /** ‹ › en el editor: guarda (si hay cambios) y pasa a la anterior/siguiente. */
  const editStep = (dir: -1 | 1) => {
    if (!edit || edit.busy) return;
    const i = edit.navIds.indexOf(edit.id);
    const nextId = i >= 0 ? edit.navIds[i + dir] : undefined;
    const t = nextId ? tracks.find((x) => x.id === nextId) : undefined;
    if (!t) return;
    if (editKey(edit) !== edit.orig) void saveEdit(t);
    else setEdit(makeEdit(t, edit.navIds));
  };

  const doRelink = async (id: string) => {
    const path = await pickSingleAudioFile();
    if (!path) return;
    try {
      await relinkTrack(id, path);
      await onSaved();
      onClose();
      showToast("Canción relinkada a un nuevo archivo");
    } catch (e) {
      showToast(`No se pudo reubicar: ${String(e)}`);
    }
  };

  if (!edit) return null;
  return (
    <>
      {edit && deezerOpen && (
        <DeezerSearch
          initialQuery={`${edit.artist} ${edit.title}`.trim()}
          onClose={() => setDeezerOpen(false)}
          onPick={(d) => {
            if (d.coverBig || d.cover) {
              const from = d.coverSource === "apple" ? "Apple Music" : d.coverSource === "spotify" ? "Spotify" : "Deezer";
              showToast(`Carátula de ${from}`);
            }
            setEdit((s) => {
              if (!s) return s;
              const next: Record<DzField, string> = {
                title: d.title || s.title,
                artist: d.artist || s.artist,
                album: d.album || s.album,
                year: d.year || s.year,
                genre: d.genre || s.genre,
                isrc: d.isrc || s.isrc,
              };
              // Se guarda lo de antes de lo que cambia (si ya se usó Deezer, lo original de entonces)
              const dz: Partial<Record<DzField, string>> = { ...s.dz };
              for (const f of Object.keys(next) as DzField[]) {
                if (next[f] !== s[f] && !(f in dz)) dz[f] = s[f];
              }
              const newCover = d.coverBig || d.cover;
              return {
                ...s,
                ...next,
                dz,
                coverChange: newCover ? { kind: "url", source: newCover } : s.coverChange,
                dzCover: newCover ? s.dzCover ?? { prev: s.coverChange } : s.dzCover,
              };
            });
            setDeezerOpen(false);
          }}
          showToast={showToast}
        />
      )}

      {edit && (
        <div className="modal-backdrop" {...closeOnBackdrop(() => onClose())}>
          <div
            className="modal modal-wide"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Editar canción"
          >
            <div className="modal-head">
              <h3>Editar canción</h3>
              <NavArrows ids={edit.navIds} id={edit.id} busy={edit.busy} onStep={editStep} hint="Guarda los cambios y pasa a la" />
              <button type="button" className="ghost-btn" onClick={() => onClose()}>
                Cerrar
              </button>
            </div>
            <div className="modal-body">
              <button
                type="button"
                className="btn btn-sm"
                style={{ alignSelf: "flex-start" }}
                onClick={() => setDeezerOpen(true)}
                title="Buscar esta canción en Deezer y rellenar sus datos"
              >
                <IconSearch size={14} />
                Rellenar desde Deezer
              </button>
              {(edit.dz && Object.keys(edit.dz).some((f) => edit.dz![f as DzField] !== edit[f as DzField])) || edit.dzCover ? (
                <div className="dz-summary">
                  <span>Datos de Deezer aplicados: lo cambiado se marca en cada campo.</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      setEdit((s) =>
                        s
                          ? {
                              ...s,
                              ...(s.dz as Partial<Record<DzField, string>>),
                              coverChange: s.dzCover ? s.dzCover.prev : s.coverChange,
                              dz: undefined,
                              dzCover: undefined,
                            }
                          : s,
                      )
                    }
                  >
                    Deshacer todo
                  </button>
                </div>
              ) : null}
              <div className="edit-cover">
                <div className="edit-cover-img">
                  {(() => {
                    const cc = edit.coverChange;
                    const src =
                      cc?.kind === "clear"
                        ? ""
                        : cc?.kind === "url"
                          ? cc.source
                          : cc?.kind === "file"
                            ? trackUrl({ file: cc.source })
                            : edit.cover
                              ? trackUrl({ file: edit.cover })
                              : "";
                    return src ? <img src={src} alt="Carátula" /> : <span className="hint">Sin carátula</span>;
                  })()}
                </div>
                <div className="edit-cover-actions">
                  <span className="field-label">Carátula</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={async () => {
                      const path = await pickCoverImage();
                      if (path) setEdit((s) => (s ? { ...s, coverChange: { kind: "file", source: path } } : s));
                    }}
                  >
                    Cambiar…
                  </button>
                  {(edit.cover || (edit.coverChange && edit.coverChange.kind !== "clear")) && (
                    <button
                      type="button"
                      className="ghost-btn ghost-danger"
                      onClick={() => setEdit((s) => (s ? { ...s, coverChange: { kind: "clear" } } : s))}
                    >
                      Quitar
                    </button>
                  )}
                  <span className="hint">Se aplica a todo el álbum.</span>
                  {edit.dzCover && edit.coverChange?.kind === "url" && (
                    <span className="field-was">
                      Carátula de Deezer
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => setEdit((s) => (s && s.dzCover ? { ...s, coverChange: s.dzCover.prev, dzCover: undefined } : s))}
                      >
                        Deshacer
                      </button>
                    </span>
                  )}
                </div>
              </div>
              <div className="field-row">
                <label className="field">
                  <span className="field-label">Título</span>
                  <input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
                  {wasDz("title")}
                </label>
              </div>
              <div className="field-row">
                <label className="field">
                  <span className="field-label">Artista</span>
                  <input
                    value={edit.artist}
                    placeholder="Todos, separados por comas"
                    onChange={(e) => setEdit({ ...edit, artist: e.target.value })}
                  />
                  {wasDz("artist")}
                </label>
                <button
                  type="button"
                  className="ghost-btn swap-artists"
                  title="Intercambiar Artista y Artista del álbum"
                  aria-label="Intercambiar Artista y Artista del álbum"
                  onClick={() => setEdit({ ...edit, artist: edit.albumArtist, albumArtist: edit.artist })}
                >
                  ⇄
                </button>
                <label className="field">
                  <span className="field-label">Artista del álbum</span>
                  <input
                    value={edit.albumArtist}
                    placeholder={edit.artist.split(",")[0]?.trim() || "El principal del disco"}
                    onChange={(e) => setEdit({ ...edit, albumArtist: e.target.value })}
                  />
                </label>
              </div>
              <div className="field-row">
                <label className="field">
                  <span className="field-label">Álbum</span>
                  <input value={edit.album} onChange={(e) => setEdit({ ...edit, album: e.target.value })} />
                  {wasDz("album")}
                </label>
                <label className="field">
                  <span className="field-label">Estilo</span>
                  <input value={edit.genre} onChange={(e) => setEdit({ ...edit, genre: e.target.value })} />
                  {wasDz("genre")}
                </label>
                <label className="field field-year">
                  <span className="field-label">Año</span>
                  <input value={edit.year} onChange={(e) => setEdit({ ...edit, year: e.target.value })} />
                  {wasDz("year")}
                </label>
                <label className="field field-isrc">
                  <span className="field-label">ISRC</span>
                  <input
                    value={edit.isrc}
                    maxLength={15}
                    placeholder="ESA011900123"
                    spellCheck={false}
                    className={edit.isrc && !isrcOk(edit.isrc) ? "input-bad" : ""}
                    title="Código ISRC: 2 letras (país), 3 letras o cifras (registrante) y 7 cifras. Los guiones se quitan al guardar."
                    onChange={(e) => setEdit({ ...edit, isrc: e.target.value.toUpperCase() })}
                  />
                  {wasDz("isrc")}
                </label>
              </div>
              <fieldset className="fieldset plinks-edit">
                <legend>
                  Escuchar en
                  <button
                    type="button"
                    className="btn btn-sm plinks-find"
                    disabled={linksBusy}
                    title="Busca los enlaces que faltan: Deezer → Odesli (song.link); si no, Apple Music (iTunes), Spotify y YouTube (estas dos con clave en la pestaña IA), y Odesli desde el enlace que aparezca. Si falta alguno, el aviso dice por qué"
                    onClick={() => {
                      const id = edit.id;
                      setLinksBusy(true);
                      void trackLinksLookup(id)
                        .then(({ links: found, notes }) => {
                          setEdit((s) => {
                            if (!s || s.id !== id) return s;
                            const links = { ...s.links };
                            let n = 0;
                            for (const p of PLATFORMS) if (!links[p.key]?.trim() && found[p.key]) { links[p.key] = found[p.key]; n++; }
                            const why = notes.length ? ` · ${notes.join(" · ")}` : "";
                            showToast((n ? `${n} enlace${n === 1 ? "" : "s"} encontrado${n === 1 ? "" : "s"}` : "No se han encontrado enlaces nuevos") + why);
                            return { ...s, links };
                          });
                        })
                        .catch((e) => showToast(String(e)))
                        .finally(() => setLinksBusy(false));
                    }}
                  >
                    {linksBusy ? "Buscando…" : "Buscar enlaces"}
                  </button>
                </legend>
                <div className="plinks-grid">
                  {PLATFORMS.map((p) => (
                    <label key={p.key} className="plinks-field" title={p.name}>
                      <span className="plinks-ico" style={{ color: p.color }}><PlatformIcon k={p.key} /></span>
                      <input
                        value={edit.links[p.key] ?? ""}
                        placeholder={p.placeholder}
                        spellCheck={false}
                        className={linkOk(p.key, edit.links[p.key] ?? "") ? "" : "input-bad"}
                        onChange={(e) => setEdit({ ...edit, links: { ...edit.links, [p.key]: e.target.value } })}
                      />
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="field-row">
                <label className="field" title="Solo la música sale en la vista Música, en el AutoDJ general y en OmniCaster Music">
                  <span className="field-label">Tipo de medio</span>
                  <select value={edit.mediaType} onChange={(e) => setEdit({ ...edit, mediaType: e.target.value as MediaType })}>
                    {MEDIA_TYPES.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Idioma</span>
                  <select value={edit.language} onChange={(e) => setEdit({ ...edit, language: e.target.value })}>
                    <option value="">Sin indicar</option>
                    {[...new Set([...languages, ...(edit.language ? [edit.language] : [])])].map((c) => (
                      <option key={c} value={c}>
                        {languageFlag(c)} {languageName(c)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="field">
                <span className="field-label">Etiquetas</span>
                <input
                  value={edit.tagsText}
                  placeholder="separadas por comas: navidad, instrumental"
                  onChange={(e) => setEdit({ ...edit, tagsText: e.target.value })}
                />
              </label>
              <div className="field-row">
                <label className="field">
                  <span className="field-label">Energía (IA)</span>
                  <select value={edit.energy} onChange={(e) => setEdit({ ...edit, energy: Number(e.target.value) })}>
                    <option value={0}>Sin datos</option>
                    <option value={1}>1 · Muy tranquila</option>
                    <option value={2}>2 · Suave</option>
                    <option value={3}>3 · Media</option>
                    <option value={4}>4 · Animada</option>
                    <option value={5}>5 · Muy enérgica</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Mood (IA)</span>
                  <input value={edit.mood} placeholder="adoración íntima, festiva…" onChange={(e) => setEdit({ ...edit, mood: e.target.value })} />
                </label>
              </div>
              <label className="field">
                <span className="field-label">Temas de la letra (IA)</span>
                <input
                  value={edit.themesText}
                  placeholder="separados por comas: gratitud, esperanza, familia"
                  onChange={(e) => setEdit({ ...edit, themesText: e.target.value })}
                />
              </label>
              <label className="check-field">
                <input
                  type="checkbox"
                  checked={edit.hours.length > 0}
                  onChange={(e) =>
                    setEdit({
                      ...edit,
                      hours: e.target.checked ? [{ ...newScheduleBlock("stream"), start: "06:00", end: "22:00" }].map((b) => ({ id: b.id, days: b.days, start: b.start ?? "06:00", end: b.end ?? "22:00" })) : [],
                    })
                  }
                />
                Solo a ciertas horas (el AutoDJ no la pone fuera de estas franjas)
              </label>
              {edit.hours.length > 0 && (
                <ScheduleEditor
                  mode="stream"
                  blocks={edit.hours.map((h) => ({ id: h.id, days: h.days, times: [], start: h.start, end: h.end }))}
                  onChange={(blocks) =>
                    setEdit({ ...edit, hours: blocks.map((b) => ({ id: b.id, days: b.days, start: b.start ?? "06:00", end: b.end ?? "22:00" })) })
                  }
                />
              )}
              <label className="check" title="Sigue en la biblioteca, pero no suena aunque esté en una lista o en un evento, y el AutoDJ no la elige">
                <input type="checkbox" checked={edit.disabled} onChange={(e) => setEdit({ ...edit, disabled: e.target.checked })} />
                Desactivada: no suena aunque esté en una lista o en un evento
              </label>

              <div className="field">
                <span className="field-label">Listas</span>
                <div className="edit-blocks">
                  {blocks.length === 0 && (
                    <Help>Crea listas en la pestaña «Listas» para clasificar esta canción.</Help>
                  )}
                  {blocks.map((b) => {
                    const on = edit.blocks.includes(b.id);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        className={`chip chip-toggle ${on ? "chip-on" : ""}`}
                        onClick={() =>
                          setEdit({
                            ...edit,
                            blocks: on ? edit.blocks.filter((x) => x !== b.id) : [...edit.blocks, b.id],
                          })
                        }
                      >
                        {b.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="edit-actions">
                {edit.busy ? (
                  <span className="hint">Trabajando…</span>
                ) : (
                  <>
                    <button type="button" className="btn btn-sm" onClick={() => void doRelink(edit.id)}>
                      <IconLink size={13} /> Reubicar archivo
                    </button>
                    <span className="spacer" />
                    <button type="button" className="btn btn-sm" onClick={() => void saveEdit()}>
                      Guardar
                    </button>
                  </>
                )}
              </div>
              <Help>
                La canción vive en la biblioteca aunque su archivo se mueva o desaparezca:
                con «Reubicar archivo» la vuelves a conectar.
              </Help>
            </div>
          </div>
        </div>
      )}

    </>
  );
}
