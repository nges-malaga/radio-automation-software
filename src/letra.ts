/** Letra de una canción, para seguirla en el monitor de los locutores. */
export interface Verso {
  /** Segundo en que se canta (-1 = letra sin tiempos) */
  t: number;
  texto: string;
}
const TIEMPO = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

export function versosDe(letra: string): Verso[] {
  const con: Verso[] = [];
  const sin: Verso[] = [];
  for (const raw of letra.split(/\r?\n/)) {
    const texto = raw.replace(TIEMPO, "").replace(/<\d+:\d+(?:\.\d+)?>/g, "").replace(/\s+/g, " ").trim();
    const ts = [...raw.matchAll(TIEMPO)];
    if (ts.length) for (const m of ts) con.push({ t: Number(m[1]) * 60 + Number(m[2]) + Number(`0.${m[3] ?? 0}`), texto });
    else if (texto && !/^\[[a-z]+:.*\]$/i.test(texto)) sin.push({ t: -1, texto });
  }
  return con.length ? con.sort((a, b) => a.t - b.t) : sin;
}

/** Lo que toca enseñar: el verso que se canta y el siguiente. Sin tiempos, por dónde irá más o menos. */
export function versosEn(v: Verso[], pos: number, dur: number): { i: number; ahora: string; luego: string; aprox: boolean } {
  const nada = { i: -1, ahora: "", luego: "", aprox: false };
  if (!v.length) return nada;
  if (v[0].t < 0) {
    if (!(dur > 0)) return nada;
    const i = Math.min(v.length - 1, Math.max(0, Math.floor((pos / dur) * v.length)));
    return { i, ahora: v[i].texto, luego: v[i + 1]?.texto ?? "", aprox: true };
  }
  let i = v.length - 1;
  while (i >= 0 && v[i].t > pos) i--;
  let ahora = i >= 0 ? v[i].texto : "";
  const sig = v[i + 1];
  // Un verso no se queda puesto durante un puente largo, ni al acabar la canción.
  if (i >= 0 && pos - v[i].t > 12) ahora = "";
  // El siguiente, solo si está cerca.
  const luego = sig && sig.t - pos < 12 ? sig.texto : "";
  return { i, ahora, luego, aprox: false };
}
