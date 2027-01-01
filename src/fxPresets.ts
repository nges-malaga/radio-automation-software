import type { FxKind, FxPreset, MixerBus, MixerChannel, MultibandSettings, Settings, TalkScene } from "./types";

/** Presets propios de los efectos de la consola, y cuál pone cada escena. */

export const FX_NAMES: Record<FxKind, string> = {
  gate: "Puerta",
  voice: "Voz",
  leveler: "Nivelador",
  compressor: "Compresor",
  multiband: "Multibanda",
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
export function withSceneFx(s: Settings, scene: TalkScene, only: (key: string) => boolean = () => true): Settings {
  const want = s.talk?.sceneFx?.[scene];
  if (!want) return s;
  const put = <T extends MixerChannel | MixerBus>(x: T, key: string): T => {
    let out = x;
    if (!only(key)) return out;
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

/**
 * «Hueco para la voz»: en la música, aparta la zona donde se entiende el habla
 * (500–7000 Hz) y deja casi igual los graves y el brillo. Medido en el motor
 * con una canción a −16 LUFS: −2, −4, −9, −6 y −1 dB (ver dsp.rs).
 */
export const VOICE_GAP: MultibandSettings = {
  enabled: true,
  bands: [
    { thresholdDb: -20, ratio: 1.5, gainDb: 0 },
    { thresholdDb: -26, ratio: 2, gainDb: -1.5 },
    { thresholdDb: -34, ratio: 3, gainDb: -3 },
    { thresholdDb: -36, ratio: 3, gainDb: -2.5 },
    { thresholdDb: -30, ratio: 1.5, gainDb: 0 },
  ],
  attackMs: 15,
  releaseMs: 300,
};
export const VOICE_GAP_NAME = "Hueco para la voz";

const bands = (rows: [number, number, number][]) => rows.map(([thresholdDb, ratio, gainDb]) => ({ thresholdDb, ratio, gainDb }));
/** Presets de fábrica del multibanda. */
export const MULTIBAND_FACTORY: { name: string; value: MultibandSettings }[] = [
  { name: VOICE_GAP_NAME, value: VOICE_GAP },
  { name: "Música pareja", value: { enabled: true, bands: bands([[-22, 2, 1], [-24, 1.8, 0], [-26, 1.8, 0], [-30, 2, 0.5], [-36, 2, 1]]), attackMs: 20, releaseMs: 250 } },
  { name: "Plano", value: { enabled: true, bands: bands([[-24, 1, 0], [-24, 1, 0], [-24, 1, 0], [-24, 1, 0], [-24, 1, 0]]), attackMs: 20, releaseMs: 250 } },
];

/** ¿HABLAR ON pone un multibanda en toda la música, y HABLAR OFF lo quita o lo cambia? */
export function hasVoiceGap(s: Settings): boolean {
  const t = s.talk;
  const ids = new Set((s.fxPresets ?? []).filter((p) => p.kind === "multiband").map((p) => p.id));
  return !!t?.music.length && t.music.every((k) => ids.has(t.sceneFx?.on?.[k]?.multiband ?? "") && !!t.sceneFx?.off?.[k]?.multiband);
}

/** Lo pone o lo quita en la música de HABLAR. Si el operador ya retocó el preset, se respeta. */
export function setVoiceGap(s: Settings, on: boolean, active: TalkScene): Settings {
  const t = s.talk;
  if (!t) return s;
  let next = s;
  if (on && !(s.fxPresets ?? []).some((p) => p.kind === "multiband" && p.name === VOICE_GAP_NAME))
    next = { ...s, fxPresets: savePreset(s.fxPresets, "multiband", VOICE_GAP_NAME, { ...VOICE_GAP }) };
  const id = (next.fxPresets ?? []).find((p) => p.kind === "multiband" && p.name === VOICE_GAP_NAME)?.id ?? "";
  for (const key of t.music) {
    // En OFF vuelve a como estaba: apagado, o con el multibanda que ya llevara la música.
    const strip = (next.mixerChannels ?? []).find((c) => `ch:${c.id}` === key) ?? (next.mixerBuses ?? []).find((b) => `bus:${b.id}` === key);
    let back: string = FX_OFF;
    if (on && active !== "on" && strip?.multiband?.enabled) {
      const name = `Música normal (${strip.name})`.slice(0, FX_NAME_MAX);
      next = { ...next, fxPresets: savePreset(next.fxPresets, "multiband", name, { ...strip.multiband }) };
      back = next.fxPresets!.find((p) => p.kind === "multiband" && p.name === name)!.id;
    }
    if (!on && active === "on") next = withSceneFx(next, "off", (k) => k === key);
    next = setSceneFx(next, "on", key, "multiband", on ? id : "", active === "on");
    next = setSceneFx(next, "off", key, "multiband", on ? back : "", false);
  }
  return next;
}
