import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const o = await build({ stdin: { contents: 'export * from "./src/fxPresets"; export * from "./src/talkScenes";', resolveDir: "." }, bundle: true, format: "esm", write: false });
const F = await import(`data:text/javascript;base64,${Buffer.from(o.outputFiles[0].text).toString("base64")}`);
const comp = (t, enabled = true) => ({ enabled, thresholdDb: t, ratio: 3 });
const base = () => ({
  mixerChannels: [{ id: "m", gainDb: 0, muted: true, compressor: comp(-10) }, { id: "x", gainDb: 0, muted: false }], mixerBuses: [{ id: "b", gainDb: 0, muted: false, maximizer: comp(-1) }],
  talk: { mics: ["m"], music: ["bus:b"], duckDb: -12, fadeMs: 0, scene: "off" }, fxPresets: [],
});
const c = (s, id) => s.mixerChannels.find((x) => x.id === id);

test("guardar, reemplazar por nombre y ordenar; cada efecto con los suyos", () => {
  let l = F.savePreset([], "compressor", " Voz 10 ", comp(-20));
  l = F.savePreset(l, "compressor", "Voz 2", comp(-22));
  l = F.savePreset(l, "gate", "Voz 2", { enabled: true });
  const id = l[0].id;
  l = F.savePreset(l, "compressor", "voz 10", comp(-30));
  assert.equal(l.length, 3);
  assert.deepEqual([l[0].id, l[0].value.thresholdDb], [id, -30]);
  assert.deepEqual(F.presetsOf(l, "compressor").map((p) => p.name), ["Voz 2", "voz 10"]);
  assert.equal(F.savePreset(l, "gate", "  ", {}), l);
  assert.ok(F.sameFx({ enabled: true, a: 1 }, { a: 1, b: undefined, enabled: true }));
});
test("cada escena pone su preset; las demás no tocan el efecto", () => {
  let s = base();
  s.fxPresets = F.savePreset(F.savePreset([], "compressor", "Suave", comp(-20)), "compressor", "Fuerte", comp(-30));
  const [a, b] = s.fxPresets;
  s = F.setSceneFx(s, "on", "ch:m", "compressor", b.id, false);
  assert.equal(c(s, "m").compressor.thresholdDb, -10, "no es la activa: aún no");
  s = F.setSceneFx(s, "off", "ch:m", "compressor", a.id, true);
  assert.equal(c(s, "m").compressor.thresholdDb, -20, "es la activa: ya");
  s = F.setSceneFx(s, "on", "bus:b", "maximizer", "off", false);
  s = F.recallNow(s, "on");
  assert.deepEqual([c(s, "m").compressor.thresholdDb, c(s, "m").muted, s.mixerBuses[0].maximizer.enabled, s.mixerBuses[0].maximizer.thresholdDb], [-30, false, false, -1]);
  assert.equal(c(s, "x").compressor, undefined);
  s = F.recallNow(s, "off");
  assert.equal(c(s, "m").compressor.thresholdDb, -20);
  assert.equal(s.mixerBuses[0].maximizer.enabled, false, "OFF no lo cambia: se queda");
  s = F.setSceneFx(s, "off", "ch:m", "compressor", "", true);
  s = F.recallNow(F.recallNow(s, "on"), "off");
  assert.equal(c(s, "m").compressor.thresholdDb, -30);
});
test("preset borrado: la escena no rompe nada; escena borrada: se lleva lo suyo", () => {
  let s = F.setSceneFx(base(), "on", "ch:m", "compressor", "nada", false);
  assert.equal(c(F.recallNow(s, "on"), "m").compressor.thresholdDb, -10);
  s = F.recallNow(F.addScene(s, "Otra"), "off");
  const id = s.talk.sceneList.at(-1).id;
  s = F.setSceneFx(s, id, "ch:m", "gate", "off", false);
  assert.equal(F.deleteScene(s, id).talk.sceneFx[id], undefined);
});
