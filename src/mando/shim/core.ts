// Sustituto de @tauri-apps/api/core en el mando: las órdenes al núcleo las
// hace la ventana principal de Studio (solo las de la lista que admite).
import { callMain } from "../../bridge";

export function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return callMain<T>("remoteInvoke", cmd, args ?? {});
}

/** Archivos de Studio: en el mando solo se ven las imágenes (portadas). */
export function convertFileSrc(path: string): string {
  if (!path || /^(https?:|data:|blob:|\/api\/)/.test(path)) return path;
  let t = "";
  try {
    t = localStorage.getItem("omnicaster.mando.token") ?? "";
  } catch {
    /* sin almacenamiento */
  }
  return `/api/img?t=${encodeURIComponent(t)}&f=${encodeURIComponent(path)}`;
}

export function isTauri(): boolean {
  return false;
}
