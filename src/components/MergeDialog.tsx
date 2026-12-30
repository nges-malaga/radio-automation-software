import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { Block, Track } from "../types";
import { closeOnBackdrop } from "../backdrop";
import { IconX } from "../icons";
import { qualityBadge, qualityScore } from "./MusicBrowser";
import { coverSrc } from "./MusicGallery";
import { languageName } from "../languages";
import { mediaTypeLabel } from "../mediaTypes";
import { linksCount } from "../platformLinks";

/**
 * Fusionar duplicados: se elige, dato a dato, de qué ficha sale cada cosa
 * (el archivo de audio, los cortes, el título, la portada…). Listas,
 * etiquetas y enlaces se suman. Lo que apuntaba a las descartadas (listas de
 * reproducción, campañas, eventos, historial) pasa a la que queda.
 */

const fmtTime = (s: number) => {
  if (!Number.isFinite(s) || s <= 0) return "0:00";
  const m = Math.floor(s / 60);
  return `${m}:${Math.floor(s % 60)
    .toString()
    .padStart(2, "0")}`;
};

const hasCuts = (t: Track) => t.trimManual || t.analyzedAt > 0 || t.introPoint > 0 || t.mixPoint > 0 || t.fadeOutStart > 0 || (t.outroPoint ?? 0) > 0;

function cutsText(t: Track): ReactNode {
  if (!hasCuts(t)) return <em className="mg-muted">Sin cortes</em>;
  const end = t.trimEnd ?? t.durationSecs;
  return (
    <>
      <span>
        {fmtTime(t.trimStart)} → {fmtTime(end)}
      </span>
      <span className="mg-muted">
        {[t.introPoint > 0 && `intro ${fmtTime(t.introPoint)}`, (t.outroPoint ?? 0) > 0 && `outro ${fmtTime(t.outroPoint ?? 0)}`, t.mixPoint > 0 && `mix ${fmtTime(t.mixPoint)}`, t.fadeOutStart > 0 && `fade ${fmtTime(t.fadeOutStart)}`]
          .filter(Boolean)
          .join(" · ") || "sin marcas"}
      </span>
      <span className={t.trimManual ? "mg-tag mg-tag-on" : "mg-tag"}>{t.trimManual ? "a mano" : t.markersAuto ? "automáticos" : "del análisis"}</span>
    </>
  );
}

interface Field {
  id: string;
  label: string;
  /** Texto para comparar (iguales = no se pregunta) */
  key: (t: Track) => string;
  show: (t: Track) => ReactNode;
}

const txt = (v: string | undefined) => (v && v.trim() ? v : "");
const plain = (get: (t: Track) => string | undefined) => (t: Track) =>
  txt(get(t)) ? <span>{get(t)}</span> : <em className="mg-muted">vacío</em>;

const FIELDS: Field[] = [
  { id: "title", label: "Título", key: (t) => txt(t.title), show: plain((t) => t.title) },
  { id: "artist", label: "Artista", key: (t) => txt(t.artist), show: plain((t) => t.artist) },
  { id: "album", label: "Álbum", key: (t) => txt(t.album), show: plain((t) => t.album) },
  { id: "albumArtist", label: "Artista del álbum", key: (t) => txt(t.albumArtist), show: plain((t) => t.albumArtist) },
  { id: "genre", label: "Estilo", key: (t) => txt(t.genre), show: plain((t) => t.genre) },
  { id: "year", label: "Año", key: (t) => txt(t.year), show: plain((t) => t.year) },
  { id: "isrc", label: "ISRC", key: (t) => txt(t.isrc), show: plain((t) => t.isrc) },
  {
    id: "language",
    label: "Idioma",
    key: (t) => txt(t.language),
    show: (t) => (t.language ? <span>{languageName(t.language)}</span> : <em className="mg-muted">sin indicar</em>),
  },
  {
    id: "mediaType",
    label: "Tipo",
    key: (t) => t.mediaType ?? "",
    show: (t) => <span>{t.mediaType ? mediaTypeLabel(t.mediaType) : "Música"}</span>,
  },
  {
    id: "hours",
    label: "Horario",
    key: (t) => JSON.stringify(t.hours ?? []),
    show: (t) => (t.hours?.length ? <span>{t.hours.length} franja(s)</span> : <em className="mg-muted">siempre</em>),
  },
  {
    id: "ai",
    label: "Energía y ambiente",
    key: (t) => `${t.energy ?? 0}|${t.mood ?? ""}|${(t.themes ?? []).join(",")}`,
    show: (t) =>
      (t.energy ?? 0) > 0 || t.mood ? (
        <span>
          {(t.energy ?? 0) > 0 ? `${"●".repeat(t.energy!)} ` : ""}
          {t.mood}
        </span>
      ) : (
        <em className="mg-muted">sin analizar</em>
      ),
  },
];

