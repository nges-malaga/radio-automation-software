// Pestaña «Enlace directo», sin red (la descarga y el disco se prueban en urlimport.rs).
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const T = { invoke: null, handlers: new Set() };
globalThis.__U = T;
const out = await build({
  entryPoints: ["src/urlImport.ts"], bundle: true, format: "esm", write: false,
  plugins: [{ name: "tauri", setup(b) {
    b.onResolve({ filter: /^@tauri-apps\// }, (a) => ({ path: a.path, namespace: "t" }));
    b.onLoad({ filter: /.*/, namespace: "t" }, () => ({ contents: `export const invoke=(...a)=>globalThis.__U.invoke(...a);
      export const listen=async(n,f)=>{globalThis.__U.handlers.add(f);return()=>globalThis.__U.handlers.delete(f)};` }));
  } }],
});
const { importFromUrl } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);

test("baja, da de alta y devuelve la ficha", async () => {
  T.invoke = async (cmd, a) => {
    assert.equal(cmd, "url_download");
    assert.equal(a.url, "https://sello.test/a.flac");
    for (const f of T.handlers) f({ payload: { job: a.job, fraction: 0.4 } });
    return { path: "/m/a.flac", duplicateOf: "", sha256: "ab" };
  };
  const seen = [];
  const r = await importFromUrl(" https://sello.test/a.flac ", (p) => seen.push(p), async (p) => `id de ${p}`);
  assert.deepEqual(r, { id: "id de /m/a.flac", path: "/m/a.flac", sha256: "ab", duplicate: false });
  assert.deepEqual(seen, [null, 0.4]);
  assert.equal(T.handlers.size, 0);
});

test("un duplicado no se da de alta otra vez", async () => {
  T.invoke = async () => ({ path: "/m/b.flac", duplicateOf: "t9", sha256: "cd" });
  const r = await importFromUrl("https://x.test", () => {}, () => assert.fail("alta"));
  assert.deepEqual([r.id, r.duplicate], ["t9", true]);
});

test("404: el error llega a la pantalla", async () => {
  T.invoke = async () => Promise.reject("Ese enlace ya no existe (404)");
  await assert.rejects(importFromUrl("https://x.test", () => {}, () => assert.fail("alta")), /404/);
  assert.equal(T.handlers.size, 0);
});
