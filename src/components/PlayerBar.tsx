import type React from "react";
import { IS_MANDO } from "../platform";
import { IconPlay, IconPause, IconNext, IconPrev, IconBolt, IconSliders, IconTouch, IconX } from "../icons";
import type { Block } from "../types";

interface PlayerBarProps {
  paused: boolean;
  autopilot: boolean;
  fadeSeconds: number;
  hasPlaylist: boolean;
  blocks: Block[];
  defaultBlockId: string;
  /** Lo que usa ahora el AutoDJ (la del evento, si manda uno); "__library" = toda la biblioteca */
  rotationValue?: string;
  autoEventLabel: string | null;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrev: () => void;
  onAutopilot: (on: boolean) => void;
  onDefaultBlockChange: (id: string) => void;
  onFadeChange: (secs: number) => void;
  preview: {
    title: string;
    artist: string;
    cover: string;
    playing: boolean;
    pos: number;
    from: number;
    to: number;
  } | null;
  onPreviewToggle: () => void;
  onPreviewStop: () => void;
  /** Salta a una posicion (0..1) de el cue */
  onPreviewSeek: (fraction: number) => void;
  /** Escuchar sola la canción al hacer clic en la biblioteca */
  autoPreview: boolean;
  onAutoPreview: (on: boolean) => void;
  onOpenMixer: () => void;
  /** Abrir o cerrar la ventana «Mando táctil» */
  onTouch?: () => void;
  touchOn?: boolean;
  /** PFL del canal de la consola que recibe el cue (null = no hay canal de cue) */
  cuePfl?: boolean | null;
  onCuePfl?: () => void;
  /** Algo más al final de la barra (en el mando: el botón HABLAR) */
  extra?: React.ReactNode;
}

const FADE_OPTIONS = [3, 6, 10];

