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

// La ventana táctil de Studio trae la llave en la dirección: no pide el PIN.
const given = /^#t=([\w-]+)$/.exec(window.location.hash)?.[1];
if (given) {
  setToken(given);
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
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
// Las llamadas esperan a que el canal de eventos esté abierto: si no, la
// respuesta de Studio llega antes de que haya quien la oiga y se pierde.
let ready = false;
let waiters: (() => void)[] = [];
function whenReady(): Promise<void> {
  if (ready) return Promise.resolve();
  return new Promise((res) => {
    waiters.push(res);
    window.setTimeout(res, 6000);
  });
}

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
  ready = false;
  s.addEventListener("hello", () => {
    ready = true;
    const w = waiters;
    waiters = [];
    for (const f of w) f();
    onState?.("on");
  });
  s.addEventListener("logout", () => {
    setToken("");
    s.close();
    onState?.("logout");
  });
  s.onerror = () => {
    ready = false;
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
  await whenReady();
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
