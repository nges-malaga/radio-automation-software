import type { ActionStep, ScenePart, Settings, StudioAction } from "./types";
import { sceneName, scenesOf } from "./talkScenes";

/**
 * Acciones: secuencias de órdenes con nombre que se lanzan con un botón desde
 * el control remoto. Se ejecutan en la ventana principal de Studio, una a una;
 * si una orden falla, se avisa y se sigue (no se deja la antena en silencio).
 */
export const STEP_NAMES: Record<ActionStep["kind"], string> = {
  scene: "Recall de escena",
  light: "Luz ON AIR",
  stop: "Stop música",
  cart: "Reproducir cuña",
  play: "Play música",
  wait: "Espera",
  program: "Programa a CUE",
  live: "LIVE",
  autodj: "AutoDJ",
  video: "Conmutar vídeo (PGM)",
};

/** Órdenes que se pueden añadir: en una acción, todas menos la luz; en HABLAR, también la luz. */
export const stepKinds = (talk: boolean) => (Object.keys(STEP_NAMES) as ActionStep["kind"][]).filter((k) => talk || k !== "light");

export const PART_NAMES: Record<ScenePart, string> = { all: "toda la consola", mics: "micros", music: "música y resto" };

export const ACTION_COLORS = ["#3b82f6", "#ef4444", "#22c55e", "#f59e0b", "#a855f7", "#14b8a6", "#ec4899", "#64748b"];

const uid = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
export const newAction = (n: number): StudioAction => ({ id: uid("a"), name: `Acción ${n}`, color: ACTION_COLORS[(n - 1) % ACTION_COLORS.length], steps: [] });
export const copyAction = (a: StudioAction): StudioAction => ({ ...a, id: uid("a"), name: `${a.name} (copia)`, steps: a.steps.map((s) => ({ ...s })) });

/** Reduce la imagen elegida a tamaño de botón, en el propio navegador. */
export async function buttonImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((ok, ko) => {
      img.onload = () => ok();
      img.onerror = () => ko(new Error("No se pudo abrir la imagen (usa JPG, PNG o WebP)"));
      img.src = url;
    });
    const k = Math.min(1, 640 / Math.max(img.naturalWidth || 640, img.naturalHeight || 640));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round((img.naturalWidth || 640) * k));
    c.height = Math.max(1, Math.round((img.naturalHeight || 640) * k));
    const g = c.getContext("2d");
    if (!g) throw new Error("No se pudo preparar la imagen");
    g.drawImage(img, 0, 0, c.width, c.height);
    const webp = c.toDataURL("image/webp", 0.86);
    if (webp.startsWith("data:image/webp")) return webp;
    // Safari no guarda WebP: JPG, con el fondo del panel donde era transparente.
    g.globalCompositeOperation = "destination-over";
    g.fillStyle = "#151a21";
    g.fillRect(0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.86);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Lo que necesita la botonera de cada acción. */
export const padActions = (s: Settings) => (s.actions ?? []).map((a) => ({ id: a.id, name: a.name, color: a.color, image: a.image ?? "" }));
export type PadAction = ReturnType<typeof padActions>[number];

export function newStep(kind: ActionStep["kind"]): ActionStep {
  switch (kind) {
    case "scene": return { kind, sceneId: "off" };
    case "light": return { kind, on: true };
    case "stop": return { kind, fadeSecs: 0.5 };
    case "cart": return { kind, trackId: "", label: "", wait: true };
    case "play": return { kind, mode: "resume" };
    case "wait": return { kind, secs: 3 };
    case "program": return { kind, programId: "" };
    case "live": return { kind, on: true };
    case "autodj": return { kind, on: true };
    case "video": return { kind, source: "program" };
  }
}

export function videoSourceName(s: Settings, source: string): string {
  if (source === "program") return "Playout";
  const i = (s.video?.inputs ?? []).find((x) => `capture:${x.id}` === source);
  return i ? i.name.trim() || i.source : "fuente borrada";
}

