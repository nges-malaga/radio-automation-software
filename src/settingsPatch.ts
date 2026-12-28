import type { Settings } from "./types";

/**
 * Cambios de una ventana sobre los ajustes. La consola (Studio y mandos) manda
 * solo lo que ha tocado, no todos los ajustes: así un fader movido mientras
 * HABLAR cambia de escena no pisa lo que ha cambiado la ventana principal.
 */
interface ListPatch {
  /** Orden completo (solo si se añade, quita o reordena) */
  order?: string[];
  /** Tiras nuevas, enteras */
  added?: Record<string, unknown>;
  /** Campos cambiados de cada tira */
  fields?: Record<string, Record<string, unknown>>;
}
export interface SettingsPatch {
  set: Record<string, unknown>;
  lists: Record<string, ListPatch>;
}
type Item = { id: string } & Record<string, unknown>;
const LISTS = ["mixerChannels", "mixerBuses"];
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
/** JSON no lleva `undefined`: lo borrado viaja como null aparte. */
const GONE = "\u0000gone";

function diffObj(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!same(a[k], b[k])) out[k] = b[k] === undefined ? GONE : b[k];
  return out;
}
function applyObj<T extends object>(cur: T, p: Record<string, unknown>): T {
  const out = { ...cur } as Record<string, unknown>;
  for (const [k, v] of Object.entries(p)) {
    if (v === GONE) delete out[k];
    else out[k] = v;
  }
  return out as T;
}

export function diffSettings(prev: Settings, next: Settings): SettingsPatch {
  const set = diffObj(prev as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>);
  const lists: Record<string, ListPatch> = {};
  for (const name of LISTS) {
    if (!(name in set)) continue;
    delete set[name];
    const a = ((prev as unknown as Record<string, unknown>)[name] ?? []) as Item[];
    const b = ((next as unknown as Record<string, unknown>)[name] ?? []) as Item[];
    const p: ListPatch = {};
    if (!same(a.map((x) => x.id), b.map((x) => x.id))) p.order = b.map((x) => x.id);
    for (const x of b) {
      const old = a.find((y) => y.id === x.id);
      if (!old) (p.added ??= {})[x.id] = x;
      else if (!same(old, x)) (p.fields ??= {})[x.id] = diffObj(old, x);
    }
    lists[name] = p;
  }
  return { set, lists };
}

export function applyPatch(cur: Settings, p: SettingsPatch): Settings {
  const out = applyObj(cur, p.set) as unknown as Record<string, unknown>;
  for (const [name, l] of Object.entries(p.lists)) {
    if (!LISTS.includes(name)) continue;
    let list = (out[name] ?? []) as Item[];
    list = list.map((x) => (l.fields?.[x.id] ? applyObj(x, l.fields[x.id]) : x));
    if (l.order) list = l.order.flatMap((id) => list.find((x) => x.id === id) ?? (l.added?.[id] as Item | undefined) ?? []);
    out[name] = list;
  }
  return out as unknown as Settings;
}
