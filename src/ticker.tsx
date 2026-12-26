import { useEffect, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { DeckZone } from "./components/DeckZone";
import { LiveBar } from "./components/LiveBar";
import { PlayerBar } from "./components/PlayerBar";

/**
 * Relojes de la pantalla (canción, cue, grabación). Antes eran estado del panel
 * principal: cada segundo se recalculaba el panel entero para mover una barra.
 * Aquí solo se entera quien enseña el dato, y solo si lo que enseña cambia.
 */
export interface Ticker<T> {
  get(): T;
  set(v: T): void;
  subscribe(fn: () => void): () => void;
}

export function createTicker<T>(initial: T): Ticker<T> {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(v) {
      if (Object.is(v, value)) return;
      value = v;
      for (const fn of [...subs]) fn();
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

/** Lo que devuelve `select` tiene que ser un valor simple o la misma referencia mientras no cambie. */
export function useTicker<T, R>(t: Ticker<T>, select: (v: T) => R): R {
  return useSyncExternalStore(t.subscribe, () => select(t.get()));
}

export interface Pos {
  cur: number;
  total: number;
}
/** Segundo de la canción que suena (sin decimales) */
export const posTicker = createTicker<Pos>({ cur: 0, total: 0 });
/** Segundo del archivo que suena en el cue */
export const cueTicker = createTicker(0);
/** Segundos grabados del directo */
export const recTicker = createTicker(0);

/**
 * Hora a la que acaba la canción (ms). Mientras suena no se mueve; en pausa se
 * va retrasando. Se avisa al cambiar más de 8 s, que es lo que mueve las horas
 * previstas de la lista.
 */
export function useEndsAt(): number {
  const last = useRef(0);
  return useTicker(posTicker, (p) => {
    const at = Date.now() + Math.max(0, p.total - p.cur) * 1000;
    if (Math.abs(at - last.current) > 8000) last.current = at;
    return last.current;
  });
}

type Live = { startedAt: number; endsAt: number } | null;

export function DeckZoneLive({ live, ...rest }: Omit<ComponentProps<typeof DeckZone>, "current" | "total"> & { live: Live }) {
  const pos = useTicker(posTicker, (p) => p);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [live]);
  return (
    <DeckZone
      {...rest}
      current={live ? Math.max(0, (now - live.startedAt) / 1000) : pos.cur}
      total={live ? (live.endsAt - live.startedAt) / 1000 : pos.total}
    />
  );
}

export function LiveBarLive({ recording, ...rest }: Omit<ComponentProps<typeof LiveBar>, "recSecs"> & { recording: boolean }) {
  const secs = useTicker(recTicker, (v) => v);
  return <LiveBar {...rest} recSecs={recording ? secs : null} />;
}

type BarProps = ComponentProps<typeof PlayerBar>;
type CuePreview = Omit<NonNullable<BarProps["preview"]>, "pos"> | null;

export function PlayerBarLive({ preview, ...rest }: Omit<BarProps, "preview"> & { preview: CuePreview }) {
  const pos = useTicker(cueTicker, (v) => (preview ? v : 0));
  return <PlayerBar {...rest} preview={preview ? { ...preview, pos } : null} />;
}
