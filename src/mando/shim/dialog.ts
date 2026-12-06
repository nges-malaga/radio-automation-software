// Sustituto de @tauri-apps/plugin-dialog en el mando: los avisos del navegador.
export async function ask(message: string, _opts?: unknown): Promise<boolean> {
  return window.confirm(message);
}
export async function confirm(message: string, _opts?: unknown): Promise<boolean> {
  return window.confirm(message);
}
export async function message(msg: string, _opts?: unknown): Promise<void> {
  window.alert(msg);
}
export async function open(_opts?: unknown): Promise<string | null> {
  return null;
}
export async function save(_opts?: unknown): Promise<null> {
  return null;
}
