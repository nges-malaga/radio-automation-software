import type { FxKind, FxPreset, MixerBus, MixerChannel, Settings, TalkScene } from "./types";

/** Presets propios de los efectos de la consola, y cuál pone cada escena. */

export const FX_NAMES: Record<FxKind, string> = {
  gate: "Puerta",
  voice: "Voz",
  leveler: "Nivelador",
  compressor: "Compresor",
  maximizer: "Maximizador",
};
/** En una escena: el efecto, apagado */
export const FX_OFF = "off";
export const FX_NAME_MAX = 40;

type Value = FxPreset["value"];
const byName = (a: FxPreset, b: FxPreset) => a.name.localeCompare(b.name, "es", { numeric: true });
export const presetsOf = (list: FxPreset[] | undefined, kind: FxKind) => (list ?? []).filter((p) => p.kind === kind).sort(byName);

/** Orden de claves aparte: se compara lo que hace, no cómo se guardó. */
const norm = (v: Value) => JSON.stringify(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
export const sameFx = (a: Value, b: Value) => norm(a) === norm(b);

/** Guarda con ese nombre; si ya hay uno igual del mismo efecto, lo reemplaza (y conserva su id: las escenas lo siguen usando). */
export function savePreset(list: FxPreset[] | undefined, kind: FxKind, name: string, value: Value): FxPreset[] {
  const n = name.trim().slice(0, FX_NAME_MAX);
  if (!n) return list ?? [];
  const old = (list ?? []).find((p) => p.kind === kind && p.name.toLowerCase() === n.toLowerCase());
  const next: FxPreset = { id: old?.id ?? `fx${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind, name: n, value: structuredClone(value) };
  return old ? list!.map((p) => (p === old ? next : p)) : [...(list ?? []), next];
}

/** Qué pone una escena en cada tira. Lo que ya no existe (preset o tira borrados) no toca nada. */
export function withSceneFx(s: Settings, scene: TalkScene): Settings {
  const want = s.talk?.sceneFx?.[scene];
  if (!want) return s;
  const put = <T extends MixerChannel | MixerBus>(x: T, key: string): T => {
    let out = x;
    for (const [k, id] of Object.entries(want[key] ?? {})) {
      const kind = k as FxKind;
      const cur = (out as unknown as Record<string, unknown>)[kind] as Value | null | undefined;
      if (id === FX_OFF) {
        if (cur?.enabled) out = { ...out, [kind]: { ...cur, enabled: false } };
        continue;
      }
      const p = (s.fxPresets ?? []).find((q) => q.id === id && q.kind === kind);
      if (p && !(cur && sameFx(cur, p.value))) out = { ...out, [kind]: structuredClone(p.value) };
    }
    return out;
  };
  return {
    ...s,
    mixerChannels: (s.mixerChannels ?? []).map((c) => put(c, `ch:${c.id}`)),
    mixerBuses: (s.mixerBuses ?? []).map((b) => put(b, `bus:${b.id}`)),
  };
}

/** Elige el preset de un efecto en una escena ("" = no lo cambia). Si es la activa, se pone ya. */
export function setSceneFx(s: Settings, scene: TalkScene, key: string, kind: FxKind, id: string, active: boolean): Settings {
  if (!s.talk) return s;
  const all = { ...(s.talk.sceneFx ?? {}) };
  const strip = { ...(all[scene]?.[key] ?? {}) };
  if (id) strip[kind] = id;
  else delete strip[kind];
  all[scene] = { ...(all[scene] ?? {}), [key]: strip };
  const next = { ...s, talk: { ...s.talk, sceneFx: all } };
  return active && id ? withSceneFx(next, scene) : next;
}
