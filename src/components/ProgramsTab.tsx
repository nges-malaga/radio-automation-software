import { Advanced } from "./Advanced";
import { ArchiveFields } from "./ArchiveFields";
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { VIDEO_EXTENSIONS, deleteProgramCover, importProgramCover, importProgramImage, isVideoFile, pickAnyFolder, pickImageFile, playUrl, trackUrl } from "../api";
import { IconChevron, IconNote, IconPlus, IconTrash } from "../icons";
import { LIVE_CHECK_DEFAULTS, LIVE_RECORD_DEFAULTS, type Block, type LiveRecordSettings, type Program, type Settings } from "../types";
import { Help } from "./Help";
import { ScheduleEditor } from "./ScheduleEditor";
import { scheduleSummary } from "../livecheck";

interface ProgramsTabProps {
  settings: Settings;
  /** Listas de la biblioteca (para elegir dónde van las grabaciones) */
  blocks?: Block[];
  onChange: (s: Settings) => void;
  showToast: (msg: string) => void;
  /** Prepara un vídeo como cartela del programa (lo hace la ventana principal) */
  onScreenVideo?: (id: string, path: string) => Promise<unknown>;
}

function newProgram(): Program {
  return {
    id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: "",
    subtitle: "",
    cover: "",
    startsAt: "",
    enabled: true,
  };
}

/**
 * Programas de emisión: se preparan con antelación (título, portada y hora
 * de inicio). En modo LIVE, el programa seleccionado sustituye los metadatos
 * de la canción que suena.
 *
 * La lista va compacta (una línea por programa); se despliega uno para
 * editarlo y se reordenan arrastrando el asa. Los nuevos se añaden arriba.
 */
