// Fuente «Catálogo → biblioteca», sin red: fetch y Tauri son de mentira.
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const T = { invoke: null, handlers: new Set() };
globalThis.__T = T;
const fake = {
  name: "tauri",
  setup(b) {
    b.onResolve({ filter: /^@tauri-apps\// }, (a) => ({ path: a.path, namespace: "t" }));
    b.onLoad({ filter: /.*/, namespace: "t" }, () => ({
      contents: `export const invoke=(...a)=>globalThis.__T.invoke(...a);
        export const listen=async(n,f)=>{globalThis.__T.handlers.add(f);return()=>globalThis.__T.handlers.delete(f)};`,
    }));
  },
};
const out = await build({ entryPoints: ["src/sources/index.ts"], bundle: true, format: "esm", write: false, plugins: [fake] });
const { SOURCES } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
const src = SOURCES.find((s) => s.id === "ngradio-importer");

const row = (o) => ({ id: 7, isrc: "ES1234567890", artist: "Ana", title: "Sol", album: "Mar", duration: 185400, quality: "flac", size: 5, sha256: "a".repeat(64), ...o });
const ctx = (o = {}) => ({ config: { url: "https://cat.test/", token: "clave" }, tracks: [], catalogue: async () => {}, ...o });
const reply = (status, body) => (globalThis.fetch = async (url, init) => ((reply.last = { url, init }), { ok: status < 400, status, json: async () => body }));

test("registro y visibilidad", () => {
  assert.equal(src.label, "Catálogo → biblioteca");
  assert.equal(src.ready({ url: "", token: "x" }), false);
  assert.equal(src.ready({ url: "https://cat.test", token: "" }), true);
});

test("search mapea y marca lo que ya está en Studio", async () => {
  reply(200, [row(), row({ id: 8, isrc: null, title: "Lúna", quality: "mp3" }), row({ id: 9, isrc: "X", title: "Otra" })]);
  const tracks = [
    { id: "t1", artist: "—", title: "—", isrc: "ES-123-45-67890", durationSecs: 1 },
    { id: "t2", artist: "ana", title: "Luna", durationSecs: 186 },
    { id: "v1", artist: "Ana", title: "Otra", durationSecs: 185, file: "C:\\m\\video\\Ana - Otra.mp4" },
  ];
  const r = await src.search(" sol & mar ", ctx({ tracks }));
  assert.equal(reply.last.url, "https://cat.test/library?q=sol%20%26%20mar&limit=50&offset=0");
  assert.equal(reply.last.init.headers.Authorization, "Bearer clave");
  assert.deepEqual(r.map((x) => [x.id, x.quality, x.duration, x.inLibrary, x.trackId]), [["7", "flac", 185, true, "t1"], ["8", "mp3", 185, true, "t2"], ["9", "flac", 185, false, undefined]]);
});

test("sin token no se manda cabecera; 401 no da resultados", async () => {
  reply(401, []);
  await assert.rejects(src.search("sol", ctx({ config: { url: "https://cat.test", token: "" } })), /token/);
  assert.deepEqual(reply.last.init.headers, {});
});

test("import baja, da de alta y devuelve la ficha con su ruta", async () => {
  reply(200, [row()]);
  const [item] = await src.search("sol", ctx());
  globalThis.fetch = () => assert.fail("import no debe pedir nada más al catálogo");
  let args;
  T.invoke = async (cmd, a) => {
    args = [cmd, a];
    for (const f of T.handlers) f({ payload: { job: "de otro", fraction: 0.9 } }), f({ payload: { job: a.job, fraction: 0.5 } });
    return "/musica/Ana - Sol.flac";
  };
  const seen = [], added = [];
  const t = await src.import(item, (p) => seen.push(`${p.fase} ${p.progreso}`), ctx({ catalogue: async (p) => added.push(p) }));
  assert.equal(args[0], "catalog_download");
  assert.equal(args[1].url, "https://cat.test/tracks/7/file");
  assert.equal(args[1].sha256, "a".repeat(64));
  assert.equal(args[1].fallback, "Ana - Sol.flac");
  assert.deepEqual(seen, ["en cola 0", "trabajando 0.5", "listo 1"]);
  assert.deepEqual(added, ["/musica/Ana - Sol.flac"]);
  assert.equal(t.path, "/musica/Ana - Sol.flac");
  assert.equal(T.handlers.size, 0);
});

test("sha256 distinto: error y no se da de alta", async () => {
  reply(200, [row()]);
  const [item] = await src.search("sol", ctx());
  T.invoke = async () => Promise.reject("El archivo ha llegado dañado (no coincide su sha256)");
  const seen = [];
  await assert.rejects(src.import(item, (p) => seen.push(p.fase), ctx({ catalogue: () => assert.fail("alta") })), /sha256/);
  assert.equal(seen.at(-1), "error");
});
