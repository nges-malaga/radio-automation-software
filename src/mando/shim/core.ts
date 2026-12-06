// Sustituto de @tauri-apps/api/core en el mando: las órdenes al núcleo las
// hace la ventana principal de Studio (solo las de la lista que admite).
import { callMain } from "../../bridge";

export function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return callMain<T>("remoteInvoke", cmd, args ?? {});
}

export function convertFileSrc(path: string): string {
  return path;
}

export function isTauri(): boolean {
  return false;
}
