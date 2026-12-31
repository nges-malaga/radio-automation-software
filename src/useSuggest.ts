import { useCallback, useEffect, useRef, useState } from "react";
import { aiSuggestLive, type AiPick } from "./api";

const EVERY_MS = 40_000;
/** Canciones a la vista; las demás esperan a que se descarte alguna */
export const SHOWN = 3;

interface Opts {
  /** Directo en marcha: se buscan solas */
  live: boolean;
  auto: boolean;
  talking: boolean;
  ccUrl: () => string;
  /** Lo que suena, lo que viene y lo emitido hace poco */
  recent: () => string[];
}

/**
 * Sugerencias para la playlist del directo según lo que se está hablando.
 * Ninguna entra en la lista si no se pulsa; lo descartado no vuelve a salir en
 * este directo.
 */
export function useSuggest({ live, auto, talking, ccUrl, recent }: Opts) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picks, setPicks] = useState<AiPick[]>([]);
  const [note, setNote] = useState("");
  const gone = useRef(new Set<string>());
  const last = useRef("");
  const running = useRef(false);
  const talk = useRef<[number, number][]>([]);
  const opts = useRef({ ccUrl, recent });
  opts.current = { ccUrl, recent };

  // Ratos con los micros abiertos: solo cuenta lo que se dice en ellos.
  useEffect(() => {
    if (!talking) return;
    const from = Date.now();
    const row: [number, number] = [from, Infinity];
    talk.current = [...talk.current.slice(-39), row];
    return () => {
      row[1] = Date.now();
    };
  }, [talking]);

  const look = useCallback(async (asked: boolean) => {
    if (running.current) return;
    running.current = true;
    if (asked) {
      setOpen(true);
      setBusy(true);
      setNote("");
    }
    try {
      const now = Date.now();
      const r = await aiSuggestLive({
        ccUrl: opts.current.ccUrl(),
        talk: talk.current.filter(([, b]) => b > now - 15 * 60_000).map(([a, b]) => [a, Math.min(b, now + 10_000)]),
        exclude: [...new Set([...gone.current, ...opts.current.recent()])],
        // A petición se mira más atrás, por si hace rato que nadie habla
        secs: asked ? 840 : 300,
        last: asked ? "" : last.current,
      });
      if (r.same && !asked) return;
      last.current = r.heard;
      if (r.picks.length) {
        // Las que ya se están viendo no se mueven del sitio: lo nuevo entra detrás.
        setPicks((cur) => {
          const keep = asked ? [] : cur.slice(0, SHOWN);
          const had = new Set(keep.map((p) => p.id));
          return [...keep, ...r.picks.filter((p) => !had.has(p.id) && !gone.current.has(p.id))];
        });
        setNote("");
        if (!asked) setOpen(true);
      } else if (asked) {
        setPicks([]);
        setNote(r.heard ? "No encuentro canciones que encajen con lo que habéis dicho." : "Aún no me llega nada de lo que habláis. Con el directo en marcha tarda medio minuto.");
      }
    } catch (e) {
      if (asked) setNote(e instanceof Error ? e.message : String(e));
    } finally {
      running.current = false;
      if (asked) setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!live) return;
    // Directo nuevo: se empieza de cero.
    gone.current.clear();
    last.current = "";
    talk.current = talk.current.filter(([, b]) => b === Infinity);
    setPicks([]);
  }, [live]);
  useEffect(() => {
    if (!live || !auto) return;
    const t = window.setInterval(() => void look(false), EVERY_MS);
    return () => window.clearInterval(t);
  }, [live, auto, look]);

  const drop = useCallback((id: string) => {
    gone.current.add(id);
    setPicks((cur) => cur.filter((p) => p.id !== id));
  }, []);
  return { open, setOpen, busy, picks, note, look, drop };
}
