// Menú y buscador de Ajustes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { OUT, buildIndex } from "../scripts/settings-index.mjs";

const out = await build({ entryPoints: ["src/settingsNav.ts"], bundle: true, format: "esm", write: false });
const { NAV_GROUPS, searchSettings, tabPath, changedSettings } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
const tabs = NAV_GROUPS.flatMap((g) => g.items).flatMap((i) => i.tabs);

test("el índice del buscador está al día (si falla: node scripts/settings-index.mjs)", () => {
  assert.equal(readFileSync(OUT, "utf8"), buildIndex());
});

test("cada página de Ajustes está en el menú una sola vez y se pinta", () => {
  const src = readFileSync("src/components/SettingsPanel.tsx", "utf8");
  const drawn = [...src.matchAll(/\{tab === "(\w+)" &&/g)].map((m) => m[1]).sort();
  assert.deepEqual(tabs.map((t) => t.id).sort(), drawn);
});

test("busca por nombre, por la ayuda y por otras palabras; sin tildes", () => {
  const first = (q) => searchSettings(q, false)[0];
  assert.deepEqual(first("luz"), { tab: "talk", label: "Luz ON AIR", path: "Botón HABLAR" });
  assert.equal(first("hablar").tab, "talk");
  assert.equal(first("bombilla").label, "Luz ON AIR");
  assert.equal(first("separacion artista").label, "Separación de artista");
  assert.equal(first("nowplaying").label, "Archivo nowplaying");
  assert.ok(searchSettings("crossfade", false).some((h) => h.label === "Fade in en el crossfade"));
  assert.ok(searchSettings("latencia", false).some((h) => h.label === "Buffer de audio"));
  assert.deepEqual(searchSettings("zzzz", false), []);
  assert.deepEqual(searchSettings("  ", false), []);
  assert.ok(!searchSettings("wireguard", false).some((h) => h.tab === "remote"), "lo de Linux no sale en Windows");
  assert.ok(searchSettings("wireguard", true).some((h) => h.tab === "remote"));
  assert.equal(tabPath("mediatypes"), "AutoDJ › Tipos de medio");
});

test("avisa de cambios solo si hay algo distinto de serie", () => {
  assert.equal(changedSettings({}, ["renameFiles", "pastVisible", "liveTemplate"]), false);
  assert.equal(changedSettings({ pastVisible: 5, liveTemplate: "" }, ["pastVisible", "liveTemplate"]), false);
  assert.equal(changedSettings({ pastVisible: 8 }, ["pastVisible"]), true);
  assert.equal(changedSettings({ wavToFlac: true, renameFiles: true, fadeInNext: false }, ["wavToFlac", "renameFiles", "fadeInNext"]), false);
});
