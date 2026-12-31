import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { CSSProperties, ReactElement } from "react";
import { IS_LINUX, isVideoFile, ndiServer, playUrl, trackUrl } from "./api";
import type { VideoCrop } from "./types";
import type { SongCorner } from "./types";

/** Lo que suena, para pintar su video (o su portada) sincronizado con el audio. */
export interface VideoState {
  trackId: string;
  file: string;
  isVideo: boolean;
  /** Segundo del archivo que suena ahora */
  pos: number;
  playing: boolean;
  title: string;
  artist: string;
  cover: string;
  /** Con audio: "cover" (portada y titulo), "logo" o "black" */
  audioMode: "cover" | "logo" | "black";
  logo: string;
  stationName: string;
  /** Pista de lo que suena cuando trackId es el de la capturadora */
  programTrackId?: string;
  /** Capturadora que se muestra en la ventana externa */
  capture?: { source: string; deviceId?: string; ndi?: string; crop?: VideoCrop; standby?: boolean } | null;
  /** Espejo horizontal solo en la ventana de los locutores */
  mirror?: boolean;
  /** Si la capturadora no tiene señal: "program" (lo que suena) o "none" (negro) */
  captureFallback?: "program" | "none";
  /** Imagen del programa en directo: sale cuando no hay señal de vídeo */
  programImage?: string;
  /** El título y la portada son los del programa en directo, no los de la canción */
  programCard?: boolean;
  /** Lo que suena es música (no un jingle ni una cuña) */
  music?: boolean;
  /** Canción que suena, en un rincón de la imagen del programa */
  song?: { title: string; artist: string; cover: string; corner: Exclude<SongCorner, "off"> };
}

/**
 * Imagen del programa, si toca enseñarla ("" = no). Prioridad: cámara, vídeo
 * musical, imagen del programa y, si no hay, la canción.
 */
export function slateOf(s: VideoState): string {
  return s.isVideo ? "" : s.programImage ?? "";
}

interface Props {
  /** Se consulta varias veces por segundo (sin re-renderizar la app). */
  source: () => VideoState | null;
  /** Ventana de emision (pantalla completa) o vista previa pequeña */
  output: boolean;
  /** El video se podra copiar a un lienzo (ventana «Lo que suena») */
  canvasSafe?: boolean;
}

/** Encuadre (y espejo) de una cámara, como transformación del elemento que la enseña. */
export function cropStyle(crop?: VideoCrop, mirror = false): CSSProperties {
  const z = Math.max(1, crop?.zoom ?? 1);
  if (z === 1) return { transform: mirror ? "scaleX(-1)" : undefined };
  const x = crop?.x ?? 0.5;
  const y = crop?.y ?? 0.5;
  // En espejo, el origen que deja en pantalla el mismo trozo, pero girado.
  const ox = mirror ? (x * (z - 1) + 1) / (z + 1) : x;
  return { transform: `scale(${mirror ? -z : z}, ${z})`, transformOrigin: `${ox * 100}% ${y * 100}%` };
}

/** Abre una cámara por su identificador o, si no, por su nombre. */
export async function openCamera(deviceId: string, source: string): Promise<MediaStream> {
  const id = deviceId || source;
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: false, video: id ? { deviceId: { exact: id } } : true });
  } catch {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const match = devices.find(
      (d) => d.kind === "videoinput" && (d.deviceId === source || d.label === source || d.label.startsWith(source)),
    );
    return navigator.mediaDevices.getUserMedia({ audio: false, video: match ? { deviceId: { exact: match.deviceId } } : true });
  }
}

/** URL que se puede dibujar en un lienzo sin «contaminarlo» (protocolo media, con CORS). */
export function canvasUrl(file: string): string {
  return convertFileSrc(file, "media");
}

/**
 * Video sincronizado con el motor de audio: el <video> va siempre en
 * silencio (el sonido sale por la consola) y se corrige si se desvia.
 */
