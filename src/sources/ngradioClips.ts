import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { fold } from "../fold";
import { base, getRows } from "./ngradioCatalog";
import type { Source, SourceItem } from "./types";

/** Fila de `GET /clips`. */
export interface CatalogClip {
  id: number | string;
  isrc?: string | null;
  artist: string;
  title: string;
  album?: string | null;
  cover?: string | null;
  r2_key?: string | null;
  size?: number | null;
  sha256: string;
  /** Milisegundos */
  duration: number;
  added_at?: string | number | null;
}

export interface ClipItem extends SourceItem {
  clip: CatalogClip;
}

/**
 * Videoclips que ya están en el bucket. Se bajan a la subcarpeta `video/` de la
 * carpeta de música. Solo se dan de alta si se ha elegido una lista; si no, no
 * entran ni en la biblioteca ni en la programación.
 */
export const ngradioClips: Source<ClipItem, CatalogClip & { path: string }> = {
  id: "ngradio-clips",
  label: "Vídeos del catálogo",
  ready: (c) => /^https?:\/\/[^/]/.test(base(c)),

  // El servidor da la lista entera: lo escrito en el buscador se filtra aquí.
  async search(q, { config }, signal) {
    const rows = await getRows<CatalogClip>(config, "/clips", signal);
    const words = fold(q).split(/\s+/).filter(Boolean);
    return rows
      .filter((c) => {
        const text = fold(`${c.artist ?? ""} ${c.title ?? ""} ${c.album ?? ""}`);
        return words.every((w) => text.includes(w));
      })
      .map((c) => ({
        id: String(c.id),
        artist: c.artist ?? "",
        title: c.title ?? "",
        album: c.album ?? "",
        duration: Math.round((c.duration || 0) / 1000),
        cover: c.cover ?? "",
        quality: "mp4",
        inLibrary: false,
        clip: c,
      }));
  },

  async import(item, onProgress, { config, catalogue, toList }) {
    const c = item.clip;
    const job = `clip-${item.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    onProgress({ fase: "en cola", progreso: 0 });
    const off = await listen<{ job: string; fraction: number }>("catalog://progress", (e) => {
      if (e.payload.job === job) onProgress({ fase: "trabajando", progreso: e.payload.fraction });
    });
    try {
      // El motor comprueba el sha256 de lo que escribe: si no coincide, lo
      // borra y da error; si el mismo archivo ya estaba, no lo duplica.
      const r = await invoke<{ path: string; existed: boolean }>("clip_download", {
        job,
        url: `${base(config)}/clips/${encodeURIComponent(item.id)}/file`,
        token: config.token.trim(),
        fallback: `${c.artist} - ${c.title}.mp4`,
        sha256: c.sha256 ?? "",
        size: c.size ?? 0,
      });
      if (toList) await catalogue(r.path);
      onProgress({ fase: "listo", progreso: 1, yaEstaba: r.existed });
      return { ...c, path: r.path };
    } catch (e) {
      onProgress({ fase: "error", progreso: 0 });
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      off();
    }
  },
};
