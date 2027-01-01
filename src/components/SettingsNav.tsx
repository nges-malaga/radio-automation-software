import { useEffect, useMemo, useRef, useState } from "react";
import { IS_LINUX } from "../api";
import { fold } from "../fold";
import { IconSearch } from "../icons";
import { NAV_GROUPS, navItemOf, searchSettings, type SettingHit, type SettingsTab } from "../settingsNav";

/** Menú de Ajustes con buscador: al escribir, la lista de apartados deja sitio a los resultados. */
export function SettingsNav({ tab, onTab, onHit }: { tab: SettingsTab; onTab: (t: SettingsTab) => void; onHit: (h: SettingHit) => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const hits = useMemo(() => searchSettings(q, IS_LINUX), [q]);
  const here = navItemOf(tab);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "f") return;
      // Con Ajustes oculto (panel dentro de la principal) no se toca el teclado de nadie.
      if (!input.current?.offsetParent) return;
      e.preventDefault();
      input.current.focus();
      input.current.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <>
      <div className="set-search">
        <IconSearch size={16} />
        <input
          ref={input}
          type="search"
          value={q}
          placeholder="Buscar un ajuste"
          aria-label="Buscar un ajuste"
          title="También con Ctrl+F"
          spellCheck={false}
          onChange={(e) => {
            setQ(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && q) {
              e.stopPropagation();
              setQ("");
            } else if (e.key === "Enter" && hits[at]) onHit(hits[at]);
            else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setAt((i) => Math.max(0, Math.min(hits.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
            }
          }}
        />
      </div>
      {q.trim() ? (
        <div className="set-hits">
          {hits.length === 0 && <p className="set-none">Nada con «{q.trim()}». Prueba con otra palabra.</p>}
          {hits.map((h, i) => (
            <button key={`${h.tab}|${h.label}`} type="button" className={`settings-nav-btn ${i === at ? "on" : ""}`} onClick={() => { setAt(i); onHit(h); }}>
              {h.label || h.path}
              <span>{h.label ? h.path : "Apartado"}</span>
            </button>
          ))}
        </div>
      ) : (
        NAV_GROUPS.map((g) => (
          <div key={g.title} className="settings-nav-group">
            <div className="settings-nav-title">{g.title}</div>
            {g.items.map((it) => (
              <button key={it.label} type="button" className={`settings-nav-btn ${it === here ? "settings-nav-on" : ""}`} onClick={() => it !== here && onTab(it.tabs[0].id)} title={it.sub}>
                {it.label}
              </button>
            ))}
          </div>
        ))
      )}
    </>
  );
}

/** Lleva hasta un ajuste por su nombre, desplegando lo que lo tape. `false` si ahora no está en la página. */
export function findSetting(root: HTMLElement, label: string): boolean {
  const want = fold(label).replace(/\s+/g, " ").trim();
  const all = [...root.querySelectorAll<HTMLElement>("legend, h4, summary, label, .field-label, .talk-sub, .talk-url-label, .field > span")];
  const text = (e: HTMLElement) => fold(e.textContent ?? "").replace(/\s+/g, " ").trim();
  const found = all.filter((e) => text(e).startsWith(want));
  // El más ajustado: el propio texto antes que una caja que empieza por él
  const el = found.sort((a, b) => text(a).length - text(b).length)[0];
  if (!el) return false;
  for (let d = el.closest("details"); d; d = d.parentElement?.closest("details") ?? null) d.open = true;
  const box = el.closest<HTMLElement>("label") ?? el;
  window.setTimeout(() => {
    box.scrollIntoView({ block: "center" });
    box.classList.remove("set-found");
    void box.offsetWidth;
    box.classList.add("set-found");
    window.setTimeout(() => box.classList.remove("set-found"), 2500);
  }, 30);
  return true;
}