export function PlayerBar({
  paused,
  autopilot,
  fadeSeconds,
  hasPlaylist,
  blocks,
  defaultBlockId,
  rotationValue,
  autoEventLabel,
  onTogglePlay,
  onNext,
  onPrev,
  onAutopilot,
  onDefaultBlockChange,
  onFadeChange,
  preview,
  onPreviewToggle,
  onPreviewStop,
  onPreviewSeek,
  autoPreview,
  onAutoPreview,
  onOpenMixer,
  onTouch,
  touchOn = false,
  cuePfl = null,
  onCuePfl,
  extra,
}: PlayerBarProps) {
  return (
    <footer className="playerbar" aria-label="Controles de emisión">
      <div className="pb-group">
        <button type="button" className="round-btn" onClick={onPrev} aria-label="Pista anterior" title="Pista anterior">
          <IconPrev size={18} />
        </button>
        <button
          type="button"
          className={`big-play ${paused ? "state-play" : "state-pause"}`}
          onClick={onTogglePlay}
          disabled={!hasPlaylist && paused}
          aria-label={paused ? "Emitir" : "Pausa"}
          title={paused ? "Emitir" : "Pausa"}
        >
          {paused ? <IconPlay size={30} /> : <IconPause size={30} />}
        </button>
        <button type="button" className="round-btn" onClick={onNext} aria-label="Pista siguiente" title="Pista siguiente">
          <IconNext size={18} />
        </button>
      </div>

      <div className="pb-divider" />

      <div className="pb-autodj">
      <label className={`pb-stack pb-switch ${autopilot ? "switch-on" : ""}`} title="Rellena la lista solo, respetando las reglas de rotación">
        <span className="pb-mini-label pb-autodj-label"><IconBolt size={11} /> AutoDJ</span>
        <span className="switch-track"><span className="switch-knob" /></span>
        <input
          type="checkbox"
          checked={autopilot}
          onChange={(e) => onAutopilot(e.target.checked)}
          className="sr-only"
        />
      </label>

      <label className="pb-rotation">
        <span className="pb-mini-label">Rotación</span>
        <select
          className="pb-select"
          value={rotationValue ?? defaultBlockId}
          onChange={(e) => onDefaultBlockChange(e.target.value)}
          aria-label="Lista que usa el AutoDJ"
          title={
            autoEventLabel
              ? `La ha puesto el evento «${autoEventLabel}». Si la cambias, vale hasta que termine el evento.`
              : "Lista de la que el AutoDJ saca las próximas canciones"
          }
        >
          <option value="">Automático</option>
          {rotationValue === "__library" && (
            <option value="__library" disabled>
              Toda la biblioteca
            </option>
          )}
          {blocks.map((block) => (
            <option key={block.id} value={block.id}>
              {block.name}
            </option>
          ))}
        </select>
      </label>
      </div>

      <div className="pb-divider" />

      <div className="pb-stack" role="group" aria-label="Duración del crossfade">
        <span className="pb-mini-label">Crossfade</span>
        <div className="seg">
          {FADE_OPTIONS.map((s) => (
            <button
              key={s}
              type="button"
              className={`seg-btn ${fadeSeconds === s ? "seg-on" : ""}`}
              onClick={() => onFadeChange(s)}
              aria-pressed={fadeSeconds === s}
            >
              {s}s
            </button>
          ))}
        </div>
      </div>

      <div className="pb-divider" />

      <div className="pb-group-seg pb-preview">
        {preview ? (
          <>
            <button
              type="button"
              className="pb-preview-play"
              onClick={onPreviewToggle}
              title={preview.playing ? "Pausar cue" : "Reanudar cue"}
              aria-label={preview.playing ? "Pausar cue" : "Reanudar cue"}
            >
              {preview.playing ? <IconPause size={14} /> : <IconPlay size={14} />}
            </button>
            {preview.cover && <img className="pb-preview-cover" src={preview.cover} alt="" />}
            <div className="pb-preview-info">
              <span className="pb-preview-title" title={preview.title}>{preview.title}</span>
              <span className="pb-preview-artist" title={preview.artist}>{preview.artist}</span>
              <span
                className="pb-preview-bar"
                role="slider"
                aria-label="Posición de el cue"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(((preview.pos - preview.from) / Math.max(0.05, preview.to - preview.from)) * 100)}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  onPreviewSeek(Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))));
                }}
              >
                <span
                  style={{
                    width: `${Math.max(
                      0,
                      Math.min(100, ((preview.pos - preview.from) / Math.max(0.05, preview.to - preview.from)) * 100),
                    )}%`,
                  }}
                />
              </span>
            </div>
            <button
              type="button"
              className="ghost-btn"
              onClick={onPreviewStop}
              title="Cerrar cue"
              aria-label="Cerrar cue"
            >
              <IconX size={13} />
            </button>
          </>
        ) : (
          <span className="pb-label pb-preview-empty" title="Haz clic en una canción de la biblioteca para escucharla">CUE</span>
        )}
        {!IS_MANDO && <button
          type="button"
          className={`pb-preview-auto ${autoPreview ? "pb-preview-auto-on" : ""}`}
          aria-pressed={autoPreview}
          onClick={() => onAutoPreview(!autoPreview)}
          title={
            autoPreview
              ? "Autoescucha activada: un clic en una canción de la biblioteca la pone en el cue (sin doble clic ni menú)"
              : "Autoescucha desactivada: activa para que un clic en una canción de la biblioteca la ponga en el cue"
          }
        >
          AUTO
        </button>}
        {cuePfl !== null && (
          <button
            type="button"
            className={`pb-preview-auto pb-preview-pfl ${cuePfl ? "pb-preview-pfl-on" : ""}`}
            aria-pressed={cuePfl}
            onClick={onCuePfl}
            title={
              IS_MANDO
                ? cuePfl
                  ? "Oyendo el cue en este iPad (PFL del canal del cue; no sale al aire)"
                  : "Oír el cue en este iPad (PFL del canal del cue; no sale al aire)"
                : cuePfl
                ? "PFL del canal del cue activo: se oye por la escucha del estudio (no sale al aire)"
                : "PFL del canal del cue: escucharlo por la escucha del estudio sin sacarlo al aire"
            }
          >
            PFL
          </button>
        )}
      </div>

      {extra}
      {!IS_MANDO && onTouch && (
        <button
          type="button"
          className={`pb-mixer pb-touch ${touchOn ? "on" : ""}`}
          onClick={onTouch}
          aria-pressed={touchOn}
          title={touchOn ? "Mando táctil abierto: pulsa para cerrarlo" : "Abrir el mando táctil (para un segundo técnico en un monitor táctil)"}
          aria-label="Mando táctil"
        >
          <IconTouch size={26} />
        </button>
      )}
      {!IS_MANDO && <button
        type="button"
        className="pb-mixer"
        onClick={onOpenMixer}
        title="Abrir la consola (Mixer)"
        aria-label="Abrir el Mixer"
      >
        <IconSliders size={26} />
      </button>}
    </footer>
  );
}