export function VideoSurface({ source, output, canvasSafe = false }: Props) {
  const slateRef = useRef<HTMLVideoElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const captureRef = useRef<HTMLVideoElement | null>(null);
  const [shown, setShown] = useState<VideoState | null>(null);
  const shownKey = useRef("");
  const lastSeek = useRef(0);
  const [failed, setFailed] = useState("");
  // Imagen de programa que no se pudo abrir: se sigue con lo de siempre.
  const [badSlate, setBadSlate] = useState("");
  const [captureDown, setCaptureDown] = useState(false);
  const [noSignal, setNoSignal] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);
  const frames = useRef(0);
  // Engancha la capturadora al <video> cada vez que se monta (cambia de sitio
  // al pasar al respaldo) y cuenta los fotogramas que llegan.
  const attachCapture = useCallback((el: HTMLVideoElement | null) => {
    captureRef.current = el;
    if (!el) return;
    if (streamRef.current && el.srcObject !== streamRef.current) {
      el.srcObject = streamRef.current;
      void el.play().catch(() => undefined);
    }
    const anyEl = el as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    if (anyEl.requestVideoFrameCallback) {
      const loop = () => {
        frames.current += 1;
        if (captureRef.current === el) anyEl.requestVideoFrameCallback?.(loop);
      };
      anyEl.requestVideoFrameCallback(loop);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = () => {
      if (!alive) return;
      const s = source();
      const key = s
        ? `${s.trackId}|${s.capture ? 1 : 0}|${s.file}|${s.isVideo}|${s.audioMode}|${s.title}|${s.cover}|${s.logo}|${s.capture?.source ?? ""}|${s.capture?.deviceId ?? ""}|${JSON.stringify(s.capture?.crop ?? null)}|${s.mirror ?? false}|${s.programImage ?? ""}|${s.capture?.standby ?? false}|${JSON.stringify(s.song ?? null)}`
        : "";
      if (key !== shownKey.current) {
        shownKey.current = key;
        setShown(s);
      }
      if (slateRef.current?.paused) void slateRef.current.play().catch(() => undefined);
      const v = videoRef.current;
      if (s?.isVideo && v && v.readyState >= 1) {
        const drift = Math.abs(v.currentTime - s.pos);
        const now = performance.now();
        if (drift > (s.playing ? 0.3 : 0.08) && now - lastSeek.current > 600) {
          lastSeek.current = now;
          try {
            v.currentTime = Math.max(0, s.pos);
          } catch {
            /* aun no se puede buscar */
          }
        }
        if (s.playing && v.paused) void v.play().catch(() => undefined);
        if (!s.playing && !v.paused) v.pause();
      }
    };
    const t = window.setInterval(tick, 150);
    tick();
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [source]);

  // Capturadora en la ventana externa (se abre con permiso del WebView).
  // Solo si hay cámara y cuál: con el objeto entero, la cámara se cerraba y
  // volvía a abrir en cada cambio de canción.
  const capture = !!shown?.capture;
  const captureSource = shown?.capture?.source ?? "";
  const captureDevice = shown?.capture?.deviceId ?? "";
  const ndiName = shown?.capture?.ndi ?? "";
  useEffect(() => {
    if (!capture || !output || ndiName) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    setFailed("");
    setCaptureDown(false);
    const onCaptureLost = () => {
      if (!cancelled) setCaptureDown(true);
    };
    const open = async () => {
      try {
        stream = await openCamera(captureDevice, captureSource);
      } catch {
        if (!cancelled) setCaptureDown(true);
        return;
      }
      if (cancelled) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const track = stream.getVideoTracks()[0];
      if (track) track.addEventListener("ended", onCaptureLost);
      streamRef.current = stream;
      if (captureRef.current) attachCapture(captureRef.current);
    };
    void open();
    return () => {
      cancelled = true;
      const track = stream?.getVideoTracks()[0];
      if (track) track.removeEventListener("ended", onCaptureLost);
      stream?.getTracks().forEach((item) => item.stop());
      streamRef.current = null;
      if (captureRef.current) captureRef.current.srcObject = null;
    };
  }, [capture, captureSource, captureDevice, output, ndiName]);

  // NDI nativo: la imagen llega por el servidor local (MJPEG) y su estado
  // dice cuanto hace de la ultima imagen; sin imagen 3 s, respaldo.
  const [ndiBase, setNdiBase] = useState("");
  const [ndiDown, setNdiDown] = useState(false);
  // Clave del <img>: cuando vuelve la señal se pide otra vez el MJPEG,
  // porque si la conexion actual se quedo colgada no se reengancha sola.
  const [ndiKey, setNdiKey] = useState(0);
  const ndiWasDown = useRef(false);
  useEffect(() => {
    if (!ndiName || !output) return;
    let alive = true;
    setNdiDown(false);
    void ndiServer()
      .then((url) => alive && setNdiBase(url))
      .catch(() => alive && setNdiDown(true));
    return () => {
      alive = false;
    };
  }, [ndiName, output]);
  useEffect(() => {
    if (!ndiName || !ndiBase || !output) return;
    let alive = true;
    const started = performance.now();
    const t = window.setInterval(() => {
      void fetch(`${ndiBase}/status?src=${encodeURIComponent(ndiName)}`)
        .then((r) => r.json() as Promise<{ ageMs: number; error: string }>)
        .then((st) => {
          if (!alive) return;
          const waiting = st.ageMs < 0 && performance.now() - started < 4000;
          const down = !waiting && (st.ageMs < 0 || st.ageMs > 3000);
          if (ndiWasDown.current && !down) setNdiKey((k) => k + 1);
          ndiWasDown.current = down;
          setNdiDown(down);
        })
        .catch(() => alive && setNdiDown(true));
    }, 1000);
    return () => {
      alive = false;
      window.clearInterval(t);
      setNdiDown(false);
    };
  }, [ndiName, ndiBase, output]);

  // Sin señal: una capturadora sin imagen suele dar negro o la ultima imagen
  // congelada. Se mira la imagen dos veces por segundo; si no hay señal se
  // pasa al respaldo (lo que suena) y se vuelve sola cuando llega imagen.
  const fallbackOn = shown?.captureFallback !== "none" || !!shown?.programImage;
  useEffect(() => {
    if (!capture || !output || !fallbackOn) return;
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 18;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    let lastFrames = -1;
    const hasRvfc = "requestVideoFrameCallback" in HTMLVideoElement.prototype;
    let badSince = 0;
    let goodSince = 0;
    const t = window.setInterval(() => {
      const v = captureRef.current;
      if (!g || !v || v.readyState < 2 || !v.videoWidth) return;
      try {
        g.drawImage(v, 0, 0, 32, 18);
      } catch {
        return;
      }
      const px = g.getImageData(0, 0, 32, 18).data;
      let luma = 0;
      for (let i = 0; i < px.length; i += 4) luma += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      luma /= px.length / 4;
      // Sin fotogramas nuevos (la capturadora dejo de mandar) o imagen negra.
      const stalled = frames.current === lastFrames;
      lastFrames = frames.current;
      const now = performance.now();
      const bad = luma < 6 || (stalled && hasRvfc);
      if (bad) {
        goodSince = 0;
        if (!badSince) badSince = now;
        if (now - badSince > 3000) setNoSignal(true);
      } else {
        badSince = 0;
        if (!goodSince) goodSince = now;
        if (now - goodSince > 1000) setNoSignal(false);
      }
    }, 500);
    return () => {
      window.clearInterval(t);
      setNoSignal(false);
    };
  }, [capture, output, fallbackOn]);

  if (!shown) return output ? <div className="vs-root vs-black" /> : null;

  // Preparada (AUTO con Habla cerrado): la cámara sigue abierta sin verse,
  // para que salga al instante.
  const standby = !!shown.capture?.standby;
  const black = !!shown.capture && !standby && shown.captureFallback === "none";
  const slate = output ? (black ? shown.programImage ?? "" : slateOf(shown)) : "";
  const slateEl =
    slate && slate !== badSlate ? (
      isVideoFile(slate) ? (
        <video
          key={slate}
          ref={slateRef}
          className="vs-video vs-slate"
          src={canvasSafe && !IS_LINUX ? canvasUrl(slate) : playUrl(slate)}
          crossOrigin={canvasSafe ? "anonymous" : undefined}
          muted
          loop
          autoPlay
          playsInline
          preload="auto"
          disablePictureInPicture
          onError={() => setBadSlate(slate)}
        />
      ) : (
      <img className="vs-video" src={trackUrl({ file: slate })} alt="" onError={() => setBadSlate(slate)} />
      )
    ) : null;

  const hiddenCam: CSSProperties = { position: "absolute", width: 2, height: 2, opacity: 0, pointerEvents: "none" };
  let captureEl: ReactElement | null = null;
  let captureShown = false;
  if (shown.capture?.ndi && output) {
    // En el respaldo la imagen NDI sigue pedida, para notar cuando vuelve.
    captureShown = !ndiDown && !!ndiBase && !standby;
    captureEl = ndiBase ? (
      <img
        key={`ndi${ndiKey}`}
        className="vs-video"
        alt=""
        src={`${ndiBase}/ndi?src=${encodeURIComponent(shown.capture.ndi)}`}
        style={{ objectFit: "contain", ...cropStyle(shown.capture.crop, shown.mirror), ...(captureShown ? {} : hiddenCam) }}
      />
    ) : null;
  } else if (shown.capture && output && !captureDown) {
    // La capturadora sigue abierta (oculta) mientras suena el respaldo, para
    // detectar cuando vuelve la señal.
    captureShown = !noSignal && !standby;
    captureEl = (
      <video
        key="cam"
        ref={attachCapture}
        className="vs-video"
        style={{ ...cropStyle(shown.capture.crop, shown.mirror), ...(captureShown ? {} : hiddenCam) }}
        muted
        playsInline
        autoPlay
        disablePictureInPicture
      />
    );
  }
  const song = shown.song && (
    <div className={`vs-ov vs-song vs-song-${shown.song.corner}`}>
      {shown.song.cover ? <img className="vs-ov-cover" src={trackUrl({ file: shown.song.cover })} alt="" /> : <span className="vs-ov-cover vs-cover-empty" />}
      <div className="vs-ov-text">
        <span className="vs-ov-title">{shown.song.title}</span>
        <span className="vs-ov-artist">{shown.song.artist || "Artista desconocido"}</span>
      </div>
    </div>
  );
  if (captureShown) return <div className="vs-root vs-output vs-black">{captureEl}</div>;
  if (slateEl) {
    return (
      <div className="vs-root vs-black">
        {captureEl}
        {slateEl}
        {song}
      </div>
    );
  }
  if (black && output) return <div className="vs-root vs-black">{captureEl}</div>;

  if (shown.isVideo) {
    return (
      <div className={`vs-root ${output ? "vs-output" : "vs-preview"}`}>
        {captureEl}
        <video
          key={shown.file}
          ref={videoRef}
          className="vs-video"
          src={canvasSafe && !IS_LINUX ? canvasUrl(shown.file) : playUrl(shown.file)}
          crossOrigin={canvasSafe ? "anonymous" : undefined}
          muted
          playsInline
          preload="auto"
          disablePictureInPicture
          onLoadedMetadata={(e) => {
            setFailed("");
            const s = source();
            if (s) e.currentTarget.currentTime = Math.max(0, s.pos);
          }}
          onError={() => setFailed(shown.file)}
        />
        {failed === shown.file && <div className="vs-error">No se puede mostrar la imagen de este vídeo (el audio sigue sonando)</div>}
        {/* Tercio inferior izquierdo: caratula con titulo y artista */}
        <div className="vs-ov">
          {shown.cover ? (
            <img className="vs-ov-cover" src={trackUrl({ file: shown.cover })} alt="" />
          ) : (
            <span className="vs-ov-cover vs-cover-empty" />
          )}
          <div className="vs-ov-text">
            <span className="vs-ov-title">{shown.title}</span>
            <span className="vs-ov-artist">{shown.artist || "Artista desconocido"}</span>
          </div>
        </div>
        {/* Logo de la emisora en una esquina */}
        {shown.logo && <img className="vs-ov-logo" src={trackUrl({ file: shown.logo })} alt="" />}
      </div>
    );
  }

  if (!output) return null;
  if (shown.audioMode === "black") return <div className="vs-root vs-black">{captureEl}{song}</div>;
  if (shown.audioMode === "logo") {
    return (
      <div className="vs-root vs-black vs-center">
        {captureEl}
        {shown.logo ? <img className="vs-logo" src={trackUrl({ file: shown.logo })} alt="" /> : <div className="vs-station">{shown.stationName}</div>}
        {song}
      </div>
    );
  }
  return (
    <div className="vs-root vs-audio">
      {captureEl}
      {song}
      {shown.cover && <img className="vs-bg" src={trackUrl({ file: shown.cover })} alt="" />}
      <div className="vs-card">
        {shown.cover ? <img className="vs-cover" src={trackUrl({ file: shown.cover })} alt="" /> : <div className="vs-cover vs-cover-empty" />}
        <div className="vs-text">
          <div className="vs-title">{shown.title}</div>
          <div className="vs-artist">{shown.artist}</div>
          <div className="vs-station-small">{shown.stationName}</div>
        </div>
      </div>
    </div>
  );
}
