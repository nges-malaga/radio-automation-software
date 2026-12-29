import type { Source, SourceItem } from "./types";
import { ngradioImporter } from "./ngradioImporter";

/** Fuentes del selector de la biblioteca. */
export const SOURCES = [
  ngradioImporter,
] as unknown as Source<SourceItem>[];
