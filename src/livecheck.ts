import type { Program, ScheduleBlock } from "./types";

/** Margen tras el final previsto del programa antes de preguntar. */
export const LIVE_CHECK_GRACE_MS = 10 * 60_000;
/** Tras contestar «Sigo» fuera de horario, cada cuánto se vuelve a preguntar. */
export const LIVE_CHECK_REPEAT_MS = 15 * 60_000;
/** Directo sin horario: primera pregunta a los 60 minutos de empezar. */
export const LIVE_CHECK_FIRST_MS = 60 * 60_000;

function hm(v: string | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((v ?? "").trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Franjas con inicio y fin; si no hay, la hora de inicio antigua con 1 h. */
export function programBlocks(p: Program | null | undefined): ScheduleBlock[] {
  if (!p) return [];
  const own = (p.schedules ?? []).filter((b) => b.days.length && hm(b.start) !== null && hm(b.end) !== null);
  return own;
}

/**
 * Si `now` cae dentro de una franja del programa, cuándo termina esa franja
 * (ms). Las franjas que cruzan la medianoche pertenecen al día en que empiezan.
 */
export function insideUntil(p: Program | null | undefined, now: Date): number | null {
  let best: number | null = null;
  for (const b of programBlocks(p)) {
    const a = hm(b.start)!;
    const e = hm(b.end)!;
    for (const back of [0, 1]) {
      const d = new Date(now);
      d.setDate(d.getDate() - back);
      d.setHours(0, 0, 0, 0);
      const wd = d.getDay() === 0 ? 7 : d.getDay();
      if (!b.days.includes(wd)) continue;
      const start = d.getTime() + a * 60_000;
      const end = d.getTime() + (e > a ? e : e + 24 * 60) * 60_000;
      if (now.getTime() >= start && now.getTime() < end) best = Math.max(best ?? 0, end);
    }
  }
  return best;
}

/**
 * Siguiente momento en que preguntar «¿Sigues ahí?».
 *  - Dentro del horario del programa: al terminar + 10 min.
 *  - `prev` (lo que ya tocaba) se respeta si es más tarde.
 */
export function nextAsk(p: Program | null | undefined, now: Date, prev: number): number {
  const until = insideUntil(p, now);
  if (until !== null) return Math.max(prev, until + LIVE_CHECK_GRACE_MS);
  return prev;
}

/** Al empezar el directo (o cambiar de programa en directo). */
export function firstAsk(p: Program | null | undefined, now: Date): number {
  const until = insideUntil(p, now);
  if (until !== null) return until + LIVE_CHECK_GRACE_MS;
  return now.getTime() + LIVE_CHECK_FIRST_MS;
}

const DIAS = ["", "L", "M", "X", "J", "V", "S", "D"];

/** «L–V», «L, X, V», «Todos los días»… */
export function daysLabel(days: number[]): string {
  const d = [...new Set(days)].filter((x) => x >= 1 && x <= 7).sort((a, b) => a - b);
  if (d.length === 7) return "Todos los días";
  if (d.length === 0) return "";
  const consecutive = d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  return consecutive ? `${DIAS[d[0]]}–${DIAS[d[d.length - 1]]}` : d.map((x) => DIAS[x]).join(", ");
}

/** Resumen corto del horario para la lista: «L–V 13:30–15:00 (+1)». */
export function scheduleSummary(p: Program): string {
  const bl = programBlocks(p);
  if (bl.length === 0) return "";
  const b = bl[0];
  return `${daysLabel(b.days)} ${b.start}–${b.end}${bl.length > 1 ? ` (+${bl.length - 1})` : ""}`;
}

/** Franja de hoy (o la que está en curso), para la barra del directo. */
export function todaySlot(p: Program | null | undefined, now: Date): { start: string; end: string } | null {
  const wd = now.getDay() === 0 ? 7 : now.getDay();
  const bl = programBlocks(p);
  const inside = bl.find((b) => insideUntil({ ...(p as Program), schedules: [b] }, now) !== null);
  const b = inside ?? bl.find((x) => x.days.includes(wd));
  return b ? { start: b.start ?? "", end: b.end ?? "" } : null;
}
