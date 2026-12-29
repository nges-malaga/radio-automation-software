import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface UrlImported {
  /** Id de la canción en la biblioteca */
  id: string;
  path: string;
  sha256: string;
  /** Ya estaba (mismo archivo o mismo ISRC) */
  duplicate: boolean;
}

/**
 * Trae a la biblioteca el audio de un enlace. Lo baja el motor (así vale
 * cualquier servidor, sin CORS), que también lo comprueba y busca duplicados.
 * `onProgress`: 0..1, o null si no se sabe cuánto ocupa.
 */
export async function importFromUrl(
  url: string,
  onProgress: (fraction: number | null) => void,
  /** Da de alta el archivo, refresca la biblioteca y devuelve el id */
  catalogue: (path: string) => Promise<string>,
): Promise<UrlImported> {
  const job = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  onProgress(null);
  const off = await listen<{ job: string; fraction: number }>("url://progress", (e) => {
    if (e.payload.job === job) onProgress(e.payload.fraction);
  });
  try {
    const r = await invoke<{ path: string; duplicateOf: string; sha256: string }>("url_download", { job, url: url.trim() });
    const id = r.duplicateOf || (await catalogue(r.path));
    return { id, path: r.path, sha256: r.sha256, duplicate: !!r.duplicateOf };
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  } finally {
    off();
  }
}
