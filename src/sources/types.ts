import type { Track } from "../types";

/** Resultado de una fuente, listo para la lista. */
export interface SourceItem {
  id: string;
  artist: string;
  title: string;
  album: string;
  /** Segundos */
  duration: number;
  cover: string;
  quality: "flac" | "mp3" | "mp4";
  /** Ya está en la biblioteca de Studio */
  inLibrary: boolean;
  /** Cuál es, si está */
  trackId?: string;
}

export interface SourceProgress {
  fase: "en cola" | "trabajando" | "listo" | "error";
  /** 0..1 */
  progreso: number;
  /** El mismo archivo ya estaba: no se ha duplicado */
  yaEstaba?: boolean;
}

export interface SourceConfig {
  url: string;
  token: string;
}

/** Lo que la fuente necesita de Studio. */
export interface SourceContext {
  config: SourceConfig;
  /** Biblioteca de Studio, para saber qué está ya */
  tracks: Track[];
  /** Da de alta en el catálogo un archivo que ya está en la carpeta de música y refresca las listas. */
  catalogue: (path: string) => Promise<void>;
  /** Hay una lista elegida: `catalogue` lo mete en ella */
  toList?: boolean;
}

export interface Source<I extends SourceItem = SourceItem, F = unknown> {
  id: string;
  label: string;
  /** Sus vídeos, que van aparte de la música */
  videos?: Source<SourceItem>;
  /** ¿Se enseña en el selector? */
  ready: (config: SourceConfig) => boolean;
  search: (q: string, ctx: SourceContext, signal?: AbortSignal) => Promise<I[]>;
  /** Trae el archivo a la biblioteca y devuelve su ficha. */
  import: (item: I, onProgress: (p: SourceProgress) => void, ctx: SourceContext) => Promise<F>;
}
