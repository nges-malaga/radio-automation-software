import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const o = await build({ entryPoints: ["src/programCard.ts"], bundle: true, format: "esm", write: false });
const { withProgram } = await import(`data:text/javascript;base64,${Buffer.from(o.outputFiles[0].text).toString("base64")}`);
const S = { trackId: "t", file: "a.flac", isVideo: false, title: "Canción", artist: "Grupo", cover: "c.jpg", playing: true, music: true, logo: "logo.png" };
const P = { id: "p", name: "En la mañana", subtitle: "Con Eva", cover: "p.jpg", image: "" };
const v = (x) => [x.title, x.artist, x.cover, x.programImage, !!x.programCard];

test("sin LIVE, lo de la canción", () => assert.deepEqual(withProgram(S, undefined), S));
test("en LIVE sin cartela: portada y nombre del programa", () => assert.deepEqual(v(withProgram(S, P)), ["En la mañana", "Con Eva", "p.jpg", "", true]));
test("con cartela: la cartela, y si no se abre, la portada del programa", () => assert.deepEqual(v(withProgram(S, { ...P, image: "x.png" })), ["En la mañana", "Con Eva", "p.jpg", "x.png", true]));
test("sin portada: el logo, nunca la carátula de la canción", () => assert.equal(withProgram(S, { ...P, cover: "" }).cover, "logo.png"));
test("un videoclip sigue siendo de la canción", () => assert.deepEqual(v(withProgram({ ...S, isVideo: true }, P)), ["Canción", "Grupo", "c.jpg", "", false]));
test("la canción que suena, en su rincón; ni jingles, ni en pausa, ni si se apaga", () => {
  assert.deepEqual(withProgram(S, P).song, { title: "Canción", artist: "Grupo", cover: "c.jpg", corner: "br" });
  assert.equal(withProgram(S, P, "tl").song.corner, "tl");
  for (const [st, c] of [[{ ...S, music: false }], [{ ...S, playing: false }], [S, "off"], [{ ...S, isVideo: true }]]) assert.equal(withProgram(st, P, c).song, undefined);
});
