import { useEffect, useRef, useState, type ReactNode } from "react";

const KEY = "omnicaster.sidepanel";
const MIN = 260;
const MAX = 620;
interface Saved {
  open: boolean;
  width: number;
  folded: string[];
}
const load = (): Saved => {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    return { open: j?.open ?? true, width: Math.min(MAX, Math.max(MIN, Number(j?.width) || 330)), folded: Array.isArray(j?.folded) ? j.folded : [] };
  } catch {
    return { open: true, width: 330, folded: [] };
  }
};

export interface SideSection {
  id: string;
  title: string;
  /** Se enciende un punto: hay algo en marcha */
  live?: boolean;
  tools?: ReactNode;
  content: ReactNode;
}

/**
 * Panel lateral derecho del panel principal: se contrae a una tira y cada
 * sección se pliega por separado. `reveal` abre el panel por esa sección.
 */
export function SidePanel({ sections, reveal }: { sections: SideSection[]; reveal?: { id: string; n: number } }) {
  const [st, setSt] = useState<Saved>(load);
  const drag = useRef<{ x: number; w: number } | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(st));
    } catch {
      /* sin almacenamiento */
    }
  }, [st]);
  const show = (id: string) => setSt((s) => ({ ...s, open: true, folded: s.folded.filter((x) => x !== id) }));
  useEffect(() => {
    if (reveal?.n) show(reveal.id);
  }, [reveal?.id, reveal?.n]);

  if (!st.open)
    return (
      <aside className="side side-closed" aria-label="Panel lateral contraído">
        <button type="button" className="side-arrow" aria-expanded={false} title="Abrir el panel lateral" aria-label="Abrir el panel lateral" onClick={() => setSt((s) => ({ ...s, open: true }))}>
          ‹
        </button>
        {sections.map((x) => (
          <button key={x.id} type="button" className="side-tab" title={`Abrir ${x.title}`} onClick={() => show(x.id)}>
            {x.live && <span className="side-live" />}
            <span>{x.title}</span>
          </button>
        ))}
      </aside>
    );
  return (
    <aside className="side" style={{ width: st.width }} aria-label="Panel lateral">
      <div
        className="side-grip"
        role="separator"
        aria-orientation="vertical"
        aria-label="Ancho del panel lateral"
        tabIndex={0}
        title="Arrastra para cambiar el ancho"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, w: st.width };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d) setSt((s) => ({ ...s, width: Math.min(MAX, Math.max(MIN, d.w + d.x - e.clientX)) }));
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={(e) => {
          const by = e.key === "ArrowLeft" ? 20 : e.key === "ArrowRight" ? -20 : 0;
          if (by) setSt((s) => ({ ...s, width: Math.min(MAX, Math.max(MIN, s.width + by)) }));
        }}
      />
      {sections.map((x, i) => {
        const folded = st.folded.includes(x.id);
        return (
          <section key={x.id} className={`side-sec ${folded ? "folded" : ""}`} data-side={x.id}>
            <div className="side-head">
              <button
                type="button"
                className="side-title"
                aria-expanded={!folded}
                title={folded ? `Desplegar ${x.title}` : `Plegar ${x.title}`}
                onClick={() => setSt((s) => ({ ...s, folded: folded ? s.folded.filter((y) => y !== x.id) : [...s.folded, x.id] }))}
              >
                <span aria-hidden="true">{folded ? "▸" : "▾"}</span> {x.title}
                {x.live && <span className="side-live" />}
              </button>
              {!folded && x.tools}
              {i === 0 && (
                <button type="button" className="side-arrow" aria-expanded title="Contraer el panel lateral" aria-label="Contraer el panel lateral" onClick={() => setSt((s) => ({ ...s, open: false }))}>
                  ›
                </button>
              )}
            </div>
            {!folded && <div className="side-body">{x.content}</div>}
          </section>
        );
      })}
    </aside>
  );
}
