import { Advanced } from "./Advanced";
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  VideoAudioSource,
  IcecastCodec,
  IcecastStream,
  Settings,
  StreamStatus,
  StreamingSettings,
  VideoCaptureDevice,
  VideoOutput,
  VideoOutputKind,
} from "../types";
import { icecastStats, STREAM_CODECS, STUDIO_RELAY_DEFAULT, type StudioRelay, streamProtocol, type AudioStreamProtocol, type IcecastStats } from "../types";
import { IconEdit, IconPlus, IconTrash } from "../icons";
import { listVideoCaptureDevices } from "../api";
import { MonitorThumb } from "./MonitorThumb";
import { Help } from "./Help";
import { NetInputsFields } from "./NetInputsFields";
import { cloudGet, emisionComprueba } from "../cloud";

interface Props {
  settings: Settings;
  onChange: (s: Settings) => void;
  streamStatus?: StreamStatus | null;
  streamBusy?: boolean;
  onRestartStream?: () => void;
  onToggleStreamGroup?: (group: "audio" | "video", on: boolean) => void;
}

function uid(): string {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** Clave SRT aleatoria (32 caracteres, sin símbolos que confundan). */
export function newSrtKey(): string {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const r = new Uint32Array(32);
  crypto.getRandomValues(r);
  return Array.from(r, (n) => abc[n % abc.length]).join("");
}

const CODEC_NAME: Record<IcecastCodec, string> = {
  flac: "FLAC (sin pérdida)",
  aac: "AAC",
  mp3: "MP3",
  mp2: "MP2 (MPEG-1 Layer II)",
  pcm: "PCM sin pérdida (SMPTE 302M, ~1,5 Mbps)",
};

/** Bitrate por defecto de cada códec (0 = FLAC, sin bitrate). */
function defaultBitrate(codec: IcecastCodec): number {
  return codec === "flac" || codec === "pcm" ? 0 : codec === "mp2" ? 256 : 128;
}

/** «FLAC», «MP3 192 kbps»… para la lista. */
function codecSummary(s: IcecastStream): string {
  if (s.codec === "flac") return "FLAC";
  if (s.codec === "pcm") return "PCM sin pérdida";
  return `${s.codec.toUpperCase()} ${s.bitrateKbps || defaultBitrate(s.codec)} kbps`;
}

/** Destino legible de una emisión, sin claves. */
function streamTarget(s: IcecastStream): string {
  if (s.viaCloud) return "Servidor de OmniCaster Cloud";
  if (streamProtocol(s) === "srt") {
    return s.srtMode === "listener"
      ? `srt://(escucha):${s.port}`
      : `srt://${s.host}:${s.port}`;
  }
  return `${s.tls ? "https" : "http"}://${s.host}:${s.port}${s.mount}`;
}

function newStream(codec: IcecastCodec, settings: Settings, protocol: AudioStreamProtocol = "icecast"): IcecastStream {
  const srt = protocol === "srt";
  return {
    id: uid(),
    protocol,
    // En listener (lo normal con los receptores del maestro) la clave se
    // genera sola: el maestro se la pasa a los receptores.
    srtMode: srt ? "listener" : "caller",
    srtLatencyMs: 500,
    srtPassphrase: srt ? newSrtKey() : "",
    srtStreamId: "",
    srtPublicHost: "",
    name: srt ? `SRT ${codec.toUpperCase()}` : `Icecast ${codec.toUpperCase()}`,
    enabled: false,
    host: srt ? "" : "localhost",
    port: srt ? 9710 : 8000,
    mount: `/miradio.${codec}`,
    username: "source",
    password: "",
    tls: false,
    codec,
    bitrateKbps: defaultBitrate(codec),
    sampleRate: 48000,
    channels: 2,
    public: false,
    stationName: settings.radioName,
    description: settings.slogan,
    genre: "",
  };
}

type EmissionTone = "live" | "error" | "pending" | "idle";

function icecastConfigError(s: IcecastStream): string | null {
  if (s.viaCloud) return null;
  if (streamProtocol(s) === "srt") {
    if (s.srtMode !== "listener" && !s.host.trim()) return "Falta la dirección del receptor SRT.";
    if (!s.port) return "El puerto no es válido.";
    if (!STREAM_CODECS.srt.includes(s.codec)) return "SRT admite AAC, MP3 o MP2.";
    const key = (s.srtPassphrase ?? "").trim().length;
    if (key > 0 && (key < 10 || key > 64)) return "La clave SRT debe tener entre 10 y 64 caracteres.";
    return null;
  }
  if (!STREAM_CODECS.icecast.includes(s.codec)) return "Icecast admite FLAC, AAC o MP3.";
  if (!s.host.trim()) return "Falta el servidor.";
  if (!s.port) return "El puerto no es válido.";
  const mount = s.mount.trim();
  if (!mount || mount === "/") return "Falta el montaje.";
  return null;
}

function rtmpUrlError(url: string): string | null {
  const target = url.trim().toLowerCase();
  if (!target) return "Falta la URL RTMP.";
  if (!target.startsWith("rtmp://") && !target.startsWith("rtmps://")) {
    return "La URL debe empezar por rtmp:// o rtmps://.";
  }
  return null;
}

function whipUrlError(url: string): string | null {
  const target = url.trim().toLowerCase();
  if (!target) return "Falta la URL WHIP.";
  if (!target.startsWith("http://") && !target.startsWith("https://")) {
    return "La URL WHIP debe empezar por http:// o https:// (cópiala tal cual del panel de Restream).";
  }
  return null;
}

function videoRoutingError(
  settings: Settings,
  videoInputId: string | undefined,
  audioSource: string | undefined,
  audioSourceId: string | undefined,
): string | null {
  if (videoInputId) {
    const input = settings.video.inputs.find((item) => item.id === videoInputId);
    if (!input || !input.enabled || !input.source.trim()) {
      return "La entrada de vídeo elegida no está activa.";
    }
  }
  if (audioSource === "device" && !(audioSourceId ?? "").trim()) {
    return "Elige el dispositivo de audio de la capturadora.";
  }
  return null;
}

const VIDEO_OUTPUT_KIND: Record<VideoOutputKind, string> = {
  screen: "Pantalla / HDMI",
  decklink: "Tarjeta SDI",
  ndi: "NDI",
  rtmp: "RTMP",
  whip: "WHIP (Restream)",
};

function newVideoOutput(): VideoOutput {
  return {
    id: `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    name: "Salida",
    kind: "screen",
    source: "0",
    videoInputId: "program",
    fallbackVideoInputId: "",
    audioSource: "mixer",
    audioSourceId: "",
    enabled: true,
    monitor: false,
    width: 1920,
    height: 1080,
    fps: 25,
    bitrateKbps: 6000,
    videoDelayMs: 0,
  };
}

function videoOutputPlaceholder(kind: VideoOutputKind): string {
  if (kind === "screen") return "0 = monitor principal";
  if (kind === "decklink") return "0, 1…";
  if (kind === "ndi") return "OmniCaster Programa";
  if (kind === "whip") return "URL WHIP que te da Restream (pega tal cual)";
  return "rtmp://live.restream.io/live/clave";
}

/** Lo que de verdad sale con el tope de resolución (igual que settings.rs). */
function cappedOutput(output: VideoOutput, maxHeight: number): VideoOutput {
  if (maxHeight < 144 || output.kind === "decklink" || output.height <= maxHeight) return output;
  const ratio = maxHeight / output.height;
  const scaled = Math.round(output.bitrateKbps * ratio * ratio);
  return {
    ...output,
    width: Math.max(16, Math.round((output.width * ratio) / 2) * 2),
    height: maxHeight - (maxHeight % 2),
    bitrateKbps: Math.min(output.bitrateKbps, Math.max(2500, scaled)),
  };
}

function videoOutputSummary(original: VideoOutput, maxHeight = 0): string {
  const output = cappedOutput(original, maxHeight);
  const limited = output !== original ? " (limitado)" : "";
  const format = `${output.width}×${output.height}${limited} · ${output.fps} fps`;
  if (output.kind === "rtmp" || output.kind === "whip") {
    const destination = output.viaCloud && output.kind === "rtmp" ? "Servidor de OmniCaster Cloud" : output.source.trim() || "Sin destino";
    return `${destination} · ${format}${output.bitrateKbps ? ` · ${output.bitrateKbps} kbps` : ""}`;
  }
  if (output.kind === "ndi") {
    return `${output.source.trim() || output.name || "OmniCaster"} · ${format}`;
  }
  if (output.kind === "screen") {
    return `Pantalla ${output.source.trim() || "0"} · ${format}`;
  }
  return `Dispositivo ${output.source.trim() || "0"} · ${format}`;
}

function videoOutputConfigError(settings: Settings, output: VideoOutput): string | null {
  if (!settings.video.enabled) return "Activa el motor de vídeo en Ajustes > Vídeo.";
  const usesProgram =
    !output.videoInputId || output.videoInputId === "program" || output.videoInputId === "nowplaying";
  if (!usesProgram) {
    const input = settings.video.inputs.find((item) => item.id === output.videoInputId);
    if (!input || !input.enabled || !input.source.trim()) {
      return "La entrada de vídeo elegida no está activa.";
    }
  }
  const routing = videoRoutingError(
    settings,
    usesProgram ? undefined : output.videoInputId,
    output.audioSource,
    output.audioSourceId,
  );
  if (routing) return routing;
  if (output.kind === "rtmp") return output.viaCloud ? null : rtmpUrlError(output.source);
  if (output.kind === "whip") return whipUrlError(output.source);
  if ((output.kind === "screen" || output.kind === "decklink") && !output.source.trim()) {
    return "Indica el dispositivo de salida.";
  }
  return null;
}

function emissionState(
  status: StreamStatus | null | undefined,
  id: string,
  enabled: boolean,
  busy: boolean,
  configError: string | null,
) {
  if (!enabled) return { tone: "idle" as EmissionTone, label: "Inactiva", error: null };
  const out = status?.outputs.find((o) => o.id === id);
  if (out?.state === "reconnecting") {
    return {
      tone: "pending" as EmissionTone,
      label: "Reconectando",
      error: status?.lastError ?? out.error ?? null,
    };
  }
  if (out?.running) {
    return { tone: "live" as EmissionTone, label: "En vivo", error: out.error ?? null };
  }
  if (out?.state === "waiting") return { tone: "pending" as EmissionTone, label: "En espera", error: null };
  if (out?.state === "error") {
    return {
      tone: "error" as EmissionTone,
      label: "Error",
      error: out.error ?? status?.lastError ?? null,
    };
  }
  if (configError) {
    return { tone: "error" as EmissionTone, label: "Configuración", error: configError };
  }
  if (busy) return { tone: "pending" as EmissionTone, label: "Conectando", error: null };
  if (out) return { tone: "idle" as EmissionTone, label: "Detenida", error: out.error ?? null };
  if (status?.running) {
    return {
      tone: "pending" as EmissionTone,
      label: "Reiniciar emisión",
      error: "Salida añadida o cambiada después de empezar: pulsa «Aplicar cambios» para emitirla.",
    };
  }
  return { tone: "idle" as EmissionTone, label: "Sin iniciar", error: null };
}

function VideoRoutingFields({
  inputs,
  audioDevices,
  videoInputId,
  audioSource,
  audioSourceId,
  onChange,
  onRefreshAudio,
}: {
  inputs: Settings["video"]["inputs"];
  audioDevices: VideoCaptureDevice[];
  videoInputId?: string;
  audioSource?: VideoAudioSource;
  audioSourceId?: string;
  onChange: (patch: {
    videoInputId?: string;
    audioSource?: VideoAudioSource;
    audioSourceId?: string;
  }) => void;
  onRefreshAudio: () => void;
}) {
  const chosen = inputs.find((i) => i.id === videoInputId);
  // El audio de la propia entrada: NDI trae el suyo; una capturadora, el de su dispositivo.
  const inputAudio = chosen && (chosen.kind === "ndi" || chosen.kind === "capture");
  const source: VideoAudioSource =
    audioSource === "device" ? "device" : audioSource === "input" && inputAudio ? "input" : "mixer";
  return (
    <>
      <div className="field-row">
        <label className="field">
          <span className="field-label">
              Fuente de vídeo <Help>Qué imagen lleva esta salida. PGM: lo que eliges en la botonera VÍDEO (cámara, videoclip o cartela). Playout: solo la música, sin cámaras nunca. También puede ir fija a una entrada.</Help>
            </span>
          <select
            value={videoInputId || "program"}
            onChange={(e) => onChange({ videoInputId: e.target.value })}
          >
            <option value="nowplaying">Playout (videoclip o cartela, sin cámaras)</option>
            <option value="program">PGM (botonera VÍDEO)</option>
            {inputs.map((input) => (
              <option key={input.id} value={input.id}>
                {input.name.trim() || input.source} · {input.kind}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">
              Fuente de audio <Help>Qué sonido lleva esta salida. Bus Streaming: el mismo sonido que se emite por la radio. Embebido: el que trae la propia cámara o fuente.</Help>
            </span>
          <select
            value={source}
            onChange={(e) =>
              onChange({
                audioSource: e.target.value as VideoAudioSource,
              })
            }
          >
            <option value="mixer">Bus Streaming (encoders)</option>
            {inputAudio && (
              <option value="input">
                Audio embebido de la fuente {chosen.kind === "ndi" ? "NDI" : "de vídeo"} ({chosen.name.trim() || chosen.source})
              </option>
            )}
            <option value="device">Otro dispositivo de audio</option>
          </select>
        </label>
      </div>
      {source === "device" && (
        <div className="ndi-source-row">
          <label className="field">
            <span className="field-label">
              Dispositivo de audio <Help>La tarjeta o entrada de la que se toma el sonido.</Help>
            </span>
            <select
              value={audioSourceId ?? ""}
              onChange={(e) => onChange({ audioSourceId: e.target.value })}
            >
              <option value="">Elegir dispositivo…</option>
              {audioDevices.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.name}
                </option>
              ))}
              {audioSourceId && !audioDevices.some((device) => device.id === audioSourceId) && (
                <option value={audioSourceId}>{audioSourceId} (manual)</option>
              )}
            </select>
          </label>
          <button type="button" className="btn btn-sm" onClick={onRefreshAudio}>
            Buscar
          </button>
        </div>
      )}
      {source === "device" && audioDevices.length === 0 && (
        <Help>
          No se han detectado entradas de audio. Pulsa «Buscar» en Ajustes &gt; Vídeo para
          actualizar la lista.
        </Help>
      )}
      {source === "device" &&
        !!audioSourceId &&
        audioDevices.length > 0 &&
        !audioDevices.some((device) => device.id === audioSourceId) && (
          <p className="form-error">
            Ese dispositivo no aparece como entrada de audio. Elige uno de la lista o usa «Bus
            Streaming».
          </p>
        )}
      <Help>
        El audio se usa en las salidas RTMP y NDI. La opción de la consola envía la misma señal que
        los encoders de audio.
      </Help>
    </>
  );
}

export function StreamingTab({
  settings,
  onChange,
  streamStatus = null,
  streamBusy = false,
  onRestartStream,
  onToggleStreamGroup,
}: Props) {
  const st = settings.streaming;
  // Solo se edita un encoder a la vez; el resto se ve como lista de una línea.
  const [editing, setEditing] = useState<string | null>(null);
  const set = (patch: Partial<StreamingSettings>) =>
    onChange({ ...settings, streaming: { ...st, ...patch } });

  const updateStream = (id: string, patch: Partial<IcecastStream>) =>
    set({
      icecast: st.icecast.map((x) => (x.id === id ? { ...x, ...patch } : x)),
    });

  const addStream = (codec: IcecastCodec, protocol: AudioStreamProtocol = "icecast") => {
    const created = newStream(codec, settings, protocol);
    set({ icecast: [...st.icecast, created] });
    setEditing(created.id);
  };


  const emissions = [
    ...st.icecast.map((s) => ({
      key: `icecast:${s.id}`,
      name: s.name.trim() || (streamProtocol(s) === "srt" ? "SRT" : "Icecast"),
      detail: `${codecSummary(s)} · ${streamTarget(s)}${
        streamProtocol(s) === "icecast" && s.tls ? " · TLS" : ""
      }`,
      enabled: s.enabled,
      configError: s.enabled ? icecastConfigError(s) : null,
    })),
    ...settings.video.outputs.map((output) => ({
      key: `video:${output.id}`,
      name: output.name.trim() || VIDEO_OUTPUT_KIND[output.kind],
      detail: videoOutputSummary(output, settings.video.maxHeight ?? 720),
      enabled: output.enabled,
      configError: output.enabled ? videoOutputConfigError(settings, output) : null,
    })),
  ];
  const rows = emissions.map((emission) => ({
    ...emission,
    status: emissionState(
      streamStatus,
      emission.key,
      emission.enabled,
      streamBusy,
      emission.configError,
    ),
    log: streamStatus?.outputs.find((output) => output.id === emission.key)?.log ?? null,
    stats: streamStatus?.outputs.find((output) => output.id === emission.key)?.stats ?? null,
  }));
  const statusByKey = new Map(rows.map((row) => [row.key, row.status]));
  const dotFor = (key: string) => {
    const status = statusByKey.get(key);
    return (
      <span
        className={`stream-status-dot ${status?.tone ?? "idle"}`}
        title={status?.label ?? "Sin iniciar"}
        aria-label={status?.label ?? "Sin iniciar"}
      />
    );
  };
  const anyError = rows.some((row) => row.status.tone === "error");
  const hasRowError = rows.some((row) => row.status.error);
  const globalError = hasRowError ? null : streamStatus?.lastError ?? null;
  const headerTone: EmissionTone = anyError
    ? "error"
    : streamStatus?.running
      ? "live"
      : streamBusy
        ? "pending"
        : "idle";
  const headerLabel = anyError
    ? streamStatus?.running
      ? "EN VIVO CON ERRORES"
      : "CON ERRORES"
    : streamStatus?.running
      ? "EN VIVO"
      : streamBusy
        ? "CONECTANDO"
        : "DETENIDA";
  const audioRunning = streamStatus?.outputs.some((output) => (output.running || output.state === "waiting") && output.kind === "icecast") ?? false;
  const videoRunning = streamStatus?.outputs.some((output) => (output.running || output.state === "waiting") && (output.kind === "rtmp" || output.kind === "whip")) ?? false;
  const audioReady = st.icecast.some((stream) => stream.enabled);
  const videoReady = settings.video.enabled && settings.video.outputs.some((output) => output.enabled && (output.kind === "rtmp" || output.kind === "whip"));

  return (
    <>
      <div className="camp-head">
        <div>
          <h4>Streaming</h4>
          <Help>
            Emisión de audio a Icecast en FLAC o AAC y salidas de vídeo (pantalla, SDI, NDI o RTMP).
            El motor usa FFmpeg y se inicia con el botón EMITIR de la cabecera. Cada salida elige su
            fuente de vídeo y de audio. La captura de audio toma lo que envíes a la salida Streaming
            de la consola (canales o buses); si nada va a ella, toma el mismo bus que el VU de salida.
            PCM 48 kHz estéreo.
          </Help>
        </div>
      </div>

      <div className="stream-actions">
        <button
          type="button"
          className="btn btn-sm"
          disabled={streamBusy || (!audioRunning && !audioReady)}
          onClick={() => onToggleStreamGroup?.("audio", !audioRunning)}
        >
          {audioRunning ? "Detener audio" : "Emitir audio"}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={streamBusy || (!videoRunning && !videoReady)}
          onClick={() => onToggleStreamGroup?.("video", !videoRunning)}
        >
          {videoRunning ? "Detener vídeo" : "Emitir vídeo"}
        </button>
      </div>

      <div className="stream-status-panel" aria-label="Estado de los encoders">
        <div className="stream-status-head">
          <span>Estado de los encoders</span>
          <span className="stream-status-head-actions">
            {streamStatus?.running && onRestartStream && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={streamBusy}
                onClick={onRestartStream}
                title="Detener y volver a emitir para aplicar las salidas y ajustes nuevos"
              >
                {streamBusy ? "Aplicando…" : "Aplicar cambios"}
              </button>
            )}
            <span className={`stream-status-summary ${headerTone}`}>{headerLabel}</span>
          </span>
        </div>
        {rows.map((row) => (
          <div className="stream-status-item" key={row.key}>
            <div className="stream-status-row">
              <span className={`stream-status-dot ${row.status.tone}`} aria-hidden="true" />
              <strong className="stream-status-name" title={row.name}>
                {row.name}
              </strong>
              <span className="stream-status-detail" title={row.detail}>
                {row.detail}
              </span>
              <span className={`stream-status-label ${row.status.tone}`}>
                {row.status.label}
              </span>
            </div>
            {row.status.error && (
              <p className="stream-status-error" title={row.status.error}>
                {row.status.error}
              </p>
            )}
            {row.stats && (
              <p className="hint stream-status-stats" title="Velocidad 1.00x = en tiempo real. Si las duplicadas suben sin parar, la fuente no llega a tiempo; si la velocidad baja de 1, no da abasto el ordenador o la subida a internet.">
                {row.stats}
              </p>
            )}
            {row.log && (
              <details className="stream-status-log">
                <summary>Registro de FFmpeg</summary>
                <pre>{row.log}</pre>
              </details>
            )}
          </div>
        ))}
        {globalError && (
          <p className="stream-status-error" title={globalError}>
            {globalError}
          </p>
        )}
      </div>

      <Help>
        OmniCaster descarga FFmpeg sola y lo mantiene al día (Ajustes &gt; Mantenimiento). Si
        prefieres uno concreto, pon <code>ffmpeg.exe</code> junto a OmniCaster.exe y se usará ese.
      </Help>

      <label className="check-row">
        <input type="checkbox" checked={!!st.autoStart} onChange={(e) => set({ autoStart: e.target.checked })} />
        <span>
          Emitir el audio al iniciar OmniCaster <Help>Al abrir el programa se conecta solo a los servidores de audio, sin pulsar EMITIR AUDIO. Útil si el equipo se reinicia sin nadie delante.</Help>
        </span>
      </label>
      <label className="check-row">
        <input type="checkbox" checked={!!st.autoStartVideo} onChange={(e) => set({ autoStartVideo: e.target.checked })} />
        <span>
          Emitir el vídeo al iniciar OmniCaster <Help>Al abrir el programa empiezan solas las salidas de vídeo RTMP y WHIP activadas, sin pulsar EMITIR VÍDEO. Tarda unos segundos más que el audio, para que la cámara ya esté abierta. Ojo: si la cámara está puesta en antena, se verá en cuanto arranque.</Help>
        </span>
      </label>

      <fieldset className="fieldset">
        <legend>Audio por Icecast y SRT</legend>
          <Help>
            Icecast (HTTP) sirve la señal a los oyentes a través de un servidor
            Icecast: FLAC sin pérdida, AAC o MP3. SRT (Secure Reliable
            Transport) es el enlace de contribución para llevar el programa a un
            centro emisor o a un codificador/receptor de FM por internet: va en
            MPEG-TS con AAC, MP3 o MP2, recupera los paquetes perdidos dentro de
            la latencia que pongas y puede ir cifrado. Para el equipo del centro
            emisor está el Receptor SRT de OmniCaster (scripts/linux/receptor-srt
            en el repositorio): recibe la señal y la saca por la tarjeta de sonido
            hacia el emisor, con audio de backup si se corta.
          </Help>
        <div className="stream-list">
          {st.icecast.map((s) => {
            const isOpen = editing === s.id;
            return (
              <div
                className={`stream-card ${isOpen ? "stream-card-open" : "stream-row"}`}
                key={s.id}
              >
                {isOpen ? (
                  <div className="io-card-head">
                    <input
                      aria-label="Nombre de la emisión"
                      className="io-name"
                      value={s.name}
                      placeholder="Nombre de la emisión"
                      onChange={(e) =>
                        updateStream(s.id, { name: e.target.value })
                      }
                    />
                    <select
                      aria-label="Protocolo"
                      value={streamProtocol(s)}
                      title="Protocolo"
                      onChange={(e) => {
                        const protocol = e.target.value as AudioStreamProtocol;
                        const codec = STREAM_CODECS[protocol].includes(s.codec)
                          ? s.codec
                          : protocol === "srt" ? "aac" : "flac";
                        updateStream(s.id, {
                          protocol,
                          codec,
                          viaCloud: protocol === "srt" && !!s.viaCloud,
                          bitrateKbps: codec === s.codec ? s.bitrateKbps : defaultBitrate(codec),
                          port: protocol === "srt" && s.port === 8000 ? 9710 : protocol === "icecast" && s.port === 9710 ? 8000 : s.port,
                        });
                      }}
                    >
                      <option value="icecast">Icecast</option>
                      <option value="srt">SRT</option>
                    </select>
                    <select
                      aria-label="Códec"
                      value={s.codec}
                      onChange={(e) => {
                        const codec = e.target.value as IcecastCodec;
                        updateStream(s.id, {
                          codec,
                          bitrateKbps:
                            codec === "flac" || codec === "pcm"
                              ? 0
                              : s.codec === "flac" || s.codec === "pcm" || !s.bitrateKbps
                                ? defaultBitrate(codec)
                                : s.bitrateKbps,
                        });
                      }}
                    >
                      {STREAM_CODECS[streamProtocol(s)].map((c) => (
                        <option key={c} value={c}>{CODEC_NAME[c]}</option>
                      ))}
                    </select>
                    <label className="check-field io-on">
                      <input
                        type="checkbox"
                        checked={s.enabled}
                        onChange={(e) =>
                          updateStream(s.id, { enabled: e.target.checked })
                        }
                      />
                      Activa
                    </label>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setEditing(null)}
                    >
                      Listo
                    </button>
                    <button
                      aria-label="Quitar emisión"
                      type="button"
                      className="ghost-btn io-del"
                      title="Quitar emisión"
                      onClick={() => {
                        set({
                          icecast: st.icecast.filter((x) => x.id !== s.id),
                        });
                        setEditing(null);
                      }}
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                ) : (
                  <div className="stream-line">
                    <input
                      type="checkbox"
                      checked={s.enabled}
                      title={s.enabled ? "Activa" : "Inactiva"}
                      aria-label={`Activar ${s.name}`}
                      onChange={(e) =>
                        updateStream(s.id, { enabled: e.target.checked })
                      }
                    />
                    {dotFor(`icecast:${s.id}`)}
                    <strong className="stream-line-name">
                      {s.name || "Sin nombre"}
                    </strong>
                    <span className="stream-line-codec">
                      {streamProtocol(s) === "srt" ? "SRT · " : ""}
                      {codecSummary(s)}
                    </span>
                    <span className="stream-line-url">{streamTarget(s)}</span>
                    <button
                      type="button"
                      className="ghost-btn"
                      title="Editar emisión"
                      aria-label={`Editar ${s.name}`}
                      onClick={() => setEditing(s.id)}
                    >
                      <IconEdit size={14} />
                    </button>
                    <button
                      aria-label="Quitar emisión"
                      type="button"
                      className="ghost-btn io-del"
                      title="Quitar emisión"
                      onClick={() =>
                        set({
                          icecast: st.icecast.filter((x) => x.id !== s.id),
                        })
                      }
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                )}

                {isOpen && (
                  <>
                    {streamProtocol(s) === "srt" && (
                      <div className="stream-grid">
                        {s.srtMode !== "listener" && (
                          <ViaCloud
                            on={!!s.viaCloud}
                            que="el servidor, el puerto y la clave"
                            onChange={(on) =>
                              updateStream(
                                s.id,
                                on
                                  ? { viaCloud: true, srtMode: "caller", host: "", srtPassphrase: "", srtStreamId: "", codec: "pcm", bitrateKbps: 0, syncMarks: true, syncVia: "cloud", syncUrl: "", syncToken: "" }
                                  : { viaCloud: false },
                              )
                            }
                          />
                        )}
                        {!s.viaCloud && (
                          <>
                        <label className="field">
                          <span className="field-label">
                            Modo de conexión
                            <Help>
                              Caller: OmniCaster llama al receptor (el codificador
                              del centro emisor está en modo listener). Listener:
                              OmniCaster abre el puerto y espera a que el receptor
                              llame (el equipo de la antena está en modo caller);
                              abre ese puerto UDP en el cortafuegos. Por defecto el
                              9710: el 9000 lo usa la API tipo RadioBOSS. En listener
                              solo se atiende a un receptor a la vez.
                            </Help>
                          </span>
                          <select
                            value={s.srtMode ?? "caller"}
                            onChange={(e) =>
                              updateStream(s.id, {
                                srtMode: e.target.value === "listener" ? "listener" : "caller",
                                // Al pasar a listener sin clave, se pone una automática.
                                ...(e.target.value === "listener" && !(s.srtPassphrase ?? "").trim() ? { srtPassphrase: newSrtKey() } : {}),
                              })
                            }
                          >
                            <option value="caller">Caller (llama al receptor)</option>
                            <option value="listener">Listener (espera la llamada)</option>
                          </select>
                        </label>
                        {s.srtMode === "listener" && (
                          <label className="field">
                            <span className="field-label">
                              Dirección pública
                              <Help>
                                Dominio o IP por la que los Receptores SRT llegan a este
                                equipo desde internet. Si estás unido a un maestro, se
                                publica allí con el puerto, la latencia y la clave, y los
                                receptores dados de alta en el maestro se conectan solos.
                                Vacía: el maestro usa la IP pública desde la que le llega
                                este equipo. Abre en el router el puerto UDP de la emisión
                                hacia este equipo. FFmpeg en listener atiende a un receptor
                                a la vez: para dos receptores, dos emisiones con puertos
                                distintos.
                              </Help>
                            </span>
                            <input
                              value={s.srtPublicHost ?? ""}
                              placeholder="La que vea el maestro"
                              onChange={(e) => updateStream(s.id, { srtPublicHost: e.target.value })}
                            />
                          </label>
                        )}
                        <label className="field">
                          <span className="field-label">
              Receptor <Help>Dirección (IP o dominio) del equipo que recibe la señal.</Help>
            </span>
                          <input
                            value={s.host}
                            disabled={s.srtMode === "listener"}
                            placeholder={s.srtMode === "listener" ? "Todas las interfaces" : "IP o dominio del receptor"}
                            onChange={(e) => updateStream(s.id, { host: e.target.value })}
                          />
                        </label>
                        <label className="field">
                          <span className="field-label">
              Puerto UDP <Help>Puerto por el que viaja la señal SRT. Tiene que ser el mismo en los dos lados y estar abierto en el router del que espera la llamada.</Help>
            </span>
                          <input
                            type="number"
                            min={1}
                            max={65535}
                            value={s.port}
                            onChange={(e) =>
                              updateStream(s.id, { port: Math.max(1, Number(e.target.value) || 9710) })
                            }
                          />
                        </label>
                        <label className="field">
                          <span className="field-label">
                            Latencia
                            <Help>
                              Buffer de recuperación de SRT: el tiempo que el
                              receptor espera para pedir y recibir de nuevo los
                              paquetes perdidos. Debe ser igual en los dos
                              extremos (se usa la mayor). Por internet, entre 3 y
                              4 veces el ping al receptor; 500 ms suele bastar, y
                              en enlaces malos (4G, wifi) 1000–2000 ms.
                            </Help>
                          </span>
                          <span className="field-unit">
                            <input
                              type="number"
                              min={20}
                              max={8000}
                              step={10}
                              value={s.srtLatencyMs ?? 500}
                              onChange={(e) =>
                                updateStream(s.id, {
                                  srtLatencyMs: Math.min(8000, Math.max(20, Number(e.target.value) || 500)),
                                })
                              }
                            />
                            ms
                          </span>
                        </label>
                        <label className="field">
                          <span className="field-label">
                            Clave de cifrado
                            <Help>
                              Passphrase AES-128 de SRT, de 10 a 64 caracteres. En modo
                              listener se genera sola y, si este equipo está unido a un
                              maestro, se publica allí: los Receptores SRT dados de alta
                              en el maestro la reciben con su credencial, así que no hay
                              que copiarla a ningún sitio. «Otra» la cambia (los
                              receptores toman la nueva en unos minutos). Para un
                              receptor sin maestro, tiene que ser la misma en los dos
                              extremos. Vacía = sin cifrar.
                            </Help>
                          </span>
                          <span className="field-unit">
                            <input
                              type="password"
                              value={s.srtPassphrase ?? ""}
                              placeholder="Sin cifrar"
                              onChange={(e) => updateStream(s.id, { srtPassphrase: e.target.value })}
                            />
                            <button
                              type="button"
                              className="btn btn-sm"
                              title="Generar clave"
                              onClick={() => updateStream(s.id, { srtPassphrase: newSrtKey() })}
                            >
                              Otra
                            </button>
                          </span>
                        </label>
                        <label className="field">
                          <span className="field-label">
                            Stream ID
                            <Help>
                              Identificador que algunos receptores y servidores SRT
                              piden para saber qué señal es. Solo se manda en modo
                              caller. Déjalo vacío si el receptor no lo pide; con el
                              Receptor SRT de OmniCaster, siempre vacío (lo rechaza).
                            </Help>
                          </span>
                          <input
                            value={s.srtStreamId ?? ""}
                            disabled={s.srtMode === "listener"}
                            placeholder="Opcional"
                            onChange={(e) => updateStream(s.id, { srtStreamId: e.target.value })}
                          />
                        </label>
                          </>
                        )}
                        <label className="field">
                          <span className="field-label">
              Bitrate <Help>Cuántos datos por segundo se envían. Más bitrate es más calidad, pero necesita más subida de internet.</Help>
            </span>
                          <span className="field-unit">
                            <input
                              type="number"
                              min={32}
                              max={512}
                              value={s.bitrateKbps}
                              onChange={(e) =>
                                updateStream(s.id, { bitrateKbps: Math.max(0, Number(e.target.value) || 0) })
                              }
                            />
                            kbps
                          </span>
                        </label>
                        <label className="field">
                          <span className="field-label">
              Frecuencia <Help>Muestras de audio por segundo. 48 kHz es lo habitual en radio y vídeo; 44,1 kHz es la del CD.</Help>
            </span>
                          <select
                            value={s.sampleRate}
                            onChange={(e) => updateStream(s.id, { sampleRate: Number(e.target.value) })}
                          >
                            <option value={44100}>44.1 kHz</option>
                            <option value={48000}>48 kHz</option>
                          </select>
                        </label>
                        <label className="field">
                          <span className="field-label">
              Canales <Help>Estéreo para música. Mono ocupa la mitad y sirve para voz o conexiones muy justas.</Help>
            </span>
                          <select
                            value={s.channels}
                            onChange={(e) =>
                              updateStream(s.id, { channels: Number(e.target.value) === 1 ? 1 : 2 })
                            }
                          >
                            <option value={1}>Mono</option>
                            <option value={2}>Estéreo</option>
                          </select>
                        </label>
                        <label className="field">
                          <span className="field-label">
                            Nombre del servicio
                            <Help>
                              Nombre que va en el MPEG-TS (service_name); algunos
                              receptores lo enseñan en pantalla.
                            </Help>
                          </span>
                          <input
                            value={s.stationName}
                            onChange={(e) => updateStream(s.id, { stationName: e.target.value })}
                          />
                        </label>
                        {s.codec === "pcm" ? (
                          <SyncMarksFields stream={s} onChange={(p) => updateStream(s.id, p)} />
                        ) : (
                          <div className="field stream-wide">
                            <span className="hint">
                              Marcas de sincronía para StreamCore: solo con códec PCM.{" "}
                              <button type="button" className="btn btn-sm" onClick={() => updateStream(s.id, { codec: "pcm", bitrateKbps: 0 })}>
                                Pasar a PCM
                              </button>
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                    {streamProtocol(s) === "icecast" && (<>
                    <div className="stream-grid">
                      <label className="field">
                        <span className="field-label">
              Servidor <Help>Dirección del servidor de streaming, sin http:// ni el puerto.</Help>
            </span>
                        <input
                          value={s.host}
                          placeholder="icecast.midominio.com"
                          onChange={(e) =>
                            updateStream(s.id, { host: e.target.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">
              Puerto <Help>El puerto del servidor. En Icecast suele ser 8000; con HTTPS, 443 u otro que indique el proveedor.</Help>
            </span>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          value={s.port}
                          onChange={(e) =>
                            updateStream(s.id, {
                              port: Math.max(1, Number(e.target.value) || 8000),
                            })
                          }
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">
              Montaje <Help>El nombre del canal dentro del servidor, empezando por «/». Es el final de la dirección que abren los oyentes.</Help>
            </span>
                        <input
                          value={s.mount}
                          placeholder="/miradio"
                          onChange={(e) =>
                            updateStream(s.id, { mount: e.target.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">
              Usuario <Help>El usuario para emitir. En Icecast casi siempre es «source».</Help>
            </span>
                        <input
                          value={s.username}
                          onChange={(e) =>
                            updateStream(s.id, { username: e.target.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">
              Contraseña <Help>La contraseña para emitir que te da tu proveedor. No es la de administración.</Help>
            </span>
                        <input
                          type="password"
                          value={s.password}
                          onChange={(e) =>
                            updateStream(s.id, { password: e.target.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">
              Bitrate <Help>Cuántos datos por segundo se envían. Más bitrate es más calidad, pero necesita más subida de internet.</Help>
            </span>
                        <span className="field-unit">
                          <input
                            type="number"
                            min={0}
                            max={1024}
                            value={s.bitrateKbps}
                            disabled={s.codec === "flac" || s.codec === "pcm"}
                            onChange={(e) =>
                              updateStream(s.id, {
                                bitrateKbps: Math.max(
                                  0,
                                  Number(e.target.value) || 0,
                                ),
                              })
                            }
                          />
                          kbps
                        </span>
                      </label>
                      <label className="field">
                        <span className="field-label">
              Frecuencia <Help>Muestras de audio por segundo. 48 kHz es lo habitual en radio y vídeo; 44,1 kHz es la del CD.</Help>
            </span>
                        <select
                          value={s.sampleRate}
                          onChange={(e) =>
                            updateStream(s.id, {
                              sampleRate: Number(e.target.value),
                            })
                          }
                        >
                          <option value={44100}>44.1 kHz</option>
                          <option value={48000}>48 kHz</option>
                        </select>
                      </label>
                      <label className="field">
                        <span className="field-label">
              Canales <Help>Estéreo para música. Mono ocupa la mitad y sirve para voz o conexiones muy justas.</Help>
            </span>
                        <select
                          value={s.channels}
                          onChange={(e) =>
                            updateStream(s.id, {
                              channels: Number(e.target.value) === 1 ? 1 : 2,
                            })
                          }
                        >
                          <option value={1}>Mono</option>
                          <option value={2}>Estéreo</option>
                        </select>
                      </label>
                      <label className="field">
                        <span className="field-label">
              Nombre del stream <Help>Nombre de la emisora que ven los reproductores y los directorios.</Help>
            </span>
                        <input
                          value={s.stationName}
                          onChange={(e) =>
                            updateStream(s.id, { stationName: e.target.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">
              Género <Help>El estilo que se anuncia en los directorios (por ejemplo, Pop).</Help>
            </span>
                        <input
                          value={s.genre}
                          placeholder="Variado"
                          onChange={(e) =>
                            updateStream(s.id, { genre: e.target.value })
                          }
                        />
                      </label>
                      <label className="field stream-wide">
                        <span className="field-label">
              Descripción <Help>Texto corto sobre la emisora que ven los directorios y algunos reproductores.</Help>
            </span>
                        <input
                          value={s.description}
                          onChange={(e) =>
                            updateStream(s.id, { description: e.target.value })
                          }
                        />
                      </label>
                      <StatsFields stream={s} onChange={(stats) => updateStream(s.id, { stats, statsUrl: undefined })} />
                      {s.codec === "flac" ? (
                        <SyncMarksFields stream={s} onChange={(p) => updateStream(s.id, p)} />
                      ) : (
                        <div className="field stream-wide">
                          <span className="hint">
                            Marcas de sincronía para StreamCore (letras al segundo): solo con códec FLAC.{" "}
                            <Help>
                              Las marcas cuentan las muestras exactas de la conexión FLAC (Ogg). Para StreamCore conviene
                              mandar FLAC: es sin pérdida y StreamCore ya hace las versiones AAC para los oyentes.
                            </Help>{" "}
                            <button type="button" className="btn btn-sm" onClick={() => updateStream(s.id, { codec: "flac" })}>
                              Pasar a FLAC
                            </button>
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="stream-checks">
                      <label className="check-field">
                        <input
                          type="checkbox"
                          checked={s.tls}
                          onChange={(e) =>
                            updateStream(s.id, { tls: e.target.checked })
                          }
                        />
                        HTTPS / TLS <Help>Conexión cifrada con el servidor. Márcalo solo si el servidor la admite en ese puerto.</Help>
                      </label>
                      <label className="check-field">
                        <input
                          type="checkbox"
                          checked={s.public}
                          onChange={(e) =>
                            updateStream(s.id, { public: e.target.checked })
                          }
                        />
                        Anunciar en el directorio público <Help>Pide que la emisión aparezca en los listados públicos de radios de Icecast.</Help>
                      </label>
                    </div>
                    </>)}
                  </>
                )}
              </div>
            );
          })}
        </div>
        <div className="stream-add">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => addStream("flac")}
          >
            <IconPlus size={14} /> Añadir FLAC
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => addStream("aac")}
          >
            <IconPlus size={14} /> Añadir AAC
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => addStream("mp3")}
          >
            <IconPlus size={14} /> Añadir MP3
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => addStream("aac", "srt")}
          >
            <IconPlus size={14} /> Añadir SRT
          </button>
        </div>
      </fieldset>

      <VideoOutputsEditor
        settings={settings}
        onChange={onChange}
        statusByKey={statusByKey}
        kinds={["rtmp", "whip"]}
        title="Salidas de vídeo por internet (RTMP / WHIP)"
        hint="YouTube, Facebook, Twitch, Restream… Cada salida elige su vídeo y su audio (el bus Streaming de la consola o el embebido de una capturadora). WHIP (Restream) da latencia sub-segundo: pega la «URL WHIP» que te da Restream. Las salidas locales (pantalla/HDMI, NDI, tarjeta SDI) se configuran en Ajustes › Vídeo. Si cambias salidas con la emisión en marcha, pulsa «Aplicar cambios»."
      />

      <Advanced id="streaming" title="Señales que entran de fuera (avanzado)" changed={!!settings.studioRelay?.enabled || !!settings.netInputs?.length}>
      <StudioRelayFields settings={settings} onChange={onChange} />

      <NetInputsFields settings={settings} onChange={onChange} />
      </Advanced>
    </>
  );
}

/**
 * Lista editable de salidas de vídeo de ciertos tipos. Streaming muestra las
 * RTMP; Ajustes › Vídeo, las locales (pantalla/HDMI, NDI, tarjeta SDI).
 * Todas viven en settings.video.outputs.
 */
export function VideoOutputsEditor({
  settings,
  onChange,
  statusByKey,
  kinds,
  title,
  hint,
}: {
  settings: Settings;
  onChange: (s: Settings) => void;
  statusByKey?: Map<string, { tone: string; label: string }>;
  kinds: VideoOutputKind[];
  title: string;
  hint: string;
}) {
  const [captureDevices, setCaptureDevices] = useState<VideoCaptureDevice[]>([]);
  const refreshCapture = useCallback(() => {
    void listVideoCaptureDevices()
      .then(setCaptureDevices)
      .catch(() => setCaptureDevices([]));
  }, []);
  useEffect(() => {
    refreshCapture();
  }, [refreshCapture]);
  const audioDevices = captureDevices.filter((device) => device.kind === "audio");
  // Solo una abierta; el resto en una línea.
  const [editingVideo, setEditingVideo] = useState<string | null>(null);
  const mine = settings.video.outputs.filter((output) => kinds.includes(output.kind));
  const setVideo = (patch: Partial<Settings["video"]>) =>
    onChange({ ...settings, video: { ...settings.video, ...patch } });
  const updateVideoOutput = (id: string, patch: Partial<VideoOutput>) =>
    setVideo({
      outputs: settings.video.outputs.map((output) =>
        output.id === id ? { ...output, ...patch } : output,
      ),
    });
  const addVideoOutput = () => {
    const created = { ...newVideoOutput(), kind: kinds[0] };
    if (created.kind === "rtmp") created.source = "";
    if (created.kind === "ndi") created.source = "OmniCaster Programa";
    if (created.kind === "decklink") created.source = "0";
    setVideo({ outputs: [...settings.video.outputs, created] });
    setEditingVideo(created.id);
  };
  const removeVideoOutput = (id: string) => {
    setVideo({ outputs: settings.video.outputs.filter((output) => output.id !== id) });
    setEditingVideo((current) => (current === id ? null : current));
  };
  return (
      <fieldset className="fieldset">
        <legend>
          {title} <Help>{hint}</Help>
        </legend>
        {mine.length === 0 && <p className="hint">Todavía no hay ninguna. Pulsa «Añadir salida».</p>}
        <div className="stream-list">
          {mine.map((output) => {
            const isOpen = editingVideo === output.id;
            const status = statusByKey?.get(`video:${output.id}`);
            return (
              <div
                className={`stream-card ${isOpen ? "stream-card-open" : "stream-row"}`}
                key={output.id}
              >
                {isOpen ? (
                  <div className="io-card-head">
                    <input
                      aria-label="Nombre de la salida"
                      className="io-name"
                      value={output.name}
                      placeholder="Nombre de la salida"
                      onChange={(e) =>
                        updateVideoOutput(output.id, { name: e.target.value })
                      }
                    />
                    <select
                      aria-label="Tipo de salida"
                      value={output.kind}
                      onChange={(e) => {
                        const kind = e.target.value as VideoOutputKind;
                        updateVideoOutput(output.id, {
                          kind,
                          source:
                            kind === "ndi"
                              ? output.name && output.name !== "Salida"
                                ? output.name
                                : "OmniCaster Programa"
                              : kind === "screen"
                                ? "0"
                                : "",
                        });
                      }}
                    >
                      {kinds.map((kind) => (
                        <option key={kind} value={kind}>
                          {VIDEO_OUTPUT_KIND[kind]}
                        </option>
                      ))}
                    </select>
                    <label className="check-field io-on">
                      <input
                        type="checkbox"
                        checked={output.enabled}
                        onChange={(e) =>
                          updateVideoOutput(output.id, { enabled: e.target.checked })
                        }
                      />
                      Activa
                    </label>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setEditingVideo(null)}
                    >
                      Guardar
                    </button>
                    <button
                      aria-label="Quitar salida"
                      type="button"
                      className="ghost-btn io-del"
                      title="Quitar salida"
                      onClick={() => removeVideoOutput(output.id)}
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                ) : (
                  <div className="stream-line">
                    <input
                      type="checkbox"
                      checked={output.enabled}
                      title={output.enabled ? "Activa" : "Inactiva"}
                      aria-label={`Activar ${output.name || VIDEO_OUTPUT_KIND[output.kind]}`}
                      onChange={(e) =>
                        updateVideoOutput(output.id, { enabled: e.target.checked })
                      }
                    />
                    <span
                      className={`stream-status-dot ${status?.tone ?? "idle"}`}
                      title={status?.label ?? "Sin iniciar"}
                      aria-label={status?.label ?? "Sin iniciar"}
                    />
                    <MonitorThumb id={output.id} active={status?.tone === "live" && !!output.monitor} />
                    <strong className="stream-line-name">
                      {output.name || "Sin nombre"}
                    </strong>
                    <span className="stream-line-codec">
                      {VIDEO_OUTPUT_KIND[output.kind]}
                    </span>
                    <span className="stream-line-url" title={videoOutputSummary(output, settings.video.maxHeight ?? 720)}>
                      {videoOutputSummary(output, settings.video.maxHeight ?? 720)}
                    </span>
                    <button
                      type="button"
                      className="ghost-btn"
                      title="Editar salida"
                      aria-label={`Editar ${output.name || VIDEO_OUTPUT_KIND[output.kind]}`}
                      onClick={() => setEditingVideo(output.id)}
                    >
                      <IconEdit size={14} />
                    </button>
                    <button
                      aria-label="Quitar salida"
                      type="button"
                      className="ghost-btn io-del"
                      title="Quitar salida"
                      onClick={() => removeVideoOutput(output.id)}
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                )}

                {isOpen && (
                  <>
                    {output.kind === "rtmp" && (
                      <ViaCloud
                        on={!!output.viaCloud}
                        que="la dirección y la clave"
                        onChange={(on) => updateVideoOutput(output.id, on ? { viaCloud: true, source: "" } : { viaCloud: false })}
                      />
                    )}
                    {!(output.kind === "rtmp" && output.viaCloud) && <label className="field">
                      <span className="field-label">
                        {output.kind === "ndi" ? "Nombre de la fuente NDI" : "Destino"}{" "}
                        <Help>{output.kind === "ndi" ? "Con este nombre la verán los demás equipos de la red." : output.kind === "screen" ? "El número del monitor por el que sale: 0 es el principal." : output.kind === "decklink" ? "El número de la tarjeta DeckLink: 0 es la primera." : output.kind === "whip" ? "La dirección WHIP que te da la plataforma, pegada tal cual." : "A dónde se envía. Para YouTube o Facebook, la dirección del servidor, una barra y la clave de emisión."}</Help>
                      </span>
                      <input
                        value={output.source}
                        placeholder={videoOutputPlaceholder(output.kind)}
                        onChange={(e) =>
                          updateVideoOutput(output.id, { source: e.target.value })
                        }
                      />
                    </label>}
                    <VideoRoutingFields
                      inputs={settings.video.inputs}
                      audioDevices={audioDevices}
                      videoInputId={output.videoInputId}
                      audioSource={output.audioSource}
                      audioSourceId={output.audioSourceId}
                      onChange={(patch) => updateVideoOutput(output.id, patch)}
                      onRefreshAudio={refreshCapture}
                    />
                    {(output.kind === "rtmp" || output.kind === "screen") && (
                      <label className="field">
                        <span className="field-label">Fuente de backup (failover)</span>
                        <select
                          value={output.fallbackVideoInputId ?? ""}
                          onChange={(e) =>
                            updateVideoOutput(output.id, { fallbackVideoInputId: e.target.value })
                          }
                        >
                          <option value="">Sin backup</option>
                          <option value="nowplaying">Playout (videoclip o cartela)</option>
                          <option value="program">PGM (botonera VÍDEO)</option>
                          {settings.video.inputs.map((input) => (
                            <option key={input.id} value={input.id}>
                              {input.name.trim() || input.source} · {input.kind}
                            </option>
                          ))}
                        </select>
                        <Help>
                          Si la fuente principal se cae o se congela, la salida pasa sola a este vídeo,
                          siempre con el audio del bus Streaming. Cambiar de fuente aquí reconecta la
                          salida: el directo se corta unos segundos. Para cambios <strong>sin cortes</strong>,
                          emite «PGM»: allí la capturadora o el NDI conmutan al playout y
                          vuelven solos dentro de la ventana, sin tocar la conexión.
                        </Help>
                      </label>
                    )}
                    <div className="io-format">
                      <label className="field">
                        <span className="field-label">
              Ancho <Help>Ancho de la imagen en píxeles. 1280×720 es HD; 1920×1080 es Full HD.</Help>
            </span>
                        <input
                          type="number"
                          min={320}
                          max={7680}
                          value={output.width}
                          onChange={(e) =>
                            updateVideoOutput(output.id, {
                              width: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">
              Alto <Help>Alto de la imagen en píxeles: 720 con 1280 de ancho, 1080 con 1920.</Help>
            </span>
                        <input
                          type="number"
                          min={240}
                          max={4320}
                          value={output.height}
                          onChange={(e) =>
                            updateVideoOutput(output.id, {
                              height: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">
              FPS <Help>Imágenes por segundo. 25 o 30 es lo normal; más FPS da movimiento más suave y gasta más.</Help>
            </span>
                        <input
                          type="number"
                          min={1}
                          max={120}
                          value={output.fps}
                          onChange={(e) =>
                            updateVideoOutput(output.id, {
                              fps: Math.max(1, Number(e.target.value) || 25),
                            })
                          }
                        />
                      </label>
                       {output.kind !== "ndi" && (
                         <label className="field">
                           <span className="field-label">
              Bitrate <Help>Cuántos datos por segundo se envían. Más bitrate es más calidad, pero necesita más subida de internet.</Help>
            </span>
                           <span className="field-unit">
                             <input
                               type="number"
                               min={0}
                               max={100000}
                               value={output.bitrateKbps}
                               onChange={(e) =>
                                 updateVideoOutput(output.id, {
                                   bitrateKbps: Math.max(0, Number(e.target.value) || 0),
                                 })
                               }
                             />
                             kbps
                           </span>
                         </label>
                       )}
                       {(output.kind === "rtmp" || output.kind === "whip") && (
                         <label className="field">
                           <span className="field-label">Retardo vídeo (ms)</span>
                           <input
                             type="number"
                             min={-20000}
                             max={20000}
                             step={50}
                             value={output.videoDelayMs ?? 0}
                             onChange={(e) =>
                               updateVideoOutput(output.id, {
                                 videoDelayMs: Math.max(-20000, Math.min(20000, Math.round(Number(e.target.value) || 0))),
                               })
                             }
                             title="Atrasa el vídeo respecto al audio en esta salida (para encajar cámara y encoders). Negativo: atrasa el audio."
                           />
                         </label>
                       )}
                     </div>
                     {(output.kind === "rtmp" || output.kind === "whip") && (
                       <Help>
                         Retardo del vídeo respecto al audio (solo en esta emisión): positivo atrasa la imagen
                         con «setpts»; negativo atrasa el audio con «adelay». Se aplica al reiniciar la emisión.
                       </Help>
                     )}
                     <label className="check-field">
                       <input
                         type="checkbox"
                         checked={!!output.monitor}
                         onChange={(e) =>
                           updateVideoOutput(output.id, { monitor: e.target.checked })
                         }
                       />
                       Monitorado de salida (retorno) <Help>Enseña en el panel principal lo que se manda a esta salida. Su fluidez se elige en Ajustes › Vídeo › Retorno en el panel.</Help>
                     </label>
                    {(output.kind === "rtmp" || output.kind === "whip") && (
                      <label className="check-field">
                        <input
                          type="checkbox"
                          checked={!!output.onlyLive}
                          onChange={(e) => updateVideoOutput(output.id, { onlyLive: e.target.checked })}
                        />
                        Solo durante los programas (con LIVE activado); si no, emite siempre <Help>La salida arranca al activar LIVE y se para al quitarlo. Pensado para no tener YouTube o Facebook abiertos con música todo el día.</Help>
                      </label>
                    )}
                    {output.kind === "ndi" && (
                      <Help>
                        Sale por NDI con el NDI Runtime (sin FFmpeg especial): la imagen de la fuente
                        de vídeo elegida (mejor «PGM») y el audio de la salida
                        «Streaming» de la consola. Aparece en la red con el nombre indicado arriba.
                      </Help>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
        <div className="stream-add">
          <button type="button" className="btn btn-sm" onClick={addVideoOutput}>
            <IconPlus size={14} /> Añadir salida
          </button>
        </div>
      </fieldset>
  );
}


/** Estadísticas de oyentes de una emisión: del mismo servidor o de otro
 *  (servidor, puerto, TLS, usuario y contraseña de administración, montaje). */
function StatsFields({ stream, onChange }: { stream: IcecastStream; onChange: (s: IcecastStats) => void }) {
  const st = icecastStats(stream);
  const set = (patch: Partial<IcecastStats>) => onChange({ ...st, ...patch });
  return (
    <fieldset className="fieldset stream-wide stats-box">
      <legend>Estadísticas de oyentes</legend>
      <div className="stats-mode">
        <label className="check-field">
          <input type="radio" checked={st.mode === "same"} onChange={() => set({ mode: "same" })} />
          Del mismo servidor de la emisión <Help>Cuenta los oyentes en el mismo servidor al que se emite.</Help>
        </label>
        <label className="check-field">
          <input
            type="radio"
            checked={st.mode === "other"}
            onChange={() => set({ mode: "other", host: st.host || stream.host, port: st.port || stream.port })}
          />
          De otro servidor <Help>Para cuando emites a un servidor y los oyentes se conectan a otro.</Help>
        </label>
        <label className="check-field">
          <input type="radio" checked={st.mode === "off"} onChange={() => set({ mode: "off" })} />
          No contar esta emisión <Help>Esta salida no suma en el número de oyentes.</Help>
        </label>
      </div>
      {st.mode !== "off" && (
        <div className="stream-grid">
          {st.mode === "other" && (
            <>
              <label className="field">
                <span className="field-label">
              Servidor <Help>Dirección del servidor de streaming, sin http:// ni el puerto.</Help>
            </span>
                <input value={st.host} placeholder="149.202.62.254" onChange={(e) => set({ host: e.target.value })} />
              </label>
              <label className="field">
                <span className="field-label">
              Puerto <Help>El puerto del servidor. En Icecast suele ser 8000; con HTTPS, 443 u otro que indique el proveedor.</Help>
            </span>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={st.port}
                  onChange={(e) => set({ port: Math.max(1, Math.min(65535, Number(e.target.value) || 8000)) })}
                />
              </label>
            </>
          )}
          <label className="field">
            <span className="field-label">
              Montaje <Help>El nombre del canal dentro del servidor, empezando por «/». Es el final de la dirección que abren los oyentes.</Help>
            </span>
            <input value={st.mount} placeholder={stream.mount || "/live"} onChange={(e) => set({ mount: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">
              Usuario admin <Help>Usuario de administración de Icecast, no el de emitir. Hace falta solo si el servidor no enseña los oyentes en público.</Help>
            </span>
            <input value={st.user} placeholder="admin" onChange={(e) => set({ user: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">
              Contraseña admin <Help>La contraseña de administración de Icecast.</Help>
            </span>
            <input type="password" value={st.password} placeholder="Solo si hace falta" onChange={(e) => set({ password: e.target.value })} />
          </label>
          {st.mode === "other" && (
            <label className="check-field" style={{ alignSelf: "flex-end" }}>
              <input type="checkbox" checked={st.tls} onChange={(e) => set({ tls: e.target.checked })} />
              TLS/SSL
            </label>
          )}
        </div>
      )}
      <Help>
        Se leen primero las estadísticas públicas del servidor y, si no las da, las de administración con
        el usuario y la contraseña de admin de Icecast (no la de emisión). Montaje vacío = el de esta emisión.
      </Help>
    </fieldset>
  );
}

/**
 * Relevo (VPS): espera la llamada SRT del estudio físico; mientras llega, el
 * estudio va al aire por encima de la programación de este equipo.
 */
function StudioRelayFields({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const r: StudioRelay = { ...STUDIO_RELAY_DEFAULT, ...(settings.studioRelay ?? {}) };
  const set = (patch: Partial<StudioRelay>) => onChange({ ...settings, studioRelay: { ...r, ...patch } });
  const keyBad = r.passphrase !== "" && (r.passphrase.length < 10 || r.passphrase.length > 64);
  return (
    <fieldset className="fieldset">
      <legend>Relevo: señal del estudio</legend>
      <Help>
        Para el equipo de relevo (un VPS con OmniCaster que emite siempre). Espera a que el estudio
        físico le llame por SRT: en cuanto llega su señal, la lista de aquí se pausa con un fundido y
        sale al aire el estudio. Si la señal se corta más de lo indicado en «Retorno a la programación»,
        la lista sigue con la siguiente canción. En el estudio no hay que configurar nada: si este equipo
        está unido al maestro como «Relevo», el maestro le pasa al estudio la dirección, el puerto y la
        clave, y el estudio le manda la señal solo. Abre el puerto en el cortafuegos del proveedor
        (UDP). Solo con el motor nativo.
      </Help>
      <label className="check-row">
        <input type="checkbox" checked={r.enabled} onChange={(e) => set({ enabled: e.target.checked, passphrase: r.passphrase || newSrtKey() })} />
        <span>
          Conmutar al aire al recibir la señal del estudio <Help>Este equipo espera al estudio: cuando llega su señal, la pone en el aire y pausa la lista de aquí; si se corta, la lista sigue.</Help>
        </span>
      </label>
      {r.enabled && (
        <div className="grid2">
          <label className="field">
            <span className="field-label">
              Puerto SRT (UDP) <Help>Puerto donde se espera la señal del estudio. Tiene que estar abierto en el cortafuegos.</Help>
            </span>
            <input type="number" min={1024} max={65535} value={r.port} onChange={(e) => set({ port: Number(e.target.value) || 9720 })} />
          </label>
          <label className="field">
            <span className="field-label">
              Clave de cifrado <Help>La misma que en la salida SRT del estudio (10–64 caracteres). Vacía = sin cifrar (no recomendado).</Help>
            </span>
            <span style={{ display: "flex", gap: 6 }}>
              <input type="text" spellCheck={false} value={r.passphrase} onChange={(e) => set({ passphrase: e.target.value.trim() })} style={{ flex: 1 }} />
              <button type="button" className="btn btn-sm" onClick={() => set({ passphrase: newSrtKey() })} title="Generar otra clave">
                Otra
              </button>
            </span>
            {keyBad && <span className="hint">La clave tiene que tener entre 10 y 64 caracteres.</span>}
          </label>
          <label className="field">
            <span className="field-label">
              Latencia SRT <Help>Margen para recuperar paquetes perdidos. Con fibra, 300–500 ms; con conexiones malas, 1000 ms o más. Tiene que ser igual o mayor que la del estudio.</Help>
            </span>
            <select value={r.latencyMs} onChange={(e) => set({ latencyMs: Number(e.target.value) })}>
              {[200, 300, 500, 800, 1000, 2000].map((v) => (
                <option key={v} value={v}>
                  {v} ms
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">
              Retorno a la programación <Help>Segundos sin recibir nada del estudio antes de que siga la lista de aquí. Corto: el silencio en antena dura poco; largo: un micro-corte de la red no hace saltar la lista.</Help>
            </span>
            <select value={r.holdSecs} onChange={(e) => set({ holdSecs: Number(e.target.value) })}>
              {[2, 4, 6, 10, 20].map((v) => (
                <option key={v} value={v}>
                  tras {v} s sin señal
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">
              Fundido <Help>Cuánto tarda en pasar de la lista al estudio y al revés.</Help>
            </span>
            <select value={r.fadeSecs} onChange={(e) => set({ fadeSecs: Number(e.target.value) })}>
              {[0.5, 1, 2, 3, 5].map((v) => (
                <option key={v} value={v}>
                  {String(v).replace(".", ",")} s
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">
              Metadatos con el estudio en el aire <Help>Lo que se emite como «ahora suena» mientras manda el estudio. Vacío: «En directo desde el estudio».</Help>
            </span>
            <input type="text" value={r.title} placeholder="En directo desde el estudio" onChange={(e) => set({ title: e.target.value })} />
          </label>
        </div>
      )}
    </fieldset>
  );
}

/** Marcas de sincronía para StreamCore: la app sabe en qué punto exacto del
 * HLS empieza cada canción (letras sincronizadas sin adivinar). */
/** «La dirección la da la nube»: antes de borrar la de aquí se comprueba que allí está puesta. */
function ViaCloud({ on, que, onChange }: { on: boolean; que: string; onChange: (on: boolean) => void }) {
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const pon = async () => {
    setBusy(true);
    setMsg("");
    try {
      if (await emisionComprueba()) onChange(true);
      else setMsg("Antes, pon los datos del servidor en el panel de Cloud: SRT y relevo › Permiso para emitir.");
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="field stream-wide">
      <label className="check-field">
        <input type="checkbox" checked={on} disabled={busy} onChange={(e) => (e.target.checked ? void pon() : onChange(false))} />
        Emitir al servidor de OmniCaster Cloud
        <Help>
          La nube da {que} solo al equipo que tiene la antena; los demás quedan en espera y no saben a dónde emitir. Al marcarlo se borran los
          datos de este equipo. Quién tiene la antena se ve y se cambia en el panel de Cloud. Si la nube se cae, el que está emitiendo sigue.
        </Help>
      </label>
      {msg && <span className="hint" style={{ color: "#e74c3c" }}>{msg}</span>}
    </div>
  );
}

function SyncMarksFields({ stream, onChange }: { stream: IcecastStream; onChange: (p: Partial<IcecastStream>) => void }) {
  const [st, setSt] = useState<[boolean, string] | null>(null);
  useEffect(() => {
    if (!stream.syncMarks) return;
    const read = () =>
      void invoke<Record<string, [boolean, string]>>("syncmarks_status")
        .then((m) => setSt(m[`icecast:${stream.id}`] ?? null))
        .catch(() => undefined);
    read();
    const t = window.setInterval(read, 3000);
    return () => window.clearInterval(t);
  }, [stream.syncMarks, stream.id]);
  // Ajustes de antes (con dirección puesta) siguen directos hasta que se cambie
  const via = stream.syncVia ?? (stream.syncUrl?.trim() ? "direct" : "cloud");
  const [joined, setJoined] = useState<boolean | null>(null);
  useEffect(() => {
    if (!stream.syncMarks || via !== "cloud") return;
    void cloudGet().then((j) => setJoined(!!j)).catch(() => undefined);
  }, [stream.syncMarks, via]);
  return (
    <div className="field stream-wide">
      <label className="check-field">
        <input type="checkbox" checked={!!stream.syncMarks} onChange={(e) => onChange({ syncMarks: e.target.checked })} />
        Marcas de sincronía para StreamCore{" "}
        <Help>
          Manda a StreamCore, con cada canción, la muestra exacta de esta conexión en la que empieza y en qué segundo va
          (FLAC por Icecast, o PCM por SRT hacia la entrada SRT de StreamCore).
          StreamCore la sitúa en su HLS y la web/app puede llevar la letra sincronizada aunque el oyente vaya con retraso
          o rebobine. No toca el audio. Solo con el motor nativo. Se aplica al reiniciar la emisión.
        </Help>
      </label>
      {stream.syncMarks && (
        <label className="field" style={{ marginTop: 6, display: stream.viaCloud ? "none" : undefined }}>
          <span className="field-label">
            Enviar{" "}
            <Help>
              A través de OmniCaster Cloud: la nube se las pasa a StreamCore, y este equipo no necesita la clave de StreamCore
              (se pone una vez, en el panel de Cloud › Señal). Directamente: este equipo habla con StreamCore, con su clave.
            </Help>
          </span>
          <select value={via} onChange={(e) => onChange({ syncVia: e.target.value as "cloud" | "direct" })}>
            <option value="cloud">A través de OmniCaster Cloud</option>
            <option value="direct">Directamente a StreamCore</option>
          </select>
          {via === "cloud" && joined === false && (
            <span className="hint" style={{ color: "#e74c3c" }}>Este equipo no está unido a Cloud (Ajustes › Nube): no se mandan.</span>
          )}
        </label>
      )}
      {stream.syncMarks && via === "direct" && (
        <div className="grid2" style={{ marginTop: 6 }}>
          <label className="field">
            <span className="field-label">
              Dirección de StreamCore <Help>Dirección web del servidor StreamCore, con https://.</Help>
            </span>
            <input type="text" spellCheck={false} placeholder="https://stream.ejemplo.com" value={stream.syncUrl ?? ""} onChange={(e) => onChange({ syncUrl: e.target.value.trim() })} />
          </label>
          <label className="field">
            <span className="field-label">
              Clave de metadatos <Help>El METADATA_TOKEN de StreamCore: le demuestra que los datos vienen de tu emisora.</Help>
            </span>
            <input type="password" spellCheck={false} value={stream.syncToken ?? ""} onChange={(e) => onChange({ syncToken: e.target.value.trim() })} />
          </label>
        </div>
      )}
      {stream.syncMarks && st && <span className="hint" style={{ color: st[0] ? undefined : "#e74c3c" }}>{st[1]}</span>}
    </div>
  );
}