/** Lo mejor de cada ficha, para empezar. */
function defaults(list: Track[]): Record<string, string> {
  const usable = list.filter((t) => !t.missing);
  const audio = [...(usable.length ? usable : list)].sort((a, b) => qualityScore(b) - qualityScore(a))[0];
  const picks: Record<string, string> = { audio: audio.id };
  // Cortes: los hechos a mano mandan; si no, los del archivo que se queda.
  const manual = list.filter((t) => t.trimManual);
  picks.cuts = manual.find((t) => t.id === audio.id)?.id ?? manual[0]?.id ?? (hasCuts(audio) ? audio.id : list.find(hasCuts)?.id ?? audio.id);
  const filled = (f: Field, t: Track) => !["", "[]", "0||"].includes(f.key(t));
  for (const f of FIELDS) {
    if (filled(f, audio)) {
      picks[f.id] = audio.id;
      continue;
    }
    // La más completa (texto más largo) de las que tienen algo.
    const withVal = list.filter((t) => filled(f, t));
    withVal.sort((a, b) => f.key(b).length - f.key(a).length);
    picks[f.id] = withVal[0]?.id ?? audio.id;
  }
  return picks;
}

export function MergeDialog({
  tracks: all,
  initial,
  blocks,
  onClose,
  onMerge,
}: {
  tracks: Track[];
  /** Las que entran al abrir (las seleccionadas); sin indicar = todas */
  initial?: string[];
  blocks: Block[];
  onClose: () => void;
  onMerge: (keep: string, drop: string[], picks: Record<string, string>) => Promise<void>;
}) {
  // Qué copias entran en la fusión (se puede quitar o volver a poner cada una).
  const [inc, setInc] = useState<Set<string>>(() => {
    const ok = (initial ?? []).filter((id) => all.some((t) => t.id === id));
    return new Set(ok.length >= 2 ? ok : all.map((t) => t.id));
  });
  const tracks = useMemo(() => all.filter((t) => inc.has(t.id)), [all, inc]);
  const [chosen, setPicks] = useState<Record<string, string>>({});
  // Portadas: tamaño en píxeles y en disco de cada una (se mide al cargarlas).
  const [cov, setCov] = useState<Record<string, { w: number; h: number; kb?: number }>>({});
  const coverInfo = (id: string, src: string, img: HTMLImageElement) => {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    setCov((c) => ({ ...c, [id]: { ...c[id], w, h } }));
    void fetch(src)
      .then((r) => r.blob())
      .then((b) => setCov((c) => ({ ...c, [id]: { ...(c[id] ?? { w, h }), kb: Math.round(b.size / 1024) } })))
      .catch(() => undefined);
  };
  // Lo elegido a mano, si sigue dentro; si no, lo mejor de las que entran.
  const picks = useMemo(() => {
    const d = defaults(tracks.length ? tracks : all);
    // Portada: la de más resolución de las que entran (si no se ha elegido otra).
    const withCover = tracks.filter((t) => t.cover && cov[t.id]);
    if (withCover.length) {
      d.cover = withCover.reduce((a, b) => (cov[b.id].w * cov[b.id].h > cov[a.id].w * cov[a.id].h ? b : a)).id;
    } else d.cover = (tracks.find((t) => t.cover) ?? tracks[0] ?? all[0]).id;
    for (const [k, v] of Object.entries(chosen)) if (inc.has(v)) d[k] = v;
    return d;
  }, [tracks, all, chosen, inc, cov]);
  const toggleInc = (id: string) =>
    setInc((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const byId = useMemo(() => new Map(all.map((t) => [t.id, t])), [all]);
  const audio = byId.get(picks.audio) ?? tracks[0] ?? all[0];
  const cuts = byId.get(picks.cuts) ?? audio;
  const differ = FIELDS.filter((f) => new Set(tracks.map(f.key)).size > 1);
  const same = FIELDS.filter((f) => !differ.includes(f));
  const cutsOther = cuts.id !== audio.id && Math.abs(cuts.durationSecs - audio.durationSecs) > 1.5;

  const blockNames = useMemo(() => {
    const ids = new Set(tracks.flatMap((t) => t.blocks));
    return blocks.filter((b) => ids.has(b.id)).map((b) => b.name);
  }, [tracks, blocks]);
  const tags = useMemo(() => {
    const out: string[] = [];
    for (const t of tracks) for (const g of t.tags) if (!out.some((x) => x.toLowerCase() === g.toLowerCase())) out.push(g);
    return out;
  }, [tracks]);
  const links = useMemo(() => {
    const m: Record<string, string> = {};
    for (const t of [audio, ...tracks]) for (const [k, v] of Object.entries(t.links ?? {})) if (v && !m[k]) m[k] = v;
    return linksCount(m as Track["links"]);
  }, [tracks, audio]);

  const pick = (field: string, id: string) => setPicks((p) => ({ ...p, [field]: id }));
  const cols = { gridTemplateColumns: `130px repeat(${all.length}, minmax(150px, 1fr))` };

  const cell = (field: string, t: Track, body: ReactNode) => (
    <button
      key={t.id}
      type="button"
      className={`mg-cell ${inc.has(t.id) && picks[field] === t.id ? "mg-cell-on" : ""} ${inc.has(t.id) ? "" : "mg-cell-out"}`}
      onClick={() => pick(field, t.id)}
      disabled={!inc.has(t.id)}
      aria-pressed={picks[field] === t.id}
    >
      <span className="mg-radio" aria-hidden="true" />
      <span className="mg-val">{body}</span>
    </button>
  );

  const run = async () => {
    setBusy(true);
    setErr("");
    try {
      await onMerge(
        audio.id,
        tracks.filter((t) => t.id !== audio.id).map((t) => t.id),
        picks,
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" {...closeOnBackdrop(busy ? () => undefined : onClose)}>
      <div className="modal mg-modal" role="dialog" aria-modal="true" aria-label="Fusionar duplicados">
        <div className="modal-head">
          <h3>{tracks.length === all.length ? `Fusionar ${all.length} canciones en una` : `Fusionar ${tracks.length} de ${all.length} copias en una`}</h3>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Cerrar">
            <IconX size={14} />
          </button>
        </div>
        <div className="mg-body">
          <p className="mg-help">
            Marca arriba qué copias entran y toca en cada fila lo que quieres conservar. La ficha que queda es la del <b>archivo de audio</b> elegido; las demás salen de la
            biblioteca (los archivos no se borran del disco).
          </p>
          <div className="mg-grid" style={cols}>
            <span className="mg-label" />
            {all.map((t, i) => (
              <label key={t.id} className={`mg-colhead ${inc.has(t.id) ? "" : "mg-col-out"}`} title={t.file}>
                <span className="mg-inc">
                  <input type="checkbox" checked={inc.has(t.id)} onChange={() => toggleInc(t.id)} />
                  Copia {i + 1}
                  {!inc.has(t.id) && <em> · no entra</em>}
                </span>
                <small>{t.file.replace(/\\/g, "/").split("/").pop()}</small>
              </label>
            ))}

            <span className="mg-label">
              Archivo de audio
              <small>la ficha que queda</small>
            </span>
            {all.map((t) =>
              cell(
                "audio",
                t,
                <>
                  <span>
                    {(t.format || "?").toUpperCase()} {qualityBadge(t)}
                  </span>
                  <span className="mg-muted">
                    {[t.audioKbps ? `${t.audioKbps} kbps` : "", t.audioRate ? `${(t.audioRate / 1000).toFixed(1)} kHz` : "", t.audioBits ? `${t.audioBits} bits` : ""]
                      .filter(Boolean)
                      .join(" · ") || "calidad sin leer"}
                  </span>
                  <span className="mg-muted">
                    {fmtTime(t.durationSecs)}
                    {t.lufs != null ? ` · ${t.lufs.toFixed(1)} LUFS` : " · sin analizar"}
                  </span>
                  {t.missing && <span className="mg-tag mg-tag-bad">archivo no disponible</span>}
                </>,
              ),
            )}

            <span className="mg-label">
              Cortes
              <small>inicio, final, intro, mix y fade</small>
            </span>
            {all.map((t) => cell("cuts", t, cutsText(t)))}

            {all.some((t) => t.cover) && (
              <>
                <span className="mg-label">
                  Portada
                  <small>se aplica al álbum</small>
                </span>
                {all.map((t) =>
                  cell(
                    "cover",
                    t,
                    t.cover ? (
                      <span className="mg-cover-box">
                        <img
                          className="mg-cover"
                          src={coverSrc(t.cover)}
                          alt=""
                          draggable={false}
                          onLoad={(e) => coverInfo(t.id, coverSrc(t.cover), e.currentTarget)}
                        />
                        <span className="mg-muted">
                          {cov[t.id] ? `${cov[t.id].w} × ${cov[t.id].h}` : "…"}
                          {cov[t.id]?.kb != null && (
                            <>
                              <br />
                              {cov[t.id].kb! >= 1024 ? `${(cov[t.id].kb! / 1024).toFixed(1)} MB` : `${cov[t.id].kb} KB`}
                            </>
                          )}
                        </span>
                      </span>
                    ) : (
                      <em className="mg-muted">Sin portada</em>
                    ),
                  ),
                )}
              </>
            )}

            {differ.map((f) => (
              <FieldRow key={f.id} f={f}>
                {all.map((t) => cell(f.id, t, f.show(t)))}
              </FieldRow>
            ))}
          </div>

          {cutsOther && (
            <p className="mg-warn">
              Los cortes son de otra copia con distinta duración ({fmtTime(cuts.durationSecs)} frente a {fmtTime(audio.durationSecs)}). Revisa los
              marcadores después de fusionar.
            </p>
          )}
          {audio.lufs == null && (
            <p className="mg-warn">El archivo elegido aún no tiene el volumen analizado: analízalo después de fusionar.</p>
          )}
          {same.length > 0 && <p className="mg-muted mg-same">Iguales en todas: {same.map((f) => f.label.toLowerCase()).join(", ")}.</p>}

          <div className="mg-sum">
            <div>
              <b>Listas</b> (se suman): {blockNames.length ? blockNames.join(", ") : <em className="mg-muted">ninguna</em>}
            </div>
            <div>
              <b>Etiquetas</b> (se suman): {tags.length ? tags.join(", ") : <em className="mg-muted">ninguna</em>}
            </div>
            <div>
              <b>Enlaces</b> (se suman): {links} de 6
            </div>
            <div className="mg-muted">
              Las listas de reproducción, campañas, eventos y el historial de emisión que usaban las copias descartadas pasan a la que queda.
            </div>
          </div>
          {err && <p className="mg-warn">{err}</p>}
        </div>
        <div className="mg-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button type="button" className="btn btn-accent" onClick={() => void run()} disabled={busy || tracks.length < 2}>
            {busy ? "Fusionando…" : tracks.length < 2 ? "Marca al menos dos" : `Fusionar ${tracks.length} en una`}
          </button>
        </div>
      </div>
    </div>
  );
}

function FieldRow({ f, children }: { f: Field; children: ReactNode }) {
  return (
    <>
      <span className="mg-label">{f.label}</span>
      {children}
    </>
  );
}