export function stepText(st: ActionStep, s: Settings): string {
  switch (st.kind) {
    case "scene": return `Escena: ${sceneName(s, st.sceneId)}${st.part && st.part !== "all" ? ` · ${PART_NAMES[st.part]}` : ""}`;
    case "light": return `Luz ON AIR ${st.on ? "ON" : "OFF"}`;
    case "stop": return "Stop música";
    case "cart": return `Cuña: ${st.label || "sin elegir"}`;
    case "play": return st.mode === "next" ? "Play: siguiente canción" : "Play música";
    case "wait": return `Espera ${st.secs} s`;
    case "program": return `Programa a CUE: ${(s.programs ?? []).find((x) => x.id === st.programId)?.name || "sin elegir"}`;
    case "live": return `LIVE ${st.on ? "ON" : "OFF"}`;
    case "autodj": return `AutoDJ ${st.on ? "ON" : "OFF"}`;
    case "video": return `Vídeo: ${videoSourceName(s, st.source)}`;
  }
}

/** Lo que impide lanzar la acción (se mira antes de tocar nada). "" = lista. */
export function actionProblem(a: StudioAction, s: Settings, hasTrack: (id: string) => boolean): string {
  if (!a.steps.length) return "no tiene órdenes";
  for (const [i, st] of a.steps.entries()) {
    const at = `orden ${i + 1}`;
    if (st.kind === "scene" && !scenesOf(s.talk).some((x) => x.id === st.sceneId)) return `${at}: la escena ya no existe`;
    if (st.kind === "cart" && !st.trackId) return `${at}: falta elegir la cuña`;
    if (st.kind === "cart" && !hasTrack(st.trackId)) return `${at}: la cuña «${st.label}» no está en la biblioteca`;
    if (st.kind === "program" && !st.programId) return `${at}: falta elegir el programa`;
    if (st.kind === "program" && !(s.programs ?? []).some((x) => x.id === st.programId)) return `${at}: el programa ya no existe`;
    if (st.kind === "video" && st.source !== "program" && !(s.video?.inputs ?? []).some((x) => x.enabled && `capture:${x.id}` === st.source))
      return `${at}: la fuente de vídeo no está disponible`;
  }
  return "";
}

export interface ActionApi {
  /** Pide cargar las cuñas de la acción (una por orden, con su número) */
  load(carts: { index: number; trackId: string }[]): void;
  /** Espera a que esa cuña esté cargada */
  ready(index: number): Promise<void>;
  /** Lanza la cuña; termina en su Segue o, si no tiene, al acabar (o al empezar si no se espera) */
  cart(index: number, wait: boolean): Promise<void>;
  scene(id: string, part?: ScenePart): Promise<void>;
  light(on: boolean): Promise<void> | void;
  stop(fadeSecs: number): Promise<void>;
  play(mode: "resume" | "next"): Promise<void>;
  program(id: string): Promise<void> | void;
  live(on: boolean): Promise<void> | void;
  autodj(on: boolean): Promise<void> | void;
  video(source: string): Promise<void> | void;
  sleep(ms: number): Promise<void>;
  cancelled(): boolean;
  onStep(index: number): void;
  onFail(index: number, message: string): void;
}

export async function runSteps(steps: ActionStep[], api: ActionApi): Promise<void> {
  api.load(steps.flatMap((s, index) => (s.kind === "cart" ? [{ index, trackId: s.trackId }] : [])));
  for (const [i, s] of steps.entries()) {
    if (api.cancelled()) return;
    api.onStep(i);
    try {
      switch (s.kind) {
        case "scene": await api.scene(s.sceneId, s.part); break;
        case "light": await api.light(s.on); break;
        case "stop":
          // La música no se para hasta que la cuña que va detrás está lista: sin hueco.
          if (steps[i + 1]?.kind === "cart") await api.ready(i + 1).catch(() => undefined);
          if (api.cancelled()) return;
          await api.stop(s.fadeSecs);
          break;
        case "cart":
          await api.ready(i);
          if (api.cancelled()) return;
          await api.cart(i, s.wait);
          break;
        case "play": await api.play(s.mode); break;
        case "wait": await api.sleep(Math.max(0, s.secs) * 1000); break;
        case "program": await api.program(s.programId); break;
        case "live": await api.live(s.on); break;
        case "autodj": await api.autodj(s.on); break;
        case "video": await api.video(s.source); break;
      }
    } catch (e) {
      if (api.cancelled()) return;
      api.onFail(i, e instanceof Error ? e.message : String(e));
    }
  }
}
