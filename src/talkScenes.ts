import type { ActionStep, ConsoleScene, ScenePart, Settings, SceneStrip, TalkScene, TalkSettings } from "./types";
import { withSceneFx } from "./fxPresets";

/**
 * Escenas de la consola, como en una mesa digital. Hay dos fijas, las del
 * botón HABLAR ("off": cerrado, música; "on": abierto, locución), y todas las
 * que cree el usuario. La activa es lo que hay en la consola: lo que toque el
 * operador es suyo. Al cambiar se guarda la que se deja (si no está protegida)
 * y se recupera la otra (fader y MUTE), solo en las tiras del Recall Scope.
 */
const DEFAULT_LIST: ConsoleScene[] = [{ id: "manual", name: "MANUAL" }];

/** MANUAL está siempre: es la de «HABLAR deshabilitado». */
const listOf = (t: TalkSettings | undefined): ConsoleScene[] => {
  const l = t?.sceneList ?? DEFAULT_LIST;
  return l.some((x) => x.id === "manual") ? l : [...DEFAULT_LIST, ...l];
};

export function scenesOf(t: TalkSettings | undefined): ConsoleScene[] {
  const p = (id: string) => (t?.protect?.includes(id) ? { protect: true } : {});
  return [
    { id: "off", name: "HABLAR OFF", ...p("off") },
    { id: "on", name: "HABLAR ON", ...p("on") },
    ...listOf(t).map((x) => ({ id: x.id, name: x.name, ...p(x.id) })),
  ];
}
export const sceneName = (s: Settings, id: TalkScene) => scenesOf(s.talk).find((x) => x.id === id)?.name ?? "escena borrada";

const MIN_DB = -60;
const MAX_DB = 12;
const clamp = (db: number) => Math.max(MIN_DB, Math.min(MAX_DB, db));

export function talkReady(s: Settings | null | undefined): boolean {
  return !!s?.talk && s.talk.mics.length > 0 && s.talk.music.length > 0;
}

export function currentScene(s: Settings | null | undefined): TalkScene {
  if (s?.talkActive) return "on";
  const id = s?.talk?.scene ?? "off";
  // "on" sin HABLAR activo no puede ser (reinicio): se está en OFF.
  return id !== "on" && scenesOf(s?.talk).some((x) => x.id === id) ? id : "off";
}

/** Tiras que cambian con las escenas: los micros, la música y las añadidas. */
export function sceneScope(t: TalkSettings): string[] {
  return [...new Set([...t.mics.map((id) => `ch:${id}`), ...t.music, ...(t.scope ?? [])])];
}

export function stripOf(s: Settings, key: string): SceneStrip | undefined {
  const x = key.startsWith("ch:")
    ? (s.mixerChannels ?? []).find((c) => `ch:${c.id}` === key)
    : (s.mixerBuses ?? []).find((b) => `bus:${b.id}` === key);
  return x && { gainDb: x.gainDb, muted: !!x.muted };
}

/** Pone esos valores en las tiras indicadas. */
export function withStrips(s: Settings, v: Record<string, Partial<SceneStrip>>): Settings {
  return {
    ...s,
    mixerChannels: (s.mixerChannels ?? []).map((c) => (v[`ch:${c.id}`] ? { ...c, ...v[`ch:${c.id}`] } : c)),
    mixerBuses: (s.mixerBuses ?? []).map((b) => (v[`bus:${b.id}`] ? { ...b, ...v[`bus:${b.id}`] } : b)),
  };
}

/** Guarda lo que hay ahora en la consola en su escena. */
export function storeCurrent(s: Settings): Settings {
  const t = s.talk;
  if (!t) return s;
  const cur = currentScene(s);
  if (t.protect?.includes(cur) && t.scenes?.[cur]) return s;
  const snap: Record<string, SceneStrip> = { ...(t.scenes?.[cur] ?? {}) };
  for (const key of sceneScope(t)) {
    const v = stripOf(s, key);
    if (v) snap[key] = v;
  }
  return { ...s, talk: { ...t, scenes: { ...(t.scenes ?? {}), [cur]: snap } } };
}

/**
 * Valores de una escena para las tiras que hay. Lo que aún no tenga guardado
 * sale de los ajustes: en ON la música baja `duckDb` desde el nivel de OFF.
 */
export function sceneTarget(s: Settings, scene: TalkScene): Record<string, SceneStrip> {
  const t = s.talk;
  if (!t) return {};
  const from = currentScene(s);
  const saved = t.scenes?.[scene] ?? {};
  const off = t.scenes?.off ?? {};
  const out: Record<string, SceneStrip> = {};
  for (const key of sceneScope(t)) {
    const now = stripOf(s, key);
    if (!now) continue;
    const mic = key.startsWith("ch:") && t.mics.includes(key.slice(3));
    const music = t.music.includes(key);
    let v = saved[key];
    if (!v) {
      if (scene === "on" && music) {
        const base = from === "off" ? now : (off[key] ?? now);
        v = { ...base, gainDb: clamp(base.gainDb + t.duckDb) };
      } else if (scene === "off" && from === "on") {
        v = { gainDb: music ? clamp(now.gainDb - t.duckDb) : now.gainDb, muted: mic ? true : now.muted };
      } else v = now;
    }
    // HABLAR ON siempre abre sus micros, aunque la última vez se silenciara uno.
    out[key] = { gainDb: clamp(v.gainDb), muted: scene === "on" && mic ? false : v.muted };
  }
  return out;
}

