import { useCallback, useState } from "react";
import type { Block } from "../types";

const KEY = "omnicaster.import.block";

/** Lista elegida para lo que se importa: la recuerda y, si se borra, vuelve a «Solo biblioteca». */
export function useImportTarget(blocks: Block[]): [Block | null, (id: string) => void] {
  const [id, setId] = useState(() => {
    try {
      return localStorage.getItem(KEY) ?? "";
    } catch {
      return "";
    }
  });
  const set = useCallback((v: string) => {
    setId(v);
    try {
      localStorage.setItem(KEY, v);
    } catch {
      /* sin almacenamiento */
    }
  }, []);
  return [blocks.find((b) => b.id === id) ?? null, set];
}

export function ImportTarget({ blocks, value, onChange }: { blocks: Block[]; value: Block | null; onChange: (id: string) => void }) {
  return (
    <label className="src-target">
      Importar en
      <select value={value?.id ?? ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">Solo biblioteca</option>
        {blocks.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </select>
    </label>
  );
}
