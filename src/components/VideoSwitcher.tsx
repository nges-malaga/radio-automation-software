import { Help } from "./Help";
import type { Settings, VideoScreenSettings } from "../types";

interface Props {
  settings: Settings;
  onChange: (patch: Partial<VideoScreenSettings>) => void;
  /** Abrir el apuntador (aviso, texto o guion en el monitor de los locutores) */
  onPrompter?: () => void;
  prompterOn?: boolean;
}

/**
 * Botonera de vídeo en directo: qué sale en la pantalla de emisión (y en las
 * salidas que emiten esa pantalla). Programa = lo que suena; cada capturadora
 * activa tiene su botón. La que está al aire va en rojo. A la derecha,
 * encender o apagar la ventana (el monitor de los presentadores).
 */
export function VideoSwitcher({ settings, onChange, onPrompter, prompterOn }: Props) {
  const vs = settings.videoScreen;
  const sources = (settings.video?.inputs ?? []).filter(
    (input) => (input.kind === "capture" || input.kind === "ndi") && input.enabled && input.source.trim() !== "",
  );
  if (!vs?.enabled && sources.length === 0) return null;
  const chosen = vs?.source === "capture" ? sources.find((i) => i.id === vs.captureInputId) : undefined;
  // AUTO: con Habla sale la cámara elegida; sin él, el vídeo musical o la
  // imagen del programa.
  const auto = !!vs?.autoTalk && !!chosen;
  const current = chosen && (!auto || settings.talkActive) ? `capture:${chosen.id}` : "program";
  // Cámara fija en el monitor de los presentadores
  const fixed = sources.find((i) => i.id === vs?.monitorInputId);
  const btn = (key: string, label: string, title: string, patch: Partial<VideoScreenSettings>) => (
    <button
      key={key}
      type="button"
      className={`vsw-btn ${current === key ? "vsw-on" : auto && key === `capture:${chosen?.id}` ? "vsw-armed" : ""}`}
      aria-pressed={current === key}
      title={title}
      onClick={() => onChange(patch)}
    >
      {label}
    </button>
  );
  return (
    <div className="panel vsw" role="group" aria-label="Vídeo al aire">
      <span className="vsw-label">
        VÍDEO{" "}
        <Help>
          {[
            "Elige qué imagen sale en la emisión. Lo que está en el aire va en rojo.",
            "Playout: el videoclip de la canción o, si no tiene, la cartela del programa o la carátula.",
            "Botones de cámara: ponen esa cámara en el aire.",
            "AUTO: la cámara sale sola al abrir HABLAR y se quita al cerrarlo.",
            "Prompter: enseña un aviso, un texto o un guion a los locutores en su monitor.",
            "Monitor: enciende o apaga la pantalla de los locutores. Apagarla no corta la emisión.",
            "Retorno: lo que ven en esa pantalla. PGM es lo que se emite; cámara es siempre su cámara.",
          ]}
        </Help>
      </span>
      {btn("program", "Playout", "Playout a PGM: videoclip, cartela del programa o carátula", { source: "program", captureInputId: "", autoTalk: false })}
      {sources.map((input) =>
        btn(`capture:${input.id}`, input.name.trim() || input.source, `${input.kind === "ndi" ? "NDI" : "Capturadora"}: ${input.source}`, {
          source: "capture",
          captureInputId: input.id,
        }),
      )}
      {sources.length > 0 && (
        <button
          type="button"
          className={`vsw-btn vsw-auto ${auto ? "vsw-auto-on" : ""}`}
          aria-pressed={auto}
          title={
            auto
              ? "AUTO activo: HABLAR abierto conmuta a la cámara armada; al cerrarlo vuelve al playout (videoclip o cartela). Pulsa para pasar a manual"
              : "AUTO: la cámara entra en PGM con HABLAR abierto y sale al cerrarlo"
          }
          onClick={() =>
            onChange(auto ? { autoTalk: false } : { autoTalk: true, source: "capture", captureInputId: (chosen ?? sources[0]).id })
          }
        >
          AUTO
        </button>
      )}
      {onPrompter && (
        <button
          type="button"
          className={`vsw-btn vsw-prompter ${prompterOn ? "vsw-prompter-on" : ""}`}
          title="Prompter: aviso, texto o guion al monitor de locutorio (con hora y fecha)"
          onClick={onPrompter}
        >
          Prompter
        </button>
      )}
      <button
        type="button"
        className={`vsw-power ${vs?.enabled ? "vsw-power-on" : ""}`}
        aria-pressed={!!vs?.enabled}
        title={
          vs?.enabled
            ? "Apagar el monitor de locutorio: libera CPU y red (deja de recibir el NDI si nadie más lo usa)"
            : "Encender el monitor de locutorio"
        }
        onClick={() => onChange({ enabled: !vs?.enabled })}
      >
        <span className="vsw-power-dot" aria-hidden="true" />
        {vs?.enabled ? "Monitor ON" : "Monitor OFF"}
      </button>
      {vs?.enabled && sources.length > 0 && (
        <button
          type="button"
          className={`vsw-power vsw-fixed ${fixed ? "vsw-power-on" : ""}`}
          aria-pressed={!!fixed}
          title={
            fixed
              ? `Retorno fijo de «${fixed.name.trim() || fixed.source}», independiente del PGM. Pulsa para volver a PGM`
              : "Fijar la cámara como señal de retorno, independiente del PGM"
          }
          onClick={() => onChange({ monitorInputId: fixed ? "" : (chosen ?? sources[0]).id })}
        >
          {fixed ? "Retorno: cámara" : "Retorno: PGM"}
        </button>
      )}
    </div>
  );
}
