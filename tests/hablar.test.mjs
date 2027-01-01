// Secuencia de HABLAR: qué hace de serie, escenas por partes y el preset «Hueco para la voz».
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const load = async (code) => {
  const out = await build({ stdin: { contents: code, resolveDir: "src", loader: "ts" }, bundle: true, format: "esm", write: false });
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
};
const { talkSteps, planScene, markScene, withStrips, sceneTarget, hasVoiceGap, setVoiceGap, withSceneFx } = await load('export * from "./talkScenes"; export * from "./fxPresets";');
const S = (t = {}, music = {}) => ({
  mixerChannels: [{ id: "mic", name: "Micro", gainDb: -3, muted: true }, { id: "mus", name: "Música", gainDb: 0, muted: false, ...music }],
  mixerBuses: [], fxPresets: [], talkActive: null,
  talk: { mics: ["mic"], music: ["ch:mus"], duckDb: -18, fadeMs: 400, ...t },
});
const txt = (l) => l.map((s) => (s.kind === "scene" ? s.part : s.kind === "wait" ? s.secs : `${s.kind}:${s.on}`)).join(" ");

test("de serie: micros y luego música; al cerrar, al revés; luces solo si están configuradas", () => {
  assert.equal(txt(talkSteps(S().talk, true)), "mics 0.3 music");
  assert.equal(txt(talkSteps(S().talk, false)), "music 0.3 mics");
  const l = S({ lightOn: "http://a", lightOff: "http://b" }).talk;
  assert.equal(txt(talkSteps(l, true)), "light:true mics 0.3 music");
  assert.equal(txt(talkSteps(l, false)), "music 0.3 mics light:false");
  assert.deepEqual(talkSteps({ ...l, onSteps: [] }, true), []);
});

test("cortar a medias no estropea los niveles guardados de la escena", () => {
  const s0 = S();
  const a = planScene(s0, null, "on");
  assert.deepEqual(a.plan.target["ch:mus"], { gainDb: -18, muted: false });
  // Micros puestos; la música iba por −7 cuando se vuelve a pulsar
  delete a.plan.target["ch:mic"];
  const mid = markScene(withStrips(a.stored, { "ch:mic": { muted: false }, "ch:mus": { gainDb: -7 } }), "on");
  const b = planScene(mid, a.plan, "off");
  assert.equal(b.stored.talk.scenes.on["ch:mus"].gainDb, -18);
  assert.equal(b.stored.mixerChannels[1].gainDb, -7, "la consola sigue donde iba");
  assert.deepEqual(b.plan.target, { "ch:mic": { gainDb: -3, muted: true }, "ch:mus": { gainDb: 0, muted: false } });
});

test("hueco para la voz: se pone en ON, se quita en OFF y no pisa el multibanda de la música", () => {
  let s = setVoiceGap(S(), true, "off");
  assert.ok(hasVoiceGap(s));
  const on = withSceneFx(s, "on");
  assert.equal(on.mixerChannels[1].multiband.enabled, true);
  assert.equal(on.mixerChannels[1].multiband.bands[2].gainDb, -3);
  assert.equal(withSceneFx(s, "on", (k) => k === "ch:mic").mixerChannels[1].multiband, undefined, "con los micros aún no");
  assert.equal(withSceneFx(on, "off").mixerChannels[1].multiband.enabled, false);
  const own = { enabled: true, bands: [], attackMs: 5, releaseMs: 90 };
  s = setVoiceGap(S({}, { multiband: own }), true, "off");
  assert.deepEqual(withSceneFx(withSceneFx(s, "on"), "off").mixerChannels[1].multiband, own);
  assert.equal(hasVoiceGap(setVoiceGap(s, false, "off")), false);
});

const { talkTimeline, axisStep } = await load('export * from "./talkTimeline";');
test("línea de tiempo: coincide con lo que hace el botón", () => {
  const t = S({ lightOn: "a", lightOff: "b" }).talk;
  const on = talkTimeline(talkSteps(t, true), t, true);
  assert.deepEqual([on.mics, on.music, on.light], [0, [0.3, 0.7], [{ at: 0, on: true }]]);
  const off = talkTimeline(talkSteps(t, false), t, false);
  assert.ok(Math.abs(off.mics - 0.7) < 1e-9);
  assert.deepEqual([off.music, off.light[0].on], [[0, 0.4], false]);
  // Lo que falta se hace al final, y la luz acaba como ON AIR
  const x = talkTimeline([{ kind: "wait", secs: 2 }, { kind: "light", on: false }], t, true);
  assert.deepEqual([x.mics, x.music[0], x.light.at(-1).on], [2, 2, true]);
  assert.deepEqual(talkTimeline(talkSteps(S().talk, true), S().talk, true).light, [], "sin luz no hay pista de luz");
  for (const n of [0.5, 1, 3, 40, 4000]) assert.ok(n / axisStep(n) <= 8.01);
});