export function ProgramsTab({ settings, blocks = [], onChange, showToast, onScreenVideo }: ProgramsTabProps) {
  // Vídeos de cartela preparándose: programa → 0..1
  const [jobs, setJobs] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!onScreenVideo) return;
    const off = listen<{ id: string; fraction: number; error: string }>("slate://progress", ({ payload: p }) => {
      setJobs((prev) => {
        const next = { ...prev };
        if (p.fraction >= 1) delete next[p.id];
        else next[p.id] = p.fraction;
        return next;
      });
      if (p.error) showToast(`No se pudo preparar el vídeo: ${p.error}`);
      else if (p.fraction >= 1) showToast("Cartela en vídeo lista");
    });
    return () => void off.then((f) => f());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const programs = settings.programs ?? [];
  const [open, setOpen] = useState<Set<string>>(new Set());
  // Orden provisional mientras se arrastra; se guarda una sola vez al soltar.
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const topRef = useRef<HTMLDivElement | null>(null);

  const byId = new Map(programs.map((program) => [program.id, program]));
  const rec = { ...LIVE_RECORD_DEFAULTS, ...(settings.liveRecord ?? {}) };
  const chk = { ...LIVE_CHECK_DEFAULTS, ...(settings.liveCheck ?? {}) };
  const setChk = (patch: Partial<typeof chk>) => onChange({ ...settings, liveCheck: { ...chk, ...patch } });
  const setRec = (patch: Partial<LiveRecordSettings>) => onChange({ ...settings, liveRecord: { ...rec, ...patch } });
  const now = new Date();
  const example = (rec.nameTemplate.trim() || LIVE_RECORD_DEFAULTS.nameTemplate)
    .replace("{programa}", programs[0]?.name || "Mi programa")
    .replace("{subtitulo}", programs[0]?.subtitle || "")
    .replace("{fecha}", now.toISOString().slice(0, 10))
    .replace("{hora}", `${String(now.getHours()).padStart(2, "0")}.${String(now.getMinutes()).padStart(2, "0")}`)
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const shown = dragOrder
    ? dragOrder.flatMap((id) => {
        const program = byId.get(id);
        return program ? [program] : [];
      })
    : programs;

  const update = (id: string, patch: Partial<Program>) => {
    onChange({
      ...settings,
      programs: programs.map((program) =>
        program.id === id ? { ...program, ...patch } : program,
      ),
    });
  };

  // La ficha se edita en borrador: nada se guarda hasta pulsar «Guardar».
  const [drafts, setDrafts] = useState<Map<string, Program>>(new Map());
  const edit = (base: Program, patch: Partial<Program>) =>
    setDrafts((prev) => new Map(prev).set(base.id, { ...(prev.get(base.id) ?? base), ...patch }));
  // La portada y la cartela se guardan al elegirlas: manda lo guardado.
  const draftOf = (program: Program): Program | undefined => {
    const d = drafts.get(program.id);
    return d && { ...d, cover: program.cover, ...("image" in program || "image" in d ? { image: program.image } : {}) };
  };
  const dirty = (program: Program) => {
    const d = draftOf(program);
    return !!d && JSON.stringify(d) !== JSON.stringify(program);
  };
  const discard = (id: string) =>
    setDrafts((prev) => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  const save = (program: Program) => {
    const d = draftOf(program);
    if (!d) return;
    const blocks = (d.schedules ?? []).filter((b) => b.days.length && b.start && b.end);
    // «Empieza a las» ya no se edita: sale de la primera franja.
    update(program.id, { ...d, schedules: blocks, startsAt: blocks[0]?.start ?? (blocks.length ? "" : d.startsAt) });
    discard(program.id);
    showToast(`Programa «${d.name.trim() || "sin título"}» guardado`);
  };

  const toggle = (id: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // El programa nuevo va arriba, desplegado, y la ventana sube para verlo
  // aunque se estuviera mirando el final de la lista.
  const add = () => {
    const program = newProgram();
    onChange({ ...settings, programs: [program, ...programs] });
    setOpen((prev) => new Set(prev).add(program.id));
    window.requestAnimationFrame(() => {
      topRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
  };

  const remove = async (program: Program) => {
    if (!window.confirm(`¿Eliminar el programa «${program.name.trim() || "sin título"}»? No se puede deshacer.`)) return;
    discard(program.id);
    for (const file of [program.cover, program.image]) {
      if (file) await deleteProgramCover(file).catch(() => undefined); // la imagen ya no está
    }
    const rest = programs.filter((item) => item.id !== program.id);
    onChange({
      ...settings,
      programs: rest,
      liveProgramId: settings.liveProgramId === program.id ? "" : settings.liveProgramId,
    });
    showToast(`Programa «${program.name || "sin título"}» eliminado`);
  };

  const pickCover = async (program: Program) => {
    try {
      const picked = await pickImageFile();
      if (!picked) return;
      const cover = await importProgramCover(picked);
      if (program.cover && program.cover !== cover) {
        void deleteProgramCover(program.cover).catch(() => undefined);
      }
      update(program.id, { cover });
      setDrafts((prev) => (prev.has(program.id) ? new Map(prev).set(program.id, { ...prev.get(program.id)!, cover }) : prev));
      showToast("Portada guardada");
    } catch (error) {
      showToast(`No se pudo guardar la portada: ${String(error)}`);
    }
  };

  // Imagen de pantalla: como la portada, se guarda al elegirla.
  const setImage = (program: Program, image: string) => {
    if (program.image && program.image !== image) void deleteProgramCover(program.image).catch(() => undefined);
    update(program.id, { image });
    setDrafts((prev) => (prev.has(program.id) ? new Map(prev).set(program.id, { ...prev.get(program.id)!, image }) : prev));
  };
  const pickScreen = async (program: Program) => {
    try {
      const picked = await pickImageFile(
        "Cartela del programa (1920×1080)",
        ["png", "jpg", "jpeg", "webp", ...(onScreenVideo ? VIDEO_EXTENSIONS : [])],
        onScreenVideo ? "Imagen o vídeo" : "Imagen",
      );
      if (!picked) return;
      if (onScreenVideo && isVideoFile(picked)) {
        setJobs((prev) => ({ ...prev, [program.id]: 0 }));
        await onScreenVideo(program.id, picked).catch((e) => {
          setJobs(({ [program.id]: _, ...rest }) => rest);
          throw e;
        });
        return;
      }
      const { path, width, height } = await importProgramImage(picked);
      setImage(program, path);
      showToast(
        !width || (width === 1920 && height === 1080)
          ? "Cartela guardada"
          : width < 1920 && height < 1080
            ? `La imagen es de ${width}×${height}: se ha ampliado a 1920×1080 y puede verse borrosa`
            : `Cartela guardada (de ${width}×${height} a 1920×1080)`,
      );
    } catch (error) {
      showToast(`No se pudo guardar la cartela: ${String(error)}`);
    }
  };

  // ---- reordenar arrastrando el asa (con el puntero, no con arrastrar y soltar
  // del navegador, que la ventana de la app intercepta para los archivos) ----

  const gripDown = (e: React.PointerEvent<HTMLElement>, id: string) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragId(id);
    setDragOrder(programs.map((program) => program.id));
  };

  const gripMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!dragId || !dragOrder) return;
    const others = dragOrder.filter((id) => id !== dragId);
    let index = 0;
    for (const id of others) {
      const rect = rowRefs.current.get(id)?.getBoundingClientRect();
      if (rect && e.clientY > rect.top + rect.height / 2) index += 1;
    }
    const next = [...others.slice(0, index), dragId, ...others.slice(index)];
    if (next.some((id, i) => id !== dragOrder[i])) setDragOrder(next);
  };

  const gripUp = (e: React.PointerEvent<HTMLElement>) => {
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ya soltado */
    }
    if (dragOrder && dragOrder.some((id, i) => id !== programs[i]?.id)) {
      onChange({
        ...settings,
        programs: dragOrder.flatMap((id) => {
          const program = byId.get(id);
          return program ? [program] : [];
        }),
      });
    }
    setDragId(null);
    setDragOrder(null);
  };

  return (
    <>
      <div ref={topRef} />
      <fieldset className="fieldset">
        <legend>Programas</legend>
        <Help>
          Prepara aquí los programas con antelación: título, portada y hora de inicio. Con el
          modo LIVE activado, la barra auxiliar muestra el programa que está en antena y sus
          metadatos sustituyen a los de la canción (archivo nowplaying y portada). Arrastra el asa
          para ordenarlos y despliega uno para editarlo.
        </Help>
        {programs.length === 0 && (
          <Help>Todavía no hay programas. Crea el primero para poder usarlo en directo.</Help>
        )}
      </fieldset>

      <fieldset className="fieldset">
        <legend>Control de presencia en directo</legend>
        <Help>
          Hombre muerto («¿Sigues ahí?»): con LIVE activado no salta dentro del horario del programa en
          directo. Pasados 10 minutos de su final (o a los 60 minutos de empezar, si el programa no tiene
          horario) aparece en una ventana propia, siempre encima de todo, y también en el mando del móvil, con
          una cuenta atrás y un pitido por los altavoces del PC. Si se contesta «Continuar», vuelve a preguntar
          cada 15 minutos. Si nadie contesta, se sale del LIVE y vuelve la automatización.
        </Help>
        <label className="check-field">
          <input type="checkbox" checked={chk.enabled} onChange={(e) => setChk({ enabled: e.target.checked })} />
          Pedir confirmación cada media hora (:00 y :30) <Help>Pregunta si sigues ahí. Si nadie responde, sale del directo y vuelve la programación, por si alguien olvidó cerrar LIVE.</Help>
        </label>
        <div className="field-row">
          <label className="field">
            <span className="field-label">
              Cuenta atrás <Help>Tiempo para responder antes de que se cierre el directo.</Help>
            </span>
            <select value={chk.seconds} disabled={!chk.enabled} onChange={(e) => setChk({ seconds: Number(e.target.value) })}>
              {[30, 60, 90, 120, 180].map((n) => (
                <option key={n} value={n}>
                  {n < 60 ? `${n} s` : n % 60 ? `${Math.floor(n / 60)} min ${n % 60} s` : `${n / 60} min`}
                </option>
              ))}
            </select>
          </label>
        </div>
      </fieldset>

      <ArchiveFields settings={settings} onChange={onChange} />

      <fieldset className="fieldset">
        <legend>Grabar los directos</legend>
        <label className="check-field">
          <input type="checkbox" checked={rec.enabled} onChange={(e) => setRec({ enabled: e.target.checked })} />
          Grabación automática con LIVE activo <Help>Empieza a grabar al activar LIVE y termina al quitarlo.</Help>
        </label>
        <div className="field-row">
          <label className="field" style={{ flex: 1 }}>
            <span className="field-label">
              Carpeta de grabación <Help>Dónde se guardan. Vacía: «Directos», dentro de la carpeta de música.</Help>
            </span>
            <input value={rec.folder} placeholder="Directos (dentro de la carpeta de música)" onChange={(e) => setRec({ folder: e.target.value })} />
          </label>
          <button
            type="button"
            className="btn btn-sm"
            style={{ alignSelf: "flex-end" }}
            onClick={() => void pickAnyFolder().then((f) => f && setRec({ folder: f }))}
          >
            Elegir…
          </button>
        </div>
        <label className="check-field">
          <input type="checkbox" checked={rec.addToLibrary} onChange={(e) => setRec({ addToLibrary: e.target.checked })} />
          Añadir la grabación a la biblioteca al terminar (con la etiqueta «directo») <Help>Así se puede buscar, programar en un evento o volver a emitir como cualquier otra pista.</Help>
        </label>
        {rec.addToLibrary && (
          <label className="field">
            <span className="field-label">
              Y meterla en la lista <Help>La grabación se añade también a esa lista, por ejemplo para una redifusión automática.</Help>
            </span>
            <select value={rec.blockId} onChange={(e) => setRec({ blockId: e.target.value })}>
              <option value="">Ninguna</option>
              {blocks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {rec.addToLibrary && (
          <Help>
            Cada programa puede llevar sus grabaciones a otra lista (al desplegarlo, abajo). Un evento
            con «La más reciente de una lista» emite siempre la última grabación de esa lista: por
            ejemplo, la repetición del último directo.
          </Help>
        )}
        <Help>
          Cada cambio de programa o de sus datos durante el directo queda apuntado con su segundo
          exacto, junto al archivo y como capítulos dentro de él. Al poner la grabación en una
          lista, el título que se emite va cambiando igual que en el directo. El sonido se graba
          tal como sale al aire (16 bits).
        </Help>
        <Advanced
          id="liverec"
          changed={(["format", "compression", "bitrateKbps", "sampleRate", "channels", "nameTemplate"] as const).some((k) => rec[k] !== LIVE_RECORD_DEFAULTS[k])}
        >
        <div className="field-row">
          <label className="field">
            <span className="field-label">
              Formato <Help>FLAC guarda el sonido sin pérdida y ocupa mucho. AAC ocupa mucho menos y suena muy bien desde 192 kbps.</Help>
            </span>
            <select value={rec.format} onChange={(e) => setRec({ format: e.target.value === "aac" ? "aac" : "flac" })}>
              <option value="flac">FLAC (sin pérdida)</option>
              <option value="aac">AAC (.m4a)</option>
            </select>
          </label>
          {rec.format === "aac" ? (
            <label className="field">
              <span className="field-label">
              Calidad AAC <Help>Más kbps, mejor sonido y archivo más grande. 192 es un buen punto medio.</Help>
            </span>
              <select value={rec.bitrateKbps} onChange={(e) => setRec({ bitrateKbps: Number(e.target.value) })}>
                {[128, 160, 192, 256, 320].map((k) => (
                  <option key={k} value={k}>
                    {k} kbps
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="field">
              <span className="field-label">
              Compresión FLAC <Help>No cambia la calidad: solo cuánto ocupa el archivo y cuánto trabaja el equipo.</Help>
            </span>
              <select value={rec.compression} onChange={(e) => setRec({ compression: Number(e.target.value) })}>
                <option value={0}>0 · más rápida</option>
                <option value={5}>5 · normal</option>
                <option value={8}>8 · archivo más pequeño</option>
              </select>
            </label>
          )}
          <label className="field">
            <span className="field-label">
              Frecuencia <Help>Muestras de audio por segundo. 48 kHz es lo habitual en radio; 44,1 kHz es la del CD.</Help>
            </span>
            <select value={rec.sampleRate} onChange={(e) => setRec({ sampleRate: Number(e.target.value) === 44100 ? 44100 : 48000 })}>
              <option value={48000}>48 kHz</option>
              <option value={44100}>44,1 kHz</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">
              Canales <Help>Estéreo si hay música. Mono ocupa la mitad y basta para solo voz.</Help>
            </span>
            <select value={rec.channels} onChange={(e) => setRec({ channels: Number(e.target.value) === 1 ? 1 : 2 })}>
              <option value={2}>Estéreo</option>
              <option value={1}>Mono</option>
            </select>
          </label>
        </div>
        <label className="field">
          <span className="field-label">
              Nombre del archivo <Help>Cómo se llama cada grabación. Las palabras entre llaves se cambian por la fecha, el programa, etc.</Help>
            </span>
          <input
            value={rec.nameTemplate}
            placeholder={LIVE_RECORD_DEFAULTS.nameTemplate}
            onChange={(e) => setRec({ nameTemplate: e.target.value })}
          />
        </label>
        <p className="hint">
          Puedes usar {"{programa}"}, {"{subtitulo}"}, {"{fecha}"} y {"{hora}"}. Ejemplo:{" "}
          <b>{example}.{rec.format === "aac" ? "m4a" : "flac"}</b>
        </p>
        </Advanced>
      </fieldset>

      <div className="prog-list">
        {shown.map((program) => {
          const expanded = open.has(program.id);
          const live = settings.liveMode && settings.liveProgramId === program.id;
          return (
            <section
              key={program.id}
              ref={(el) => {
                if (el) rowRefs.current.set(program.id, el);
                else rowRefs.current.delete(program.id);
              }}
              className={`prog-item ${expanded ? "prog-item-open" : ""} ${
                dragId === program.id ? "prog-item-drag" : ""
              }`}
            >
              <div className="prog-line">
                <span
                  className="prog-grip"
                  role="button"
                  aria-label="Arrastrar para ordenar"
                  title="Arrastra para ordenar"
                  onPointerDown={(e) => gripDown(e, program.id)}
                  onPointerMove={gripMove}
                  onPointerUp={gripUp}
                  onPointerCancel={gripUp}
                >
                  ⋮⋮
                </span>
                <input
                  aria-label="Programa activo"
                  type="checkbox"
                  checked={program.enabled}
                  title="Programa activo"
                  onChange={(e) => update(program.id, { enabled: e.target.checked })}
                />
                <span className="prog-thumb">
                  {program.cover ? <img src={trackUrl({ file: program.cover })} alt="" /> : <IconNote size={14} />}
                </span>
                <button
                  type="button"
                  className="prog-title"
                  onClick={() => toggle(program.id)}
                  title={expanded ? "Plegar" : "Desplegar para editar"}
                >
                  <strong>{program.name.trim() || "Programa sin título"}</strong>
                  {program.subtitle && <span>{program.subtitle}</span>}
                </button>
                {live && <span className="prog-live">AL AIRE</span>}
                {dirty(program) && <span className="prog-unsaved">Sin guardar</span>}
                <span className="prog-time">{scheduleSummary(program) || program.startsAt || "—"}</span>
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => onChange({ ...settings, liveMode: true, liveProgramId: program.id })}
                  title="Activar el modo LIVE con este programa en antena"
                >
                  Al aire
                </button>
                <button
                  aria-label={expanded ? "Plegar" : "Desplegar para editar"}
                  type="button"
                  className={`ghost-btn prog-chevron ${expanded ? "prog-chevron-open" : ""}`}
                  onClick={() => toggle(program.id)}
                  aria-expanded={expanded}
                  title={expanded ? "Plegar" : "Desplegar para editar"}
                >
                  <IconChevron size={12} />
                </button>
              </div>

              {expanded && (() => { const D = draftOf(program) ?? program; return (
                <div className="prog-row">
                  <div className="prog-cover">
                    {program.cover ? (
                      <img src={trackUrl({ file: program.cover })} alt="" />
                    ) : (
                      <IconNote size={20} />
                    )}
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => void pickCover(program)}
                      title="Elegir la portada del programa"
                    >
                      Portada
                    </button>
                  </div>
                  <div className="prog-fields">
                    <label className="field">
                      <span className="field-label">Título</span>
                      <input
                        type="text"
                        value={D.name}
                        maxLength={80}
                        placeholder="Noche de Rock"
                        onChange={(e) => edit(program, { name: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">
              Artista / bajada <Help>La segunda línea que ven los oyentes debajo del nombre del programa.</Help>
            </span>
                      <input
                        type="text"
                        value={D.subtitle}
                        maxLength={120}
                        placeholder="Lo mejor del rock clásico"
                        onChange={(e) => edit(program, { subtitle: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">Álbum</span>
                      <input
                        type="text"
                        value={D.album ?? ""}
                        placeholder="Opcional"
                        onChange={(e) => edit(program, { album: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">Año</span>
                      <input
                        type="text"
                        value={D.year ?? ""}
                        placeholder="Opcional"
                        onChange={(e) => edit(program, { year: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">Género</span>
                      <input
                        type="text"
                        value={D.genre ?? ""}
                        placeholder="Opcional"
                        onChange={(e) => edit(program, { genre: e.target.value })}
                      />
                    </label>
                    <div className="field prog-schedule">
                      <span className="field-label">
                        Horarios <Help>Días y horas en que se emite; puedes añadir varias franjas. Dentro del horario no salta «¿Sigues ahí?»; a los 10 minutos de terminar, sí.</Help>
                      </span>
                      {(D.schedules ?? []).length === 0 && program.startsAt && (
                        <p className="hint">Antes tenía solo la hora de inicio ({program.startsAt}): añade su franja con los días y la hora de fin.</p>
                      )}
                      <ScheduleEditor blocks={D.schedules ?? []} mode="stream" onChange={(b) => edit(program, { schedules: b })} />
                    </div>
                    <label className="field">
                      <span className="field-label">
              Sus grabaciones van a la lista <Help>Lista propia para las grabaciones de este programa. Si no eliges, usa la general.</Help>
            </span>
                      <select
                        value={D.recordBlockId ?? ""}
                        onChange={(e) => edit(program, { recordBlockId: e.target.value })}
                      >
                        <option value="">La general (Grabar los directos)</option>
                        {blocks.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="field prog-screen">
                      <span className="field-label">
                        Cartela (1920×1080){" "}
                        <Help>
                          Cartela del programa, en imagen o en vídeo: con LIVE activo entra en PGM cuando no hay cámara ni
                          videoclip, en lugar de la carátula de la pista. Sin cartela sale la portada del programa con su nombre. El vídeo va en bucle y sin sonido; al elegirlo
                          se prepara a 1920×1080 y puede tardar un poco.
                        </Help>
                      </span>
                      <div className="prog-screen-row">
                        {program.image && isVideoFile(program.image) ? (
                          <video src={playUrl(program.image)} muted loop autoPlay playsInline aria-label="Cartela del programa, en vídeo" />
                        ) : program.image ? (
                          <img src={trackUrl({ file: program.image })} alt="Cartela del programa" />
                        ) : (
                          <span className="prog-screen-empty">Sin cartela</span>
                        )}
                        <button type="button" className="btn btn-sm" disabled={program.id in jobs} onClick={() => void pickScreen(program)}>
                          {program.id in jobs
                            ? `Preparando vídeo… ${Math.round(jobs[program.id] * 100)} %`
                            : program.image
                              ? "Cambiar…"
                              : onScreenVideo
                                ? "Elegir imagen o vídeo…"
                                : "Elegir imagen…"}
                        </button>
                        {program.image && !(program.id in jobs) && (
                          <button type="button" className="btn btn-sm" onClick={() => setImage(program, "")}>
                            Quitar
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="prog-save">
                      <button type="button" className="btn btn-sm btn-accent" disabled={!dirty(program)} onClick={() => save(program)}>
                        Guardar
                      </button>
                      <button type="button" className="btn btn-sm" disabled={!dirty(program)} onClick={() => discard(program.id)}>
                        Deshacer
                      </button>
                      <span className="hint">{dirty(program) ? "Hay cambios sin guardar" : "Todo guardado"}</span>
                    </div>
                  </div>
                  <div className="prog-actions">
                    <button
                      aria-label="Eliminar el programa"
                      type="button"
                      className="ghost-btn prog-del"
                      onClick={() => void remove(program)}
                      title="Eliminar el programa"
                    >
                      <IconTrash size={15} />
                    </button>
                  </div>
                </div>
              ); })()}
            </section>
          );
        })}
      </div>

      {/* Siempre a la vista, aunque se baje hasta el final de la lista */}
      <div className="prog-addbar">
        <button type="button" className="btn btn-sm btn-accent" onClick={add}>
          <IconPlus size={14} />
          Nuevo programa
        </button>
      </div>
    </>
  );
}
