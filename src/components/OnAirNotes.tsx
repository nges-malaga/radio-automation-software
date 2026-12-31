import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { NOTE_HOLD_MS, NOTE_MS } from "../prompter";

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
 * Notas para que el locutor comente la canción, en el centro del monitor. Con
 * los micros cerrados van pasando; al abrirlos se queda la que se estaba
 * leyendo 15 segundos, aunque la canción acabe, y se quita.
 */
export function OnAirNotes({ id, next, title, onAir, show }: { id: string; next: string; title: string; onAir: boolean; show: boolean }) {
  const [set, setSet] = useState<{ id: string; title: string; notas: Apunte[] }>({ id: "", title: "", notas: [] });
  const [i, setI] = useState(0);
  const [visible, setVisible] = useState(!onAir);
  const titleRef = useRef(title);
  titleRef.current = title;

  // Al aire no se cambia de canción: se comenta la que se estaba leyendo.
  useEffect(() => {
    if (!show || onAir || !id) return;
    let alive = true;
    // Mientras llegan, no se dejan las de la canción anterior.
    setSet((s) => (s.id === id ? s : { id, title: titleRef.current, notas: [] }));
    void pide(id).then((notas) => {
      if (!alive) return;
      setSet({ id, title: titleRef.current, notas });
      setI(0);
    });
    return () => {
      alive = false;
    };
  }, [id, show, onAir]);
  useEffect(() => {
    if (!show || !next) return;
    const t = window.setTimeout(() => void pide(next), 8000);
    return () => window.clearTimeout(t);
  }, [next, show]);

  useEffect(() => {
    if (!onAir) return setVisible(true);
    const t = window.setTimeout(() => setVisible(false), NOTE_HOLD_MS);
    return () => window.clearTimeout(t);
  }, [onAir]);

  const n = set.notas.length;
  useEffect(() => {
    if (onAir || n < 2) return;
    const t = window.setInterval(() => setI((x) => (x + 1) % n), NOTE_MS);
    return () => window.clearInterval(t);
  }, [onAir, n, set.id]);

  const nota = set.notas[i % Math.max(1, n)];
  if (!show || !visible || !nota) return null;
  return (
    <div className={`pro-note ${onAir ? "pro-note-hold" : ""}`}>
      <small>
        {nota.tipo === "artista" ? "Sobre el artista" : "Sobre la canción"} · {set.title}
      </small>
      <p key={`${set.id}|${i}`}>{nota.texto}</p>
      <footer>
        <span>{n > 1 && set.notas.map((_, k) => <i key={k} className={k === i % n ? "on" : ""} />)}</span>
        {nota.fuente && <em>{nota.fuente}</em>}
      </footer>
      {onAir && <b className="pro-note-bar" />}
    </div>
  );
}
