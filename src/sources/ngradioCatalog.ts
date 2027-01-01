import type { SourceConfig } from "./types";

/** Lo común a la música y los vídeos del catálogo propio: solo lectura. */
export const base = (c: SourceConfig) => c.url.trim().replace(/\/+$/, "");

function reason(status: number): string {
  if (status === 401 || status === 403) return "El catálogo no acepta el token: revísalo en Ajustes › Nube";
  if (status === 404 || status === 410) return "El catálogo no tiene esa lista";
  return `El catálogo ha respondido con un error (${status})`;
}

/** GET de una lista del catálogo. */
export async function getRows<T>(config: SourceConfig, path: string, signal?: AbortSignal): Promise<T[]> {
  const token = config.token.trim();
  let res: Response;
  try {
    res = await fetch(`${base(config)}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error("No se puede conectar con el catálogo");
  }
  if (!res.ok) throw new Error(reason(res.status));
  const rows = (await res.json()) as T[];
  if (!Array.isArray(rows)) throw new Error("El catálogo ha respondido algo que no es una lista");
  return rows;
}
