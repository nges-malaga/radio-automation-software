import type { TalkScene } from "../types";
import { SCENE_NAMES } from "../talkScenes";
import { Help } from "./Help";

const TIPS: Record<TalkScene, string> = {
  off: "Escena con HABLAR cerrado: música",
  on: "Escena con HABLAR abierto: locución",
  manual: "Escena sin HABLAR: la mezcla se lleva a mano",
};

/** Selector de escenas de la consola (la activa se guarda sola). */
export function SceneBar({ scene, onRecall }: { scene: TalkScene; onRecall: (s: TalkScene) => void }) {
  return (
    <span className="scene-bar" role="group" aria-label="Escenas">
      <span className="scene-label">
        ESCENA{" "}
        <Help>
          {[
            "Cada escena recuerda el volumen (fader) y el MUTE de los micros y la música. Lo que muevas se guarda solo en la escena que está encendida.",
            "HABLAR OFF: con el botón cerrado. HABLAR ON: con el botón abierto. Al pulsar HABLAR se pasa de una a otra.",
            "MANUAL: para llevar la mezcla a mano, sin usar el botón. Se queda puesta hasta que elijas otra o pulses HABLAR.",
            "HABLAR ON siempre abre sus micros, aunque la última vez silenciaras uno.",
          ]}
        </Help>
      </span>
      {(["off", "on", "manual"] as const).map((k) => (
        <button
          key={k}
          type="button"
          className={`scene-btn scene-${k} ${scene === k ? "on" : ""}`}
          aria-pressed={scene === k}
          title={TIPS[k]}
          onClick={() => scene !== k && onRecall(k)}
        >
          {SCENE_NAMES[k]}
        </button>
      ))}
    </span>
  );
}

/** Junto a HABLAR en el panel: pasar a la escena MANUAL y volver. */
export function ManualSceneButton({ scene, onRecall }: { scene: TalkScene; onRecall: (s: TalkScene) => void }) {
  const on = scene === "manual";
  return (
    <button
      type="button"
      className={`scene-manual ${on ? "on" : ""}`}
      aria-pressed={on}
      disabled={scene === "on"}
      title={on ? "Escena MANUAL activa: mezcla a mano. Pulsa para volver a HABLAR OFF" : "Escena MANUAL: llevar la mezcla a mano, sin el botón HABLAR"}
      onClick={() => onRecall(on ? "off" : "manual")}
    >
      MANUAL
    </button>
  );
}
