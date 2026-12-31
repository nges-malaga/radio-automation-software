import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { NOTE_HOLD_MS, noteMs } from "../prompter";

interface Apunte {
  tipo: "cancion" | "artista";
  texto: string;
  fuente: string;
}
interface Apuntes {
  notas: Apunte[];
  pendiente: boolean;
}

/** Las de una canción; si faltan, la nube las prepara (una sola petición por canción a la vez). */
const enCurso = new Map<string, Promise<Apunte[]>>();
function pide(id: string): Promise<Apunte[]> {
  const ya = enCurso.get(id);
  if (ya) return ya;
  const p = (async () => {
    const a = await invoke<Apuntes | null>("cloud_apuntes", { id, prepara: false });
    if (!a?.pendiente) return a?.notas ?? [];
    return (await invoke<Apuntes | null>("cloud_apuntes", { id, prepara: true }))?.notas ?? a.notas;
  })()
    .catch(() => [] as Apunte[])
    .finally(() => window.setTimeout(() => enCurso.delete(id), 60_000));
  enCurso.set(id, p);
  return p;
}

/**
 * Notas para que el locutor comente la canción, en el centro del monitor. Van
 * pasando mientras suena. Al terminar la canción se queda fija la que se estaba
 * leyendo 15 segundos, aunque ya suene otra; y al abrir los micros, 15 segundos
 * desde ese momento. Después se quita (al aire) o pasa a la canción nueva.
 */
export function OnAirNotes({ id, next, title, onAir, show }: { id: string; next: string; title: string; onAir: boolean; show: boolean }) {
  const [set, setSet] = useState<{ id: string; title: string; notas: Apunte[] }>({ id: "", title: "", notas: [] });
  const [i, setI] = useState(0);
  /** 0 = no está fija; si no, el número de esta espera (reinicia la cuenta y la barra) */
  const [hold, setHold] = useState(0);
  const seq = useRef(0);
  const titleRef = useRef(title);
  titleRef.current = title;

  // (antes de pintar: que la nota no parpadee al cambiar de canción)
  const n = set.notas.length;
  useLayoutEffect(() => {
    if (onAir) setHold(++seq.current);
  }, [onAir]);
  useLayoutEffect(() => {
    if (!onAir && n > 0 && set.id !== id) setHold((h) => h || ++seq.current);
    // Solo cuando cambia la canción.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => {
    if (!hold) return;
    const t = window.setTimeout(() => setHold(0), NOTE_HOLD_MS);
    return () => window.clearTimeout(t);
  }, [hold]);

  useEffect(() => {
    if (!show || onAir || hold || !id) return;
    let alive = true;
    void pide(id).then((notas) => {
      if (!alive) return;
      setSet({ id, title: titleRef.current, notas });
      setI(0);
    });
    return () => {
      alive = false;
    };
  }, [id, show, onAir, hold]);
  // Las de la siguiente se preparan ya; las de esta también, aunque aún no toque enseñarlas.
  useEffect(() => {
    if (!show) return;
    if (id) void pide(id);
    if (!next) return;
    const t = window.setTimeout(() => void pide(next), 3000);
    return () => window.clearTimeout(t);
  }, [id, next, show]);

  const nota = set.notas[i % Math.max(1, n)];
  useEffect(() => {
    if (onAir || hold || n < 2 || !nota) return;
    const t = window.setTimeout(() => setI((x) => (x + 1) % n), noteMs(nota.texto));
    return () => window.clearTimeout(t);
  }, [onAir, hold, n, nota]);

  if (!show || !nota || !(hold || (!onAir && set.id === id))) return null;
  return (
    <div className={`pro-note ${hold ? "pro-note-hold" : ""}`}>
      <small>
        {set.id !== id ? "Acaba de sonar" : nota.tipo === "artista" ? "Sobre el artista" : "Sobre la canción"} · {set.title}
      </small>
      <p key={`${set.id}|${i}`}>{nota.texto}</p>
      <footer>
        <span>{n > 1 && set.notas.map((_, k) => <i key={k} className={k === i % n ? "on" : ""} />)}</span>
        {nota.fuente && <em>{nota.fuente}</em>}
      </footer>
      {hold > 0 && <b key={hold} className="pro-note-bar" />}
    </div>
  );
}
