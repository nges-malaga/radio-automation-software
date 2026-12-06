// Sustituto de @tauri-apps/api/event en el mando: los eventos llegan de
// OmniCaster Studio por la red.
import { send, subscribe } from "../transport";

export type UnlistenFn = () => void;
export type Event<T> = { event: string; payload: T; id: number };

export async function listen<T>(event: string, cb: (e: Event<T>) => void): Promise<UnlistenFn> {
  return subscribe(event, (payload) => cb({ event, payload: payload as T, id: 0 }));
}

export async function once<T>(event: string, cb: (e: Event<T>) => void): Promise<UnlistenFn> {
  const off = subscribe(event, (payload) => {
    off();
    cb({ event, payload: payload as T, id: 0 });
  });
  return off;
}

export async function emit(event: string, payload?: unknown): Promise<void> {
  // Solo las llamadas al puente salen hacia Studio; el resto se queda aquí.
  if (event === "bridge://call") await send(event, payload);
}

export async function emitTo(_target: unknown, event: string, payload?: unknown): Promise<void> {
  return emit(event, payload);
}
