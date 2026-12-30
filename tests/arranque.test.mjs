import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const out = await build({ entryPoints: ["src/arranque.ts"], bundle: true, format: "esm", write: false });
const { filaDeArranque: f } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
const h = (...ids) => ids.map((trackId) => ({ trackId }));
const lista = ["e1", "e2", "e3", "suena", "p1", "p2"];

test("al reiniciar sigue donde iba", () => assert.equal(f(lista, "suena", h("suena", "e3"), true), 3));
test("sin sesión guardada, el AutoDJ no repite lo ya emitido", () => {
  assert.equal(f(lista, "", h("suena", "e3", "e2"), true), 4);
  assert.equal(f(lista, "borrada", h("borrada", "e3"), true), 3);
  assert.equal(f(["e1", "e2"], "", h("e2"), true), 1);
});
test("lista nueva o sin AutoDJ: desde el principio", () => {
  assert.equal(f(lista, "", h("otra"), true), 0);
  assert.equal(f(lista, "", h("suena"), false), 0);
  assert.equal(f([], "", h("suena"), true), 0);
});
