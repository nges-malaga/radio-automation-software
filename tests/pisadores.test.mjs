// Dónde va el pisador del final: en el outro (cuando ya no hay voz).
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const out = await build({ entryPoints: ["src/pisadores.ts"], bundle: true, format: "esm", write: false });
const { DEFAULT_PISADORES, elegirSlot, overlayDe } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);

const cfg = { ...DEFAULT_PISADORES, enabled: true, gapSongs: 0, items: [{ id: "p", enabled: true, momento: "outro", modo: "plantilla", textos: "Hola" }] };
const t = (o) => ({ id: "a", title: "A", artist: "X", durationSecs: 200, trimStart: 0, trimEnd: null, introPoint: 0, mixPoint: 0, fadeOutStart: 0, blocks: [], ...o });
const slot = (prev, sig = {}, cross = 5) => elegirSlot(t({ id: "b", ...sig }), t(prev), cfg, 9, new Date(), false, cross);
const cae = (s, dur) => overlayDe(s, { file: "v.wav", durationSecs: dur, texto: "" }, cfg)?.at;
const cerca = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`);

test("final sin voz largo: acaba cuando entra la siguiente; corto: empieza en cuanto calla", () => {
  const s = slot({ outroPoint: 180, mixPoint: 195 });
  cerca(s.maxSecs, 14.7);
  cerca(cae(s, 6), 189);
  cerca(cae(s, 14.7), 180.3);
  assert.equal(cae(s, 16), undefined, "no cabe");
});
test("con la intro de la siguiente marcada, puede seguir hasta que cantan", () => {
  const s = slot({ outroPoint: 190, mixPoint: 195 }, { introPoint: 8 });
  cerca(s.maxSecs, 4.7 + 7.7);
  cerca(cae(s, 9), 190.3);
});
test("sin segue: la siguiente entra en el crossfade", () => {
  const s = slot({ outroPoint: 180 });
  cerca(cae(s, 5), 190);
});
test("sin outro marcado: como hasta ahora, en el segue; sin nada, no hay sitio", () => {
  const s = slot({ mixPoint: 195 });
  assert.equal(s.maxSecs, cfg.outroSecs);
  assert.equal(cae(s, 5), 195);
  assert.equal(slot({}), undefined);
});
test("la voz acaba después del segue: espera a que calle y cabe menos", () => {
  const s = slot({ outroPoint: 197, mixPoint: 195 }, { introPoint: 10 });
  cerca(s.maxSecs, 9.7 - 2.3);
  cerca(cae(s, 5), 197.3);
});
