import { Advanced } from "./Advanced";
import type {
  SongCorner,
  NdiProbe,
  Settings,
  StreamStatus,
  VideoCaptureDevice,
  VideoInput,
  VideoInputKind,
} from "../types";
import { IconPlus, IconTrash } from "../icons";
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listMonitors, type MonitorInfo } from "../bridge";
import { IS_LINUX, NDI_LICENSE, confirmAsk, listVideoCaptureDevices, pickFfmpegFile, ndiNative, probeNdi } from "../api";
import { DEFAULT_SETTINGS } from "../types";
import { VideoOutputsEditor } from "./StreamingTab";
import { CropEditor } from "./CropEditor";
import { Help } from "./Help";
import GpuPathField from "./GpuPathField";

interface Props {
  settings: Settings;
  onChange: (s: Settings) => void;
  streamStatus?: StreamStatus | null;
}

const INPUT_KIND: Record<VideoInputKind, string> = {
  file: "Archivo",
  capture: "Captura de vídeo",
  rtmp: "RTMP",
  ndi: "NDI",
};

function uid(): string {
  return `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function newInput(): VideoInput {
  return { id: uid(), name: "Entrada", kind: "file", source: "", enabled: true };
}

function inputPlaceholder(kind: VideoInputKind): string {
  if (kind === "capture") return "Cámara web o capturadora HDMI";
  if (kind === "rtmp") return "rtmp://servidor/live/clave";
  if (kind === "ndi") return "NOMBRE DE LA FUENTE NDI";
  return "Ruta del archivo de vídeo";
}

export function VideoTab({ settings, onChange, streamStatus = null }: Props) {
  const statusByKey = new Map(
    (streamStatus?.outputs ?? []).map((o) => [
      o.id,
      o.state === "live"
        ? { tone: "live", label: "En vivo" }
        : o.state === "reconnecting"
          ? { tone: "pending", label: "Reconectando" }
          : o.state === "error"
            ? { tone: "error", label: o.error ?? "Error" }
            : { tone: "idle", label: "Detenida" },
    ]),
  );
  const v = settings.video;
  const set = (patch: Partial<Settings["video"]>) =>
    onChange({ ...settings, video: { ...v, ...patch } });

  const updateInput = (id: string, patch: Partial<VideoInput>) =>
    set({ inputs: v.inputs.map((x) => (x.id === id ? { ...x, ...patch } : x)) });

  const vs = settings.videoScreen ?? DEFAULT_SETTINGS.videoScreen;
  const setVs = (patch: Partial<typeof vs>) => onChange({ ...settings, videoScreen: { ...vs, ...patch } });
  // Entrada con el encuadre abierto
  const [cropId, setCropId] = useState("");
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [ndi, setNdi] = useState<NdiProbe | null>(null);
  const [ndiBusy, setNdiBusy] = useState(false);

  const [captureDevices, setCaptureDevices] = useState<VideoCaptureDevice[]>([]);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [captureError, setCaptureError] = useState("");

  useEffect(() => {
    void listMonitors().then(setMonitors);
  }, []);

  const refreshCapture = useCallback(async (grant = false) => {
    setCaptureBusy(true);
    setCaptureError("");
    try {
      if (grant && navigator.mediaDevices?.getUserMedia) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ video: true });
          stream.getTracks().forEach((track) => track.stop());
        } catch {
          /* sin permiso de camara: se usa la lista de FFmpeg */
        }
      }
      const list = await listVideoCaptureDevices();
      const media = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
      const cameras = media.filter((device) => device.kind === "videoinput" && !!device.deviceId);
      setCaptureDevices(
        list.map((device) => {
          const match = cameras.find(
            (camera) =>
              !!camera.label &&
              (camera.label === device.name ||
                camera.label === device.id ||
                device.name.startsWith(camera.label) ||
                camera.label.startsWith(device.name)),
          );
          return { ...device, deviceId: match?.deviceId };
        }),
      );
    } catch (error) {
      setCaptureDevices([]);
      setCaptureError(String(error));
    } finally {
      setCaptureBusy(false);
    }
  }, []);

  useEffect(() => {
    if (v.inputs.some((input) => input.kind === "capture")) void refreshCapture();
  }, []);

  const refreshNdi = useCallback(
    async (path = v.ndiFfmpegPath ?? "") => {
      setNdiBusy(true);
      try {
        // Primero NDI nativo (NDI Runtime); si no esta, el FFmpeg con NDI.
        const native = await ndiNative().catch(() => null);
        if (native?.available) {
          setNdi({ available: true, ffmpeg: "NDI Runtime (nativo)", device: null, runtime: true, sources: native.sources, error: null });
          return;
        }
        const probe = await probeNdi(path);
        setNdi(probe.available ? probe : { ...probe, error: native?.error ?? probe.error });
      } catch (error) {
        setNdi({
          available: false,
          ffmpeg: null,
          device: null,
          runtime: false,
          sources: [],
          error: String(error),
        });
      } finally {
        setNdiBusy(false);
      }
    },
    [v.ndiFfmpegPath],
  );

  useEffect(() => {
    const hasNdi =
      v.inputs.some((input) => input.kind === "ndi") ||
      v.outputs.some((output) => output.kind === "ndi") ||
      (v.ndiFfmpegPath ?? "").trim() !== "";
    if (hasNdi) void refreshNdi();
  }, []);

  const [installing, setInstalling] = useState(false);
  const [ndiMsg, setNdiMsg] = useState("");
  const installNdi = async () => {
    if (IS_LINUX && !(await confirmAsk(NDI_LICENSE, "Aceptar e instalar"))) return;
    setInstalling(true);
    setNdiMsg("Descargando NDI… puede tardar un par de minutos.");
    try {
      setNdiMsg(await invoke<string>("ndi_install_runtime"));
    } catch (e) {
      setNdiMsg(String(e));
    } finally {
      setInstalling(false);
      void refreshNdi();
    }
  };

  const pickNdiFfmpeg = async () => {
    const path = await pickFfmpegFile();
    if (path) {
      set({ ndiFfmpegPath: path });
      void refreshNdi(path);
    }
  };

  const ndiSources = ndi?.sources ?? [];
  const videoCaptureDevices = captureDevices.filter(
    (device) => !device.kind || device.kind === "video",
  );
  // Lo que puede verse en la pantalla de emision: capturadoras y fuentes NDI.
  const captureInputs = v.inputs.filter(
    (input) => (input.kind === "capture" || input.kind === "ndi") && input.enabled && input.source.trim() !== "",
  );
  const camera = vs.source === "capture" ? captureInputs.find((input) => input.id === vs.captureInputId) : undefined;
  const cameraName = (input: VideoInput) => input.name.trim() || input.source;

  return (
    <>
      <fieldset className="fieldset">
        <legend>
          Programa (PGM){" "}
          <Help>
            Señal de vídeo que va a antena. Prioridad: cámara, videoclip (si la pista en el aire tiene vídeo), cartela
            del programa en directo (Ajustes › Programas) y cartela por defecto. Sin señal de cámara, o con más de 3 s
            en negro, conmuta a la siguiente fuente y recupera la cámara al volver la señal. En antena se conmuta desde
            la botonera VÍDEO.
          </Help>
        </legend>
        {captureInputs.length === 0 ? (
          <p className="hint">Sin fuentes de cámara: añade y activa una en «Entradas de vídeo».</p>
        ) : (
          <div className="field-row">
            <label className="field">
              <span className="field-label">
              Fuente de cámara <Help>Qué cámara, capturadora o fuente NDI entra en la emisión de vídeo. «Ninguna»: solo salen videoclips y cartelas.</Help>
            </span>
              <select
                value={camera?.id ?? ""}
                onChange={(e) =>
                  setVs(
                    e.target.value
                      ? { source: "capture", captureInputId: e.target.value }
                      : { source: "program", captureInputId: "", autoTalk: false },
                  )
                }
              >
                <option value="">Ninguna</option>
                {captureInputs.map((input) => (
                  <option key={input.id} value={input.id}>
                    {cameraName(input)}
                  </option>
                ))}
              </select>
            </label>
            {camera && (
              <label className="field">
                <span className="field-label">
              Conmutación <Help>Cuándo sale la cámara. AUTO: aparece al abrir HABLAR y se quita al cerrarlo. Manual: se queda puesta hasta que la cambies en la botonera VÍDEO.</Help>
            </span>
                <select value={vs.autoTalk ? "talk" : "always"} onChange={(e) => setVs({ autoTalk: e.target.value === "talk" })}>
                  <option value="talk">AUTO (sigue a HABLAR)</option>
                  <option value="always">Manual (cámara fija en PGM)</option>
                </select>
              </label>
            )}
          </div>
        )}
        <label className="field">
          <span className="field-label">
              Cartela por defecto <Help>Lo que se ve cuando no hay cámara, la canción no trae vídeo y no hay un programa en LIVE con su propia cartela: la carátula con el título y el artista, el logo de la emisora o la pantalla en negro.</Help>
            </span>
          <select value={vs.audioMode} onChange={(e) => setVs({ audioMode: e.target.value as typeof vs.audioMode })}>
            <option value="cover">Carátula y metadatos</option>
            <option value="logo">Logo de la emisora</option>
            <option value="black">Negro</option>
          </select>
        </label>
        <label className="field">
          <span className="field-label">
            Canción sobre el programa <Help>Con un programa en LIVE, la música que suena sale con su carátula en un rincón de la cartela o la portada del programa. Elige el rincón que no tape nada.</Help>
          </span>
          <select value={vs.songCorner ?? "br"} onChange={(e) => setVs({ songCorner: e.target.value as SongCorner })}>
            <option value="br">Abajo a la derecha</option>
            <option value="bl">Abajo a la izquierda</option>
            <option value="tr">Arriba a la derecha</option>
            <option value="tl">Arriba a la izquierda</option>
            <option value="off">No mostrar</option>
          </select>
        </label>
      </fieldset>

      <fieldset className="fieldset">
        <legend>
          Monitor de locutorio{" "}
          <Help>
            Retorno de vídeo para los locutores, independiente del PGM: encenderlo o apagarlo no afecta a la emisión.
            Con la cámara fija, el prompter, el tally ON AIR y el espejo se ven solo aquí. Doble clic o F: pantalla
            completa; Esc: salir.
          </Help>
        </legend>
        <label className="check-field">
          <input type="checkbox" checked={vs.enabled} onChange={(e) => setVs({ enabled: e.target.checked })} />
          Monitor activo <Help>Enciende la pantalla que ven los locutores en el estudio. Apagarla no corta la emisión y ahorra trabajo al equipo.</Help>
        </label>
        {vs.enabled && (
          <>
            <div className="field-row">
              <label className="field">
                <span className="field-label">
              Salida de pantalla <Help>En qué pantalla conectada a este equipo se abre el monitor de locutorio. No elijas la misma donde usas OmniCaster: ahí se queda oculto.</Help>
            </span>
                <select value={vs.monitor} onChange={(e) => setVs({ monitor: Number(e.target.value) })}>
                  {monitors.length === 0 && <option value={vs.monitor}>Pantalla {vs.monitor + 1}</option>}
                  {monitors.map((m) => (
                    <option key={m.index} value={m.index}>
                      {m.index + 1}: {m.name.replace(/^[\\.]+/, "")} ({m.width}×{m.height})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">
              Señal de retorno <Help>Qué ven los locutores en su monitor. PGM: exactamente lo que se está emitiendo. Cámara: siempre su cámara, aunque se esté emitiendo un videoclip o una cartela.</Help>
            </span>
                <select
                  value={captureInputs.some((i) => i.id === vs.monitorInputId) ? vs.monitorInputId : ""}
                  onChange={(e) => setVs({ monitorInputId: e.target.value })}
                >
                  <option value="">PGM</option>
                  {captureInputs.map((input) => (
                    <option key={input.id} value={input.id}>
                      Cámara: {cameraName(input)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="check-field">
              <input type="checkbox" checked={!!vs.mirror} onChange={(e) => setVs({ mirror: e.target.checked })} />
              Espejo horizontal (flip H) <Help>Da la vuelta a la cámara como un espejo, para que los locutores se vean de forma natural. Ojo: en la emisión también sale girada (los textos de camisetas o carteles se leen al revés).</Help>
            </label>
            <label className="check-field">
              <input type="checkbox" checked={!!vs.cursorWall} onChange={(e) => setVs({ cursorWall: e.target.checked })} />
              Bloqueo de cursor (Ctrl+Mayús para cruzar) <Help>Impide que el ratón se escape sin querer a la pantalla de los locutores. Para pasar, mantén pulsadas Ctrl y Mayús.</Help>
            </label>
          </>
        )}
      </fieldset>
      <div className="camp-head">
        <div>
          <h4>
            Entradas de vídeo{" "}
            <Help>
            Fuentes de captura (UVC, HDMI, SDI), NDI, RTMP y archivo. Los videoclips de la biblioteca no se dan de alta
            aquí: van en la lista de emisión y su imagen pasa a PGM automáticamente.
            </Help>
          </h4>
        </div>
        <label className="check-field">
          <input
            type="checkbox"
            checked={v.enabled}
            onChange={(e) => set({ enabled: e.target.checked })}
          />
          Motor de vídeo activo <Help>Interruptor general del vídeo: cámaras, NDI y salidas. Apagado, OmniCaster trabaja solo con audio y no gasta nada en vídeo.</Help>
        </label>
      </div>

      <fieldset className="fieldset">
        <legend>Fuentes</legend>
        {v.inputs.length === 0 && (
          <Help>Añade un archivo, una captura de vídeo, una fuente RTMP o una fuente NDI.</Help>
        )}
        {v.inputs.map((ch) => (
          <div className="io-card" key={ch.id}>
            <div className="io-card-head">
              <input
                aria-label="Nombre del canal"
                className="io-name"
                value={ch.name}
                placeholder="Nombre del canal"
                onChange={(e) => updateInput(ch.id, { name: e.target.value })}
              />
              <select
                aria-label="Tipo de entrada"
                value={ch.kind}
                onChange={(e) => {
                  const kind = e.target.value as VideoInputKind;
                  updateInput(ch.id, { kind, source: "", deviceId: "" });
                  if (kind === "ndi") void refreshNdi();
                  if (kind === "capture") void refreshCapture();
                }}
              >
                {(Object.keys(INPUT_KIND) as VideoInputKind[]).map((k) => (
                  <option key={k} value={k}>
                    {INPUT_KIND[k]}
                  </option>
                ))}
              </select>
              <label className="check-field io-on">
                <input
                  type="checkbox"
                  checked={ch.enabled}
                  onChange={(e) => updateInput(ch.id, { enabled: e.target.checked })}
                />
                Activa <Help>Si está marcada, la fuente aparece en la botonera VÍDEO y se puede poner en el aire. Desmárcala para guardarla sin usarla.</Help>
              </label>
              <button
                aria-label="Quitar entrada"
                type="button"
                className="ghost-btn io-del"
                title="Quitar entrada"
                onClick={() => set({ inputs: v.inputs.filter((x) => x.id !== ch.id) })}
              >
                <IconTrash size={14} />
              </button>
            </div>
            {ch.kind === "ndi" ? (
              <div className="ndi-source-row">
                <label className="field">
                  <span className="field-label">
              Fuente NDI <Help>NDI es vídeo por la red del estudio (mimoLive, vMix, OBS…). Elige el equipo que lo envía; con «Buscar» se actualiza la lista.</Help>
            </span>
                  <select value={ch.source} onChange={(e) => updateInput(ch.id, { source: e.target.value })}>
                    <option value="">{ndiBusy ? "Buscando fuentes…" : ndiSources.length ? "Elige una fuente…" : "Sin fuentes: pulsa Buscar"}</option>
                    {ndiSources.map((source) => (
                      <option key={source} value={source}>
                        {source}
                      </option>
                    ))}
                    {ch.source && !ndiSources.includes(ch.source) && <option value={ch.source}>{ch.source} (no encontrada ahora)</option>}
                  </select>
                </label>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={ndiBusy}
                  onClick={() => void refreshNdi()}
                >
                  {ndiBusy ? "Buscando…" : "Buscar"}
                </button>
              </div>
            ) : ch.kind === "capture" ? (
              <>
                <div className="ndi-source-row">
                  <label className="field">
                    <span className="field-label">
              Capturadora <Help>La webcam o la tarjeta que recibe la imagen (USB, HDMI o SDI). «Buscar» actualiza la lista y «Detectar» pide permiso a Windows para usar la cámara.</Help>
            </span>
                    <select
                      value={ch.source}
                      onChange={(e) => {
                        const device = videoCaptureDevices.find((item) => item.id === e.target.value);
                        updateInput(ch.id, { source: e.target.value, deviceId: device?.deviceId ?? "", crop: undefined });
                      }}
                    >
                      <option value="">
                        {captureBusy ? "Buscando capturadoras…" : videoCaptureDevices.length ? "Elige una capturadora…" : "Sin capturadoras: pulsa Buscar"}
                      </option>
                      {videoCaptureDevices.map((device) => (
                        <option key={device.id} value={device.id}>
                          {device.name}
                        </option>
                      ))}
                      {ch.source && !videoCaptureDevices.some((d) => d.id === ch.source) && (
                        <option value={ch.source}>{ch.source} (no encontrada ahora)</option>
                      )}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={captureBusy}
                    onClick={() => void refreshCapture()}
                  >
                    {captureBusy ? "Buscando…" : "Buscar"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={captureBusy}
                    title="Pide permiso para usar la cámara"
                    onClick={() => void refreshCapture(true)}
                  >
                    Detectar
                  </button>
                </div>

                <p className="hint">
                  {captureError
                    ? `No se pudieron listar las capturadoras: ${captureError}`
                    : videoCaptureDevices.length > 0
                      ? `${videoCaptureDevices.length} encontrada(s). Si no se ve la imagen, pulsa «Detectar» para dar permiso a la cámara.`
                      : captureBusy
                        ? "Buscando dispositivos…"
                        : "No se encontraron capturadoras. Comprueba que FFmpeg esté instalado y pulsa «Buscar». También puedes escribir el nombre exacto."}
                </p>
              </>
            ) : (
              <label className="field">
                <span className="field-label">
              Fuente <Help>Dirección o archivo del que se toma el vídeo.</Help>
            </span>
                <input
                  value={ch.source}
                  placeholder={inputPlaceholder(ch.kind)}
                  onChange={(e) => updateInput(ch.id, { source: e.target.value })}
                />
              </label>
            )}
            {(ch.kind === "capture" || ch.kind === "ndi") && ch.source && (
              <>
                <button
                  type="button"
                  className="btn btn-sm crop-toggle"
                  aria-expanded={cropId === ch.id}
                  onClick={() => setCropId(cropId === ch.id ? "" : ch.id)}
                >
                  {cropId === ch.id
                    ? "Cerrar PTZ"
                    : (ch.crop?.zoom ?? 1) > 1.001
                      ? `PTZ digital · ${Math.round((ch.crop?.zoom ?? 1) * 100)} %`
                      : "PTZ digital (crop)"}
                </button>
                {cropId === ch.id && <CropEditor input={ch} onChange={(crop) => updateInput(ch.id, { crop })} />}
              </>
            )}
          </div>
        ))}
        <button
          type="button"
          className="btn btn-sm io-add"
          onClick={() => set({ inputs: [...v.inputs, newInput()] })}
        >
          <IconPlus size={14} /> Añadir entrada
        </button>
      </fieldset>

      <VideoOutputsEditor
        settings={settings}
        onChange={onChange}
        statusByKey={statusByKey}
        kinds={["screen", "ndi", "decklink"]}
        title="Salidas de vídeo"
        hint="Por dónde sale el vídeo en el estudio: un monitor o HDMI, NDI a la red o una tarjeta SDI. Cada salida elige qué vídeo saca (PGM, playout o una entrada) y, si lleva audio, cuál. Funcionan siempre que el motor de vídeo esté activo, sin pulsar EMITIR: están listas antes de salir al aire y los cambios se aplican solos. Las de internet (RTMP) están en Ajustes › Streaming y van con EMITIR VÍDEO."
      />

      <Advanced
        id="video"
        changed={!!v.direct || (v.encoder ?? "auto") !== "auto" || !!v.gpuPath || (v.maxHeight ?? 720) !== 720 || (v.returnFps ?? 25) !== 25 || !!v.ndiLowBandwidth || !!v.ndiFfmpegPath}
      >
      <fieldset className="fieldset">
        <legend>Rendimiento</legend>
        <label className="check-field">
          <input type="checkbox" checked={v.direct ?? false} onChange={(e) => set({ direct: e.target.checked })} />
          Composición nativa (sin captura de ventana){" "}
          <Help>
          OmniCaster monta la imagen por dentro en vez de abrir una ventana y grabarla: el equipo trabaja menos. Vale para
          videoclips, cartelas, rótulos y NDI; las webcams siguen necesitando la ventana. Los rótulos pueden diferir ligeramente. Se aplica
          al reiniciar la emisión y las salidas de vídeo.
        </Help>
        </label>
        <EncoderField value={v.encoder ?? "auto"} onChange={(encoder) => set({ encoder })} />
        <GpuPathField
          value={v.gpuPath ?? false}
          direct={v.direct ?? false}
          encoder={v.encoder ?? "auto"}
          onChange={(gpuPath) => set({ gpuPath })}
        />
        <label className="field">
          <span className="field-label">
            Resolución máxima{" "}
            <Help>
          Todo el vídeo se queda en esta resolución como mucho: las salidas (RTMP, NDI, pantalla) se reducen
          aunque tengan puesto más, el bitrate de RTMP baja en proporción (mínimo 2500 kbps) y la imagen NDI
          que llega se achica antes de procesarla. Las salidas DeckLink no se tocan. Se aplica al volver a
          empezar la emisión.
        </Help>
          </span>
          <select
            value={String(v.maxHeight ?? 720)}
            onChange={(e) => set({ maxHeight: Number(e.target.value) })}
          >
            <option value="480">480p (854×480)</option>
            <option value="540">540p (960×540)</option>
            <option value="720">720p (1280×720)</option>
            <option value="1080">1080p (1920×1080)</option>
            <option value="0">Sin límite</option>
          </select>
        </label>
        <label className="field">
          <span className="field-label">
            Retorno en el panel{" "}
            <Help>
              {[
                "Fluidez de la imagen RETORNO · STREAMING del panel principal. La emisión no cambia.",
                "Fluido: los mismos fps que la emisión (30 como mucho). Si el equipo va justo, baja a 12 o a 1. La reduce la tarjeta gráfica.",
                "Hace falta tener marcado «Monitorado de salida» en la salida, en Ajustes › Streaming. El cambio se nota en un par de segundos.",
              ]}
            </Help>
          </span>
          <select value={String(v.returnFps ?? 25)} onChange={(e) => set({ returnFps: Number(e.target.value) })}>
            <option value="25">Fluido (fps de la emisión)</option>
            <option value="12">12 fps</option>
            <option value="1">1 fps (consumo mínimo)</option>
          </select>
        </label>
        <label className="check-field">
          <input
            type="checkbox"
            checked={v.ndiLowBandwidth ?? false}
            onChange={(e) => set({ ndiLowBandwidth: e.target.checked })}
          />
          NDI proxy (low bandwidth){" "}
          <Help>
          Una fuente NDI a 1080p ocupa unos 125–150 Mbps de la red, y eso puede hacer perder paquetes al
          streaming. En proxy se recibe el substream reducido que todo emisor NDI envía en paralelo (suele
          ser de unos 640×360) y gasta alrededor de una décima parte. Lo ideal es que el equipo que emite el NDI
          lo mande ya a 720p o en NDI|HX. Se aplica al reconectar con la fuente.
        </Help>
        </label>
      </fieldset>

      <fieldset className="fieldset">
        <legend>NDI</legend>
        <Help>
          Con el NDI Runtime instalado (gratis, «NDI Tools» en ndi.video), OmniCaster recibe NDI por sí mismo: las
          fuentes están disponibles en la botonera VÍDEO y salen por las salidas asignadas a PGM. Las salidas NDI (Streaming) también usan el Runtime. El FFmpeg con NDI ya solo
          haría falta para emitir una fuente NDI directamente a RTMP sin pasar por PGM.
        </Help>
        <div className="ndi-source-row">
          <label className="field">
            <span className="field-label">
              FFmpeg con NDI <Help>Solo para un caso raro: enviar una fuente NDI directamente a RTMP sin pasar por PGM. Normalmente se deja vacío.</Help>
            </span>
            <input
              value={v.ndiFfmpegPath ?? ""}
              placeholder={IS_LINUX ? "No hace falta (opcional)" : "ffmpeg-ndi.exe (opcional)"}
              onChange={(e) => set({ ndiFfmpegPath: e.target.value })}
            />
          </label>
          <button type="button" className="btn btn-sm" onClick={() => void pickNdiFfmpeg()}>
            Elegir…
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={ndiBusy}
            onClick={() => void refreshNdi()}
          >
            {ndiBusy ? "Buscando…" : "Buscar fuentes"}
          </button>
          {ndi && !ndi.available && (
            <button type="button" className="btn btn-sm btn-accent" disabled={installing} onClick={() => void installNdi()}>
              {installing ? "Instalando NDI…" : "Instalar NDI"}
            </button>
          )}
        </div>
        {ndiMsg && (
          <p className="hint" role="status">
            {ndiMsg}
          </p>
        )}
        <p className="hint">
          {ndiBusy
            ? "Comprobando NDI…"
            : ndi
              ? ndi.available
                ? ndi.error
                  ? `NDI con ${ndi.ffmpeg}, pero no se pudieron listar fuentes: ${ndi.error}`
                  : `NDI listo con ${ndi.ffmpeg}. ${ndi.sources.length} fuente(s) encontrada(s).`
                : `NDI no disponible: ${ndi.error ?? "no se encontró un FFmpeg con NDI."}`
              : "Pulsa «Buscar fuentes» para detectar NDI."}
        </p>
        {ndi?.available && ndi.sources.length > 0 && (
          <ul className="ndi-sources">
            {ndi.sources.map((source) => (
              <li key={source}>{source}</li>
            ))}
          </ul>
        )}
      </fieldset>
      </Advanced>

      <Help>
        La tarjeta SDI requiere el SDK DeckLink instalado en el equipo. NDI usa FFmpeg con soporte
        NDI; el audio de NDI sale de la salida «Streaming» de la consola.
      </Help>
    </>
  );
}

interface EncoderInfo {
  available: [string, string][];
  autoId: string;
  autoLabel: string;
  /** Tarjetas que hay pero cuyo compresor no funcionó: [nombre, motivo] */
  failed?: [string, string][];
}

/** Compresión del vídeo emitido (RTMP): por hardware si el equipo puede. */
function EncoderField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [info, setInfo] = useState<EncoderInfo | null>(null);
  useEffect(() => {
    void invoke<EncoderInfo>("video_encoders").then(setInfo).catch(() => undefined);
  }, []);
  const forcedMissing = value !== "auto" && value !== "x264" && info && !info.available.some(([id]) => id === value);
  return (
    <>
      <label className="field">
        <span className="field-label">
              Encoder de vídeo <Help>Qué parte del equipo comprime el vídeo para emitirlo. La gráfica (NVENC, QuickSync o AMF) descarga el procesador; CPU (x264) funciona siempre, pero gasta mucho más. En Automático elige OmniCaster.</Help>
            </span>
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="auto">Automático{info ? ` (${info.autoLabel})` : " (comprobando…)"}</option>
          {info?.available.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
          {forcedMissing && <option value={value}>{value} (no disponible en este equipo)</option>}
          <option value="x264">CPU (x264)</option>
        </select>
      </label>
      <p className={`hint${forcedMissing ? " update-error" : ""}`}>
        {forcedMissing
          ? "Este compresor no funciona en este equipo: se emite con el procesador."
          : info && info.available.length === 0
            ? "No se ha encontrado compresión por hardware (tarjeta NVIDIA GTX 600 o posterior, Intel con Quick Sync o AMD con su driver): el vídeo se comprime con el procesador, que es lo que más gasta."
            : "Comprimir con la tarjeta gráfica (como hace OBS) deja el procesador casi libre. Se aplica al volver a empezar la emisión de vídeo."}
      </p>
      {info?.failed?.map(([name, why]) => (
        <p key={name} className="hint update-error">
          {name}: la tarjeta está, pero su compresor no funcionó.{" "}
          {/driver|api version|nvenc api|cuda/i.test(why)
            ? "Suele ser el driver: instala el más reciente de la web del fabricante (para NVIDIA, nvidia.com › Drivers) y reinicia OmniCaster."
            : "Prueba a instalar el driver más reciente del fabricante y reinicia OmniCaster."}{" "}
          <span className="mono">({why})</span>
        </p>
      ))}
    </>
  );
}
