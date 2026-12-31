import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { Help } from "./Help";

interface Probe {
  cpuPlain: number;
  cpuGpu: number;
}
interface Status {
  probe: Probe | null;
  /** Falló en antena y se volvió al modo normal */
  off: string | null;
}

const pct = (n: number) => `${n.toLocaleString("es-ES", { maximumFractionDigits: 1 })} %`;
const BARS = ["#ffffff", "#ffff00", "#00ffff", "#00ff00", "#ff00ff", "#ff0000", "#0000ff", "#101010"];

/** Barras de color sobre toda la ventana: lo que se graba durante la prueba. */
function TestBars() {
  // Windows solo entrega imagen cuando la ventana cambia: algo debe moverse
  // siempre, también con las animaciones del sistema desactivadas.
  const dot = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let id = 0;
    const step = (t: number) => {
      if (dot.current) dot.current.style.left = `${46 + 46 * Math.sin(t / 600)}%`;
      id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, []);
  return createPortal(
    <div className="gpu-test-bars" role="status" aria-live="polite">
      {BARS.map((c) => (
        <i key={c} style={{ background: c }} />
      ))}
      <span className="gpu-test-move" ref={dot} />
      <p>Probando la tarjeta gráfica… No minimices ni tapes OmniCaster (menos de un minuto).</p>
    </div>,
    document.body,
  );
}

/** «Todo en la gráfica»: solo se queda activado si la prueba en este equipo sale bien. */
export default function GpuPathField({
  value,
  direct,
  encoder,
  onChange,
}: {
  value: boolean;
  direct: boolean;
  encoder: string;
  onChange: (v: boolean) => void;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  // La prueba tarda: al acabar se guarda con los ajustes de ese momento
  const change = useRef(onChange);
  change.current = onChange;

  const load = useCallback(() => {
    void invoke<Status>("gpu_video_status").then(setStatus).catch(() => undefined);
  }, []);
  useEffect(load, [load]);

  const test = async () => {
    setError("");
    setTesting(true);
    // Que las barras estén pintadas antes de grabar
    await new Promise((r) => setTimeout(r, 500));
    try {
      await invoke<Probe>("gpu_video_test");
      change.current(true);
    } catch (e) {
      setError(String(e));
      change.current(false);
    } finally {
      setTesting(false);
      load();
    }
  };

  const probe = status?.probe ?? null;
  const wrongEncoder = encoder !== "auto" && encoder !== "nvenc";
  return (
    <>
      {testing && <TestBars />}
      <label className="check-field">
        <input
          type="checkbox"
          checked={value}
          disabled={testing}
          onChange={(e) => {
            if (e.target.checked) void test();
            else {
              setError("");
              onChange(false);
            }
          }}
        />
        Vídeo entero en la tarjeta gráfica (NVIDIA){" "}
        <Help>
          La captura, el cambio de tamaño, el color y la compresión se hacen en la gráfica, sin pasar por el procesador. Al
          activarlo se hace una prueba con barras de color, que compara los colores con los del modo normal y mide el gasto: si
          algo no sale bien, no se activa. Si más tarde falla en antena, la emisión vuelve sola al modo normal. Haz la
          prueba sin vídeo en antena; el audio puede seguir, pero las barras tapan el panel unos segundos.
        </Help>
      </label>
      {error && <p className="hint update-error">No se ha activado: {error}</p>}
      {!error && value && status?.off && (
        <p className="hint update-error">
          Falló en antena y se emite en el modo normal ({status.off}).{" "}
          <button type="button" className="btn btn-small" onClick={() => void test()} disabled={testing}>
            Repetir la prueba
          </button>
        </p>
      )}
      {!error && value && status && !status.off && !probe && (
        <p className="hint update-error">
          FFmpeg ha cambiado desde la última prueba: mientras tanto se emite en el modo normal.{" "}
          <button type="button" className="btn btn-small" onClick={() => void test()} disabled={testing}>
            Repetir la prueba
          </button>
        </p>
      )}
      {!error && value && !status?.off && probe && (
        <p className="hint">
          {direct
            ? "Sin efecto con «Composición nativa»: esa imagen no sale de una ventana."
            : wrongEncoder
              ? "Sin efecto con este encoder: hace falta Automático o NVIDIA (NVENC)."
              : `Prueba superada: los colores coinciden. En la prueba, el procesador bajó de ${pct(probe.cpuPlain)} a ${pct(probe.cpuGpu)} de un núcleo. Se aplica al volver a empezar la emisión de vídeo.`}
        </p>
      )}
    </>
  );
}
