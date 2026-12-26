// CD de música (quiosco): tipos y llamadas de src-tauri/src/cdrip.rs, y la ficha que se edita antes de grabar.
import { invoke } from "@tauri-apps/api/core";
import type { Track } from "./types";

export interface CdTrack { number: number; start: number; sectors: number; durationSecs: number }
export interface CdDisc { device: string; discId: string; leadout: number; tracks: CdTrack[] }
export interface CdStatus { drive: boolean; ready: boolean; disc: CdDisc | null; error: string }

export interface CdAlbum {
  source: "musicbrainz" | "deezer" | "";
  id: string;
  album: string;
  artist: string;
  year: string;
  genre: string;
  cover: string;
  disc: number;
  discs: number;
  tracks: { title: string; artist: string; isrc: string; durationSecs?: number }[];
  /** Encontrado por el identificador del propio disco */
  exact: boolean;
  diffSecs: number | null;
}

export interface CdRipState {
  running: boolean;
  album: string;
  number: number;
  index: number;
  total: number;
  fraction: number;
  done: number[];
  damaged: number[];
  failed: { number: number; error: string }[];
  cancelled: boolean;
  ids: string[];
}

export const cdStatus = () => invoke<CdStatus>("cd_status");
export const cdLookup = (disc: CdDisc) => invoke<CdAlbum[]>("cd_lookup", { disc });
export const cdSearch = (disc: CdDisc, album: string, artist: string) => invoke<CdAlbum[]>("cd_search", { disc, album, artist });
export const cdCover = (album: CdAlbum) => invoke<string>("cd_cover", { album });
export const cdRipState = () => invoke<CdRipState>("cd_rip_state");
export const cdCancel = () => invoke<void>("cd_cancel");
export const cdEject = (device: string) => invoke<void>("cd_eject", { device });
export const cdRip = (req: unknown) => invoke<void>("cd_rip", { req });

/** Ficha en edición: lo que se va a escribir en los FLAC. */
export interface CdForm {
  album: string;
  artist: string;
  year: string;
  genre: string;
  cover: string;
  disc: number;
  discs: number;
  rows: { number: number; on: boolean; title: string; artist: string; isrc: string; durationSecs: number; dup: boolean }[];
}

const norm = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\(.*?\)|\[.*?\]/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const key = (title: string, artist: string) => `${norm(title)}|${norm(artist.split(",")[0] ?? "")}`;

/** Canciones de la biblioteca por título y artista principal, para avisar de las que ya están. */
export const libraryKeys = (tracks: Track[]) => new Set(tracks.map((t) => key(t.title, t.artist)));

export const isDup = (keys: Set<string>, title: string, artist: string) => !!norm(title) && keys.has(key(title, artist));

export function formFrom(disc: CdDisc, a: CdAlbum | null, keys: Set<string>): CdForm {
  return {
    album: a?.album ?? "",
    artist: a?.artist ?? "",
    year: a?.year ?? "",
    genre: a?.genre ?? "",
    cover: a?.cover ?? "",
    disc: a?.disc ?? 1,
    discs: a?.discs ?? 1,
    rows: disc.tracks.map((t, i) => {
      const m = a?.tracks[i];
      const title = m?.title ?? "";
      const artist = m?.artist ?? "";
      const dup = isDup(keys, title, artist);
      // Las que ya están en la biblioteca salen sin marcar
      return { number: t.number, on: !dup, title, artist, isrc: m?.isrc ?? "", durationSecs: t.durationSecs, dup };
    }),
  };
}

/** Cambiar el artista del álbum lo cambia también en las pistas que llevaban ese mismo (o ninguno). */
export function withArtist(f: CdForm, artist: string): CdForm {
  return { ...f, artist, rows: f.rows.map((r) => (r.artist === f.artist || !r.artist.trim() ? { ...r, artist } : r)) };
}

/** Qué falta para poder grabar ("" = nada). */
export function missing(f: CdForm): string {
  const on = f.rows.filter((r) => r.on);
  if (on.length === 0) return "Marca al menos una pista";
  const bad = on.find((r) => !r.title.trim() || !r.artist.trim());
  return bad ? `Falta el ${bad.title.trim() ? "artista" : "título"} de la pista ${bad.number}` : "";
}

export const mmss = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
