import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const out = await build({ entryPoints: ["src/letra.ts"], bundle: true, format: "esm", write: false });
const { versosDe, versosEn } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
const v = versosDe("[ti:Prueba]\n[00:10.50]Primera línea\n[00:14.00][00:40.00]Estribillo\n[00:18.00]\n[00:60.00]Final");

test("con tiempos: el verso que se canta y el que viene", () => {
  assert.deepEqual(v.map((x) => x.t), [10.5, 14, 18, 40, 60]);
  const en = (p) => { const r = versosEn(v, p, 100); return [r.ahora, r.luego]; };
  assert.deepEqual(en(1), ["", "Primera línea"]);
  assert.deepEqual(en(11), ["Primera línea", "Estribillo"]);
  assert.deepEqual(en(20), ["", ""]);
  assert.deepEqual(en(33), ["", "Estribillo"]);
  assert.deepEqual(en(61), ["Final", ""]);
  assert.deepEqual(en(80), ["", ""]);
});
test("sin tiempos: por dónde irá; vacía: nada", () => {
  const s = versosDe("uno\n\ndos\ntres\ncuatro");
  assert.equal(s.length, 4);
  assert.deepEqual(versosEn(s, 50, 100), { i: 2, ahora: "tres", luego: "cuatro", aprox: true });
  assert.equal(versosEn(s, 999, 100).ahora, "cuatro");
  assert.equal(versosEn(s, 5, 0).ahora, "");
  assert.equal(versosEn([], 5, 100).i, -1);
});
