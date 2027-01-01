// Vídeos del catálogo, sin red: fetch y Tauri son de mentira. Lo que toca el
// disco (nombre, sha256, duplicados) se prueba en src-tauri/src/catalog.rs.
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
const src = SOURCES.find((s) => s.id === "ngradio-importer").videos;

const row = (o) => ({ id: 3, dz_id: null, isrc: null, artist: "Ana", title: "Sol", album: "Mar", cover: "https://c.test/1.jpg", r2_key: "clips/3.mp4", size: 5, sha256: "b".repeat(64), duration: 245600, added_at: "2027-01-01", ...o });
const ctx = (o = {}) => ({ config: { url: "https://cat.test/", token: "clave" }, tracks: [], catalogue: () => assert.fail("un vídeo no se da de alta en la música"), ...o });
const reply = (status, body) => (globalThis.fetch = async (url, init) => ((reply.last = { url, init }), { ok: status < 400, status, json: async () => body }));

test("los vídeos no son una fuente más del selector", () => {
  assert.equal(SOURCES.some((s) => s.id === src.id), false);
});

test("/clips mapea las filas", async () => {
  reply(200, [row()]);
  const [v] = await src.search("", ctx());
  assert.equal(reply.last.url, "https://cat.test/clips");
  assert.equal(reply.last.init.headers.Authorization, "Bearer clave");
  assert.deepEqual([v.id, v.artist, v.title, v.album, v.duration, v.cover, v.quality, v.inLibrary], ["3", "Ana", "Sol", "Mar", 246, "https://c.test/1.jpg", "mp4", false]);
});

test("lo escrito filtra sin tildes ni orden", async () => {
  reply(200, [row(), row({ id: 4, artist: "José", title: "Lúna", album: null })]);
  assert.deepEqual((await src.search("luna jose", ctx())).map((x) => x.id), ["4"]);
  assert.deepEqual(await src.search("nada", ctx()), []);
});

test("401: error del token", async () => {
  reply(401, []);
  await assert.rejects(src.search("", ctx()), /token/);
});

for (const existed of [false, true]) {
  test(existed ? "duplicado: «Ya estaba»" : "descarga del vídeo, sin darlo de alta", async () => {
    reply(200, [row()]);
    const [v] = await src.search("", ctx());
    globalThis.fetch = () => assert.fail("la descarga la hace el motor");
    let args;
    T.invoke = async (cmd, a) => {
      args = [cmd, a];
      for (const f of T.handlers) f({ payload: { job: "de otro", fraction: 0.9 } }), f({ payload: { job: a.job, fraction: 0.5 } });
      return { path: "/musica/video/Ana - Sol.mp4", existed };
    };
    const seen = [];
    const r = await src.import(v, (p) => seen.push(p), ctx());
    assert.equal(args[0], "clip_download");
    assert.equal(args[1].url, "https://cat.test/clips/3/file");
    assert.equal(args[1].fallback, "Ana - Sol.mp4");
    assert.equal(args[1].sha256, "b".repeat(64));
    assert.equal(args[1].size, 5);
    assert.deepEqual(seen.map((p) => p.fase), ["en cola", "trabajando", "listo"]);
    assert.equal(seen.at(-1).yaEstaba, existed);
    assert.equal(r.path, "/musica/video/Ana - Sol.mp4");
    assert.equal(T.handlers.size, 0);
  });
}

test("con una lista elegida, el vídeo se da de alta en ella", async () => {
  reply(200, [row()]);
  const [v] = await src.search("", ctx());
  T.invoke = async () => ({ path: "/musica/video/Ana - Sol.mp4", existed: true });
  const added = [];
  await src.import(v, () => {}, ctx({ toList: true, catalogue: async (p) => added.push(p) }));
  assert.deepEqual(added, ["/musica/video/Ana - Sol.mp4"]);
});

test("sha256 distinto: error", async () => {
  reply(200, [row()]);
  const [v] = await src.search("", ctx());
  T.invoke = async () => Promise.reject("El archivo ha llegado dañado (no coincide su sha256)");
  const seen = [];
  await assert.rejects(src.import(v, (p) => seen.push(p.fase), ctx()), /sha256/);
  assert.equal(seen.at(-1), "error");
});
