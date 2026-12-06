// Mando (iPad): habla con OmniCaster Studio por su servidor de la red del
// estudio. Studio pasa aquí los eventos de su ventana principal y del motor
// (/api/bus) y recibe las llamadas al puente (/api/emit), igual que las
// ventanas de herramientas (consola, ajustes…).

const TOKEN_KEY = "omnicaster.mando.token";

export function token(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setToken(t: string) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* sin almacenamiento */
  }
}

export async function login(pin: string): Promise<void> {
  const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }) });
  const j = (await r.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!r.ok || !j.token) throw new Error(j.error || "No se pudo entrar");
  setToken(j.token);
}

type Cb = (payload: unknown) => void;
const handlers = new Map<string, Set<Cb>>();
let source: EventSource | null = null;
let onState: ((s: "on" | "off" | "logout") => void) | null = null;

export function onConnection(fn: (s: "on" | "off" | "logout") => void) {
  onState = fn;
}

function attach(name: string) {
  source?.addEventListener(name, (e) => {
    let payload: unknown = null;
    try {
      payload = JSON.parse((e as MessageEvent).data);
    } catch {
      return;
    }
    for (const cb of handlers.get(name) ?? []) cb(payload);
  });
}

export function connect() {
  source?.close();
  const s = new EventSource(`/api/bus?t=${encodeURIComponent(token())}`);
  source = s;
  for (const name of handlers.keys()) attach(name);
  s.addEventListener("hello", () => onState?.("on"));
  s.addEventListener("logout", () => {
    setToken("");
    s.close();
    onState?.("logout");
  });
  s.onerror = () => {
    onState?.("off");
    // Sin token válido el servidor responde 401 y EventSource no reintenta:
    // se comprueba y se vuelve a intentar.
    if (s.readyState === EventSource.CLOSED) window.setTimeout(() => source === s && connect(), 2000);
  };
}

export function subscribe(name: string, cb: Cb): () => void {
  let set = handlers.get(name);
  if (!set) {
    set = new Set();
    handlers.set(name, set);
    attach(name);
  }
  set.add(cb);
  return () => set!.delete(cb);
}

export async function send(event: string, payload: unknown): Promise<void> {
  const r = await fetch(`/api/emit?t=${encodeURIComponent(token())}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event, payload }),
  });
  if (r.status === 401) {
    setToken("");
    onState?.("logout");
  }
}
