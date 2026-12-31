import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const o = await build({ entryPoints: ["src/listActs.ts"], bundle: true, format: "esm", write: false });
const L = await import(`data:text/javascript;base64,${Buffer.from(o.outputFiles[0].text).toString("base64")}`);
const S = (x) => [...x];
/** «A*B» = acción entre A y B */
const parse = (t) => { const ids = []; const acts = []; for (const c of t) c === "*" ? acts.push({ uid: `u${acts.length}`, actionId: "x", pos: ids.length, after: ids.at(-1) ?? "" }) : ids.push(c); return { ids, acts }; };
const show = (ids, acts) => { let s = ""; for (let i = 0; i <= ids.length; i++) { s += "*".repeat(acts.filter((a) => L.actPos(ids, a) === i).length); s += ids[i] ?? ""; } return s; };
const go = (from, to, playing) => { const { ids, acts } = parse(from); return show(S(to), L.alignActs(ids, acts, S(to), playing)); };

test("la acción se queda entre las mismas canciones", () => {
  for (const [a, b, r] of [
    ["AB*CD", "ABCDE", "AB*CDE"], ["AB*CD", "ABXCD", "ABX*CD"], ["AB*CD", "ACD", "A*CD"], ["AB*CD", "ABD", "AB*D"],
    ["AB*CD", "ACDB", "A*CDB"], ["AB*CD", "CABD", "CAB*D"], ["AB*", "ABX", "AB*X"], ["*AB", "XAB", "X*AB"], ["A*B", "", "*"], ["AB**CD", "ABXCD", "ABX**CD"],
  ]) assert.equal(go(a, b), r, `${a} → ${b}`);
});
test("las ya pasadas se van con su canción; en las que quedan no se toca", () => {
  assert.equal(go("A*BC*D", "BCD", 1), "BC*D");
  assert.equal(go("*ABC", "BC", 1), "BC");
  assert.equal(go("A*BCD", "ABCDE", 2), "A*BCDE");
  assert.equal(go("A*BC*D", "BCD", -1), "*BC*D");
});
test("pista repetida y lista cambiada en otro equipo", () => {
  assert.equal(go("ABA*C", "ABAXC"), "ABAX*C");
  assert.equal(L.actPos(S("XYABC"), { pos: 2, after: "B" }), 4);
  assert.equal(L.actPos(S("XY"), { pos: 7, after: "B" }), 2);
});
test("poner y mover", () => {
  let a = L.putAct(S("ABC"), undefined, { uid: "1", actionId: "x" }, 1);
  a = L.putAct(S("ABC"), a, { uid: "2", actionId: "y" }, 99);
  assert.equal(show(S("ABC"), a), "A*BC*");
  a = L.putAct(S("ABC"), a, { uid: "1", actionId: "x" }, 2);
  assert.deepEqual([show(S("ABC"), a), a.length], ["AB*C*", 2]);
});
test("por filas: las pistas ocultas no cuentan", () => {
  const { ids, acts } = parse("AB*C*");
  const t = [{ id: "A" }, { id: "B", disabled: true }, { id: "C" }];
  assert.deepEqual([...L.actsByRow(ids, acts, t)].map(([r, l]) => [r, l.length]), [[1, 1], [2, 1]]);
});
test("qué acciones frenan la lista", () => {
  const h = (...k) => L.holdsList({ steps: k.map((kind) => ({ kind })) });
  assert.deepEqual([h("scene", "live"), h("scene", "cart"), h("stop"), h("wait"), L.holdsList(undefined)], [false, true, true, false, false]);
});
test("listas largas muy revueltas no se atascan", () => {
  const ids = Array.from({ length: 3000 }, (_, i) => `t${i}`);
  const t0 = performance.now();
  L.alignActs(ids, [{ uid: "1", actionId: "x", pos: 10, after: "t9" }], [...ids].reverse());
  assert.ok(performance.now() - t0 < 500);
});
