import { useState, type ReactNode } from "react";

const KEY = "settings-advanced";
const read = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
};

/**
 * Lo que casi nunca hace falta tocar, plegado al final del apartado. Recuerda si estaba abierto.
 * `changed`: hay algo distinto de como viene de serie; se avisa para que no quede escondido.
 */
export function Advanced({ id, changed = false, title = "Configuración avanzada", children }: { id: string; changed?: boolean; title?: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => read().includes(id));
  return (
    <details
      className="adv"
      open={open}
      onToggle={(e) => {
        const now = e.currentTarget.open;
        if (now === open) return;
        setOpen(now);
        try {
          localStorage.setItem(KEY, JSON.stringify([...read().filter((x) => x !== id), ...(now ? [id] : [])]));
        } catch {
          /* sin almacenamiento: solo no se recuerda */
        }
      }}
    >
      <summary>
        {title}
        {changed && <em title="Aquí dentro hay ajustes distintos de como vienen de serie">Con cambios tuyos</em>}
      </summary>
      <div className="adv-body">{children}</div>
    </details>
  );
}
