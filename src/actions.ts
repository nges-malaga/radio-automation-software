import type { ActionStep, Settings, StudioAction } from "./types";
import { sceneName, scenesOf } from "./talkScenes";

/**
 * Acciones: secuencias de órdenes con nombre que se lanzan con un botón desde
 * el control remoto. Se ejecutan en la ventana principal de Studio, una a una;
 * si una orden falla, se avisa y se sigue (no se deja la antena en silencio).
 */
export const STEP_NAMES: Record<ActionStep["kind"], string> = {
  scene: "Recall de escena",
  stop: "Stop música",
  cart: "Reproducir cuña",
  play: "Play música",
  wait: "Espera",
  live: "LIVE",
  autodj: "AutoDJ",
  video: "Conmutar vídeo (PGM)",
};

export const ACTION_COLORS = ["#3b82f6", "#ef4444", "#22c55e", "#f59e0b", "#a855f7", "#14b8a6", "#ec4899", "#64748b"];

const uid = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
export const newAction = (n: number): StudioAction => ({ id: uid("a"), name: `Acción ${n}`, color: ACTION_COLORS[(n - 1) % ACTION_COLORS.length], steps: [] });
export const copyAction = (a: StudioAction): StudioAction => ({ ...a, id: uid("a"), name: `${a.name} (copia)`, steps: a.steps.map((s) => ({ ...s })) });

export function newStep(kind: ActionStep["kind"]): ActionStep {
  switch (kind) {
    case "scene": return { kind, sceneId: "off" };
    case "stop": return { kind, fadeSecs: 0.5 };
    case "cart": return { kind, trackId: "", label: "", wait: true };
    case "play": return { kind, mode: "resume" };
    case "wait": return { kind, secs: 3 };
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
    case "scene": return `Escena: ${sceneName(s, st.sceneId)}`;
    case "stop": return "Stop música";
    case "cart": return `Cuña: ${st.label || "sin elegir"}`;
    case "play": return st.mode === "next" ? "Play: siguiente canción" : "Play música";
    case "wait": return `Espera ${st.secs} s`;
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
  /** Lanza la cuña; termina cuando deja de sonar (o al empezar si no se espera) */
  cart(index: number, wait: boolean): Promise<void>;
  scene(id: string): Promise<void>;
  stop(fadeSecs: number): Promise<void>;
  play(mode: "resume" | "next"): Promise<void>;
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
        case "scene": await api.scene(s.sceneId); break;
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