/** Marca la escena activa (sin tocar las tiras). */
export function markScene(s: Settings, scene: TalkScene): Settings {
  if (!s.talk) return s;
  return { ...s, talk: { ...s.talk, scene }, talkActive: scene === "on" ? { opened: [], music: {} } : null };
}

/** Cambio de escena sin fundido (arranque). */
export function recallNow(s: Settings, scene: TalkScene): Settings {
  const st = storeCurrent(s);
  return withSceneFx(markScene(withStrips(st, sceneTarget(st, scene)), scene), scene);
}

/** Cambia la atenuación y vuelve a calcular con ella la música de HABLAR ON. */
export function withDuck(s: Settings, duckDb: number): Settings {
  const t = s.talk;
  if (!t) return s;
  const on = { ...(t.scenes?.on ?? {}) };
  for (const key of t.music) delete on[key];
  const next: Settings = { ...s, talk: { ...t, duckDb, scenes: { ...(t.scenes ?? {}), on } } };
  if (currentScene(s) !== "on") return next;
  // Con HABLAR abierto se oye al momento.
  const target = sceneTarget(next, "on");
  return withStrips(next, Object.fromEntries(t.music.filter((k) => target[k]).map((k) => [k, { gainDb: target[k].gainDb }])));
}

/** Escena nueva con la mezcla que hay ahora; pasa a ser la activa. */
export function addScene(s: Settings, name: string): Settings {
  const t = s.talk;
  if (!t) return s;
  const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const st = storeCurrent(s);
  const list = [...listOf(t), { id, name: name.trim().slice(0, 40) || "Escena" }];
  return storeCurrent(markScene({ ...st, talk: { ...st.talk!, sceneList: list } }, id));
}

export function renameScene(s: Settings, id: string, name: string): Settings {
  const n = name.trim().slice(0, 40);
  if (!s.talk || !n) return s;
  return { ...s, talk: { ...s.talk, sceneList: listOf(s.talk).map((x) => (x.id === id ? { ...x, name: n } : x)) } };
}

export function deleteScene(s: Settings, id: string): Settings {
  const t = s.talk;
  if (!t || id === "off" || id === "on" || id === "manual" || id === currentScene(s)) return s;
  const scenes = { ...(t.scenes ?? {}) };
  delete scenes[id];
  const sceneFx = { ...(t.sceneFx ?? {}) };
  delete sceneFx[id];
  return { ...s, talk: { ...t, scenes, sceneFx, sceneList: listOf(t).filter((x) => x.id !== id), protect: (t.protect ?? []).filter((x) => x !== id) } };
}

/** Proteger guarda antes lo que hay si es la activa: eso es lo que se protege. */
export function protectScene(s: Settings, id: string, on: boolean): Settings {
  const st = on && id === currentScene(s) ? storeCurrent(s) : s;
  if (!st.talk) return s;
  const rest = (st.talk.protect ?? []).filter((x) => x !== id);
  return { ...st, talk: { ...st.talk, protect: on ? [...rest, id] : rest } };
}

// ------------------------------------------------------- secuencia de HABLAR

/** De serie: micros y, un momento después, la música; al cerrar, al revés. */
export function talkSteps(t: TalkSettings, on: boolean): ActionStep[] {
  const own = on ? t.onSteps : t.offSteps;
  if (own) return own;
  const scene = (part: ScenePart): ActionStep => ({ kind: "scene", sceneId: on ? "on" : "off", part });
  const light: ActionStep[] = (on ? t.lightOn : t.lightOff) ? [{ kind: "light", on }] : [];
  return on ? [...light, scene("mics"), { kind: "wait", secs: 0.3 }, scene("music")] : [scene("music"), { kind: "wait", secs: 0.3 }, scene("mics"), ...light];
}

/** A qué parte de la escena pertenece una tira. */
export const partOf = (t: TalkSettings, key: string): "mics" | "music" => (key.startsWith("ch:") && t.mics.includes(key.slice(3)) ? "mics" : "music");

/** Cambio de escena por partes: lo que aún falta por poner. */
export interface ScenePlan {
  scene: TalkScene;
  parts: ("mics" | "music")[];
  /** Tiras que aún no han llegado a su valor */
  target: Record<string, SceneStrip>;
}

/**
 * Empieza a pasar a `scene`: guarda la que se deja y calcula los valores de la
 * nueva. Si la que se deja estaba a medias (`plan`), lo que le faltaba se
 * guarda con su valor, no con el de ese instante.
 */
export function planScene(s: Settings, plan: ScenePlan | null, scene: TalkScene): { stored: Settings; plan: ScenePlan } {
  const half = plan && plan.scene === currentScene(s) ? plan.target : {};
  const stored: Settings = { ...s, talk: storeCurrent(withStrips(s, half)).talk };
  return { stored, plan: { scene, parts: ["mics", "music"], target: sceneTarget(stored, scene) } };
}
