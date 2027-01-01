import { STEP_NAMES } from "./actions";
import type { ActionStep, TalkSettings } from "./types";

/** Lo que pasa en cada momento de una secuencia de HABLAR, para dibujarlo. Tiempos en segundos. */
export interface TalkTimeline {
  /** Hasta que se ha hecho todo */
  total: number;
  /** Cuándo cambian los micros (se abren o se cierran de golpe) */
  mics: number;
  /** Fundido de la música: inicio y fin */
  music: [number, number];
  /** Cambios de la luz; vacío si no hay luz configurada ni orden de luz */
  light: { at: number; on: boolean }[];
  waits: { index: number; from: number; to: number }[];
  /** Las demás órdenes. `open`: dura lo que dure la cuña, no se puede saber */
  others: { index: number; from: number; to: number; name: string; open: boolean }[];
}

/** Lo que se dibuja para una cuña que hay que esperar: su duración real no se sabe aquí. */
const OPEN_SECS = 1;

export function talkTimeline(steps: ActionStep[], t: TalkSettings, on: boolean): TalkTimeline {
  const fade = Math.max(0, t.fadeMs) / 1000;
  let now = 0;
  let mics: number | null = null;
  let music: [number, number] | null = null;
  let firstScene: number | null = null;
  const own: { at: number; on: boolean }[] = [];
  const waits: TalkTimeline["waits"] = [];
  const others: TalkTimeline["others"] = [];
  const scene = (part: "all" | "mics" | "music") => {
    firstScene ??= now;
    if (part !== "music") mics ??= now;
    if (part !== "mics" && !music) {
      music = [now, now + fade];
      now += fade;
    }
  };
  steps.forEach((s, index) => {
    if (s.kind === "scene") scene(s.part ?? "all");
    else if (s.kind === "light") own.push({ at: now, on: s.on });
    else if (s.kind === "wait") {
      const from = now;
      now += Math.max(0, s.secs);
      waits.push({ index, from, to: now });
    } else {
      const from = now;
      const open = s.kind === "cart" && s.wait;
      now += s.kind === "stop" ? Math.max(0, s.fadeSecs) : open ? OPEN_SECS : 0;
      others.push({ index, from, to: now, name: STEP_NAMES[s.kind], open });
    }
  });
  // Lo que la secuencia no ha puesto, Studio lo pone al terminar.
  if (mics === null || music === null) scene("all");
  const at = mics ?? now;
  let light: TalkTimeline["light"] = [];
  if (own.length || t.lightOn || t.lightOff) {
    // Sin orden propia, la luz va con ON AIR; al final siempre queda como ON AIR.
    light = own.length ? own : [{ at: on ? (t.lightMode === "mics" ? at : (firstScene ?? 0)) : at, on }];
    if (light[light.length - 1].on !== on) light = [...light, { at: now, on }];
  }
  return { total: now, mics: at, music: music ?? [now, now], light, waits, others };
}

/** Cuánto baja la música en HABLAR ON, en dB: lo guardado en las escenas o, si aún no hay, el ducking. */
export function duckOf(t: TalkSettings): number {
  const key = t.music[0];
  const a = t.scenes?.on?.[key]?.gainDb;
  const b = t.scenes?.off?.[key]?.gainDb;
  return a !== undefined && b !== undefined ? a - b : t.duckDb;
}

/** Marcas del eje: de 4 a 8, en pasos redondos. */
export function axisStep(span: number): number {
  return [0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 1800].find((x) => span / x <= 8) ?? 3600;
}
