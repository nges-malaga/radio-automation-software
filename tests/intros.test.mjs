// La voz en off sobre la intro: cuentan los cortes de la canción y los de la propia voz.
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const out = await build({ entryPoints: ["src/intros.ts"], bundle: true, format: "esm", write: false });
const { pickIntro } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);

const cfg = { enabled: true, blockId: "voz", gapSongs: 0, align: "end", gainDb: 0 };
const t = (o) => ({ id: "a", file: "a.flac", durationSecs: 200, trimStart: 0, trimEnd: null, trimManual: true, introPoint: 10, blocks: [], ...o });
const voz = (o) => t({ id: "v", file: "v.wav", durationSecs: 12, introPoint: 0, blocks: ["voz"], ...o });
const pon = (cancion, v, c = {}) => pickIntro(t(cancion), { ...cfg, ...c }, 9, [voz(v)], "");

test("con cortes: cabe por lo que suena y termina justo al empezar a cantar", () => {
  const o = pon({}, { trimStart: 2, trimEnd: 8 });
  assert.deepEqual([o.from, o.to, o.durationSecs, o.at], [2, 8, 6, 4]);
  assert.equal(pon({}, {}), undefined, "entera (12 s) no cabe en 10");
});
test("el cut in de la canción acorta el hueco", () => {
  assert.equal(pon({ trimStart: 5 }, { trimStart: 2, trimEnd: 8 }), undefined);
  assert.equal(pon({ trimStart: 3 }, { trimStart: 2, trimEnd: 8 }, { align: "start" }).at, 3);
});
test("su fade out va con ella; el automático, no en los tipos que suenan enteros", () => {
  const v = { trimStart: 2, trimEnd: 8, fadeOutStart: 6 };
  assert.equal(pon({}, v).fadeOut, 6);
  assert.equal(pon({}, { ...v, mediaType: "jingle", markersAuto: true }).fadeOut, 0);
  assert.equal(pon({}, { ...v, mediaType: "jingle", markersAuto: false }).fadeOut, 6);
  assert.equal(pon({}, { ...v, fadeOutStart: 9 }).fadeOut, 0, "fuera de sus cortes");
});
test("sin cortes, entera como hasta ahora", () => {
  const o = pon({}, { durationSecs: 4 });
  assert.deepEqual([o.from, o.to, o.durationSecs, o.at], [0, 4, 4, 6]);
});
test("un corte automático de más de la mitad se ignora, como en el motor", () => {
  assert.equal(pon({}, { durationSecs: 9, trimEnd: 3, trimManual: false }).to, 9);
});
