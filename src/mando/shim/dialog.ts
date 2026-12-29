// Sustituto de @tauri-apps/plugin-dialog en el mando: los avisos del navegador.
import { askHere, tellHere } from "../touch";

export async function ask(message: string, _opts?: unknown): Promise<boolean> {
  return askHere(message);
}
export async function confirm(message: string, _opts?: unknown): Promise<boolean> {
  return askHere(message);
}
export async function message(msg: string, _opts?: unknown): Promise<void> {
  tellHere(msg);
}
export async function open(_opts?: unknown): Promise<string | null> {
  return null;
}
export async function save(_opts?: unknown): Promise<null> {
  return null;
}
