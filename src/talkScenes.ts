import type { Settings, SceneStrip, TalkScene, TalkSettings } from "./types";

/**
 * Escenas de la consola asociadas al botón HABLAR, como en una mesa digital:
 *  - "off": HABLAR cerrado (música)
 *  - "on": HABLAR abierto (locución)
 *  - "manual": sin usar el botón
 * La escena activa es lo que hay en la consola: todo lo que toque el operador
 * es suyo. Al cambiar de escena se guarda la que se deja y se recupera la otra
 * (fader y MUTE), solo en las tiras del Recall Scope.
 */
export const SCENE_NAMES: Record<TalkScene, string> = { off: "HABLAR OFF", on: "HABLAR ON", manual: "MANUAL" };

const MIN_DB = -60;
const MAX_DB = 12;
const clamp = (db: number) => Math.max(MIN_DB, Math.min(MAX_DB, db));

export function talkReady(s: Settings | null | undefined): boolean {
  return !!s?.talk && s.talk.mics.length > 0 && s.talk.music.length > 0;
}

export function currentScene(s: Settings | null | undefined): TalkScene {
  if (s?.talkActive) return "on";
  return s?.talk?.scene === "manual" ? "manual" : "off";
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
  return markScene(withStrips(st, sceneTarget(st, scene)), scene);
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
