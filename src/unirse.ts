import { invoke } from "@tauri-apps/api/core";
import { cloudSyncSet, type CloudJoin } from "./cloud";
import type { Settings } from "./types";

/** La configuración de otro estudio que el propietario eligió al aceptar este equipo. */
export interface ConfigDe {
  config: Partial<Settings>;
  de: string;
}
export const cloudConfigGet = () => invoke<ConfigDe | null>("cloud_config_get");
export const cloudConfigDone = () => invoke<void>("cloud_config_done").catch(() => undefined);

/** Lo de aquí con lo que llega encima (lo propio de cada equipo ya viene quitado). */
export const conConfig = (s: Settings, c: ConfigDe | null): Settings => (c ? { ...s, ...c.config } : s);

/** Biblioteca, listas, programas y eventos: al unirse, siempre (con código o con archivo). */
export const activaDatos = (j: CloudJoin, adopta: boolean) =>
  j.node.role === "receptor" ? Promise.resolve() : cloudSyncSet(true, j.node.role === "studio" ? "none" : "needed", adopta || undefined).then(() => undefined);
