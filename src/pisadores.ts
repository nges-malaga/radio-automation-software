import type { IntroOverlay, Pisador, PisadorSettings, ScheduleBlock, Track } from "./types";
import { introGap } from "./intros";

/** Una locución planificada: en la intro de `track` o en el paso `prev` → `track`. */
export interface PisadorSlot {
  key: string;
  momento: "intro" | "outro";
  /** Pista sobre la que suena el audio (intro: la que empieza; outro: la que termina) */
  host: Track;
  /** La que empieza */
  track: Track;
  /** La que termina (solo outro) */
  prev?: Track;
  item: Pisador;
  /** Segundos que caben */
  maxSecs: number;
}

export interface PisadorAudio {
  file: string;
  durationSecs: number;
  texto: string;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function hm(v: string | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((v ?? "").trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** ¿Está el pisador activo en ese momento? Sin franjas = siempre. */
export function activoEn(item: Pisador, at: Date): boolean {
  if (!item.enabled) return false;
  const blocks: ScheduleBlock[] = item.schedules ?? [];
  if (blocks.length === 0) return true;
  const day = at.getDay() === 0 ? 7 : at.getDay();
  const min = at.getHours() * 60 + at.getMinutes();
  return blocks.some((b) => {
    const a = hm(b.start);
    const e = hm(b.end);
    if (a === null || e === null || a === e) return b.days.includes(day);
    if (a < e) return b.days.includes(day) && min >= a && min < e;
    // Cruza la medianoche: la parte de después pertenece al día anterior.
    const ayer = day === 1 ? 7 : day - 1;
    return (b.days.includes(day) && min >= a) || (b.days.includes(ayer) && min < e);
  });
}

/** Punto (s del archivo) donde empieza el paso a la siguiente; 0 = sin marcar. */
export function puntoSalida(t: Track): number {
  if (t.mixPoint > 0) return t.mixPoint;
  if (t.fadeOutStart > 0) return t.fadeOutStart;
  return 0;
}

const MARGEN = 0.3;

function esMusica(t: Track): boolean {
  return !t.mediaType || /^(music|m[uú]sica)$/i.test(t.mediaType);
}

/**
 * Elige, para una pista que va a empezar, si lleva pisador en su intro o en el
 * paso desde la anterior. Estable: la misma pista y estado dan lo mismo.
 */
export function elegirSlot(
  track: Track,
  prev: Track | undefined,
  cfg: PisadorSettings,
  since: number,
  at: Date,
  introOcupado: boolean,
): PisadorSlot | undefined {
  if (!cfg.enabled || since < cfg.gapSongs) return undefined;
  if (!esMusica(track)) return undefined;
  const activos = cfg.items.filter((p) => activoEn(p, at));
  if (activos.length === 0) return undefined;
  const opciones: PisadorSlot[] = [];
  const gap = introGap(track);
  if (!introOcupado && gap >= 2) {
    const items = activos.filter((p) => p.momento !== "outro");
    if (items.length) {
      const key = `i|${track.id}|${since}`;
      opciones.push({ key, momento: "intro", host: track, track, item: items[hash(key) % items.length], maxSecs: Math.min(20, gap - MARGEN) });
    }
  }
  if (prev && esMusica(prev) && puntoSalida(prev) > 0) {
    const items = activos.filter((p) => p.momento !== "intro");
    // Hasta que empiezan a cantar en la siguiente; si no está marcado, lo de Ajustes.
    const cabe = gap >= 2 ? Math.min(20, gap - MARGEN) : cfg.outroSecs;
    if (items.length && cabe >= 2) {
      const key = `o|${prev.id}|${track.id}|${since}`;
      opciones.push({ key, momento: "outro", host: prev, track, prev, item: items[hash(key) % items.length], maxSecs: cabe });
    }
  }
  if (opciones.length === 0) return undefined;
  return opciones[hash(`${track.id}:${since}`) % opciones.length];
}

/** Frase de plantilla para el slot (una de las líneas, estable). */
export function plantillaDe(slot: PisadorSlot): string {
  const lineas = slot.item.textos
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lineas.length === 0) return "";
  return lineas[hash(slot.key) % lineas.length];
}

function hora(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

/** Petición para la nube (POST /v1/voz). */
export function peticion(slot: PisadorSlot, cfg: PisadorSettings, at: Date): Record<string, unknown> {
  const t = slot.track;
  const p = slot.prev;
  const datos =
    slot.momento === "outro" && p
      ? { momento: "outro", titulo: p.title, artista: p.artist, siguienteTitulo: t.title, siguienteArtista: t.artist }
      : { momento: "intro", titulo: t.title, artista: t.artist, anio: t.year || undefined, anteriorTitulo: p?.title, anteriorArtista: p?.artist };
  // En el paso, {titulo}/{artista} son los de la que termina y
  // {siguiente_titulo}/{siguiente_artista} los de la que empieza.
  return {
    modo: slot.item.modo,
    texto: plantillaDe(slot),
    instrucciones: slot.item.instrucciones,
    datos: {
      ...datos,
      hora: hora(at),
      dia: DIAS[at.getDay()],
      emisora: cfg.emisora,
    },
    maxSecs: Math.round(slot.maxSecs * 10) / 10,
    voz: cfg.voz,
    estilo: cfg.estilo,
  };
}

/** Audio listo → superpuesto de la pista anfitriona. */
export function overlayDe(slot: PisadorSlot, audio: PisadorAudio, cfg: PisadorSettings): IntroOverlay | undefined {
  const dur = audio.durationSecs;
  if (!(dur > 0) || dur > slot.maxSecs + 0.1) return undefined;
  if (slot.momento === "intro") {
    const t = slot.track;
    const start = Math.max(0, t.trimStart || 0);
    // Termina justo antes de que empiecen a cantar.
    const at = Math.max(start, t.introPoint - MARGEN / 2 - dur);
    return { file: audio.file, durationSecs: dur, at, gainDb: cfg.gainDb || 0 };
  }
  const at = puntoSalida(slot.host);
  return { file: audio.file, durationSecs: dur, at, gainDb: cfg.gainDb || 0 };
}

export const DEFAULT_PISADORES: PisadorSettings = {
  enabled: false,
  gapSongs: 3,
  gainDb: 0,
  voz: "Charon",
  estilo: "Locutor de radio cercano y con energía, español de España, ritmo ágil",
  emisora: "NGRADIO",
  outroSecs: 8,
  items: [],
};

export function pisadoresDe(v: PisadorSettings | null | undefined): PisadorSettings {
  return { ...DEFAULT_PISADORES, ...(v ?? {}), items: v?.items ?? [] };
}

export const VOCES_GEMINI = [
  "Charon", "Kore", "Puck", "Fenrir", "Orus", "Aoede", "Leda", "Zephyr", "Enceladus", "Iapetus", "Umbriel", "Algieba",
  "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima",
  "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat", "Callirrhoe", "Autonoe",
];
