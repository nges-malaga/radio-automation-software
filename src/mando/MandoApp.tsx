import { useEffect, useRef, useState } from "react";
import { MixerWindow } from "../MixerWindow";
import { callMain } from "../bridge";
import { applyAppearance } from "../appearance";
import type { Settings } from "../types";
import { connect, login, onConnection, token } from "./transport";
import { MandoLive, useIsPhone } from "./Live";
import { MandoTabsCtx } from "../platform";
import { IS_TOUCH } from "./touch";
import { TouchKit } from "./TouchKit";
import { listen } from "@tauri-apps/api/event";
import { PrompterControl } from "../components/PrompterControl";
import { PROMPTER_DEFAULT, type PrompterState } from "../prompter";

type Conn = "connecting" | "on" | "off";

/** Mando para el iPad: entra con el PIN de Studio y muestra su consola. */
export function MandoApp() {
  const [authed, setAuthed] = useState(() => !!token());
  const [conn, setConn] = useState<Conn>("connecting");
  const [brand, setBrand] = useState("OmniCaster Studio");
  const [tabSaved, setTab] = useState<"live" | "playlist" | "programs" | "mixer" | "prompter" | "actions">(() => {
    const t = localStorage.getItem("omnicaster.mando.tab");
    return t === "mixer" || t === "playlist" || t === "programs" || t === "prompter" || t === "actions" ? t : "live";
  });
  const phone = useIsPhone();
  // «Programas» es una pestaña solo en el móvil; en el iPad están en la barra del directo.
  const tab = tabSaved === "programs" && !phone ? "live" : tabSaved;
  useEffect(() => {
    localStorage.setItem("omnicaster.mando.tab", tabSaved);
  }, [tabSaved]);

  useEffect(() => {
    void fetch("/api/brand")
      .then((r) => r.json())
      .then((j: { name?: string }) => j.name && setBrand(j.name))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!authed) return;
    onConnection((s) => {
      if (s === "logout") setAuthed(false);
      else setConn(s);
    });
    connect();
    // Tema y contraste como en Studio.
    void callMain<{ settings: Settings }>("getState")
      .then((st) => st?.settings && applyAppearance(st.settings))
      .catch(() => undefined);
    // Que la pantalla no se apague con la consola abierta.
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const keep = () => void nav.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => undefined);
    keep();
    const vis = () => document.visibilityState === "visible" && keep();
    document.addEventListener("visibilitychange", vis);
    return () => {
      document.removeEventListener("visibilitychange", vis);
      void lock?.release().catch(() => undefined);
    };
  }, [authed]);

  if (!authed)
    return (
      <>
        <Login brand={brand} onDone={() => setAuthed(true)} />
        {IS_TOUCH && <TouchKit />}
      </>
    );
  const tabsNode = (
    <div className="mando-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "live"} className={tab === "live" ? "on" : ""} onClick={() => setTab("live")}>
          Directo
        </button>
        <button type="button" role="tab" aria-selected={tab === "playlist"} className={tab === "playlist" ? "on" : ""} onClick={() => setTab("playlist")}>
          Playlist
        </button>
        {phone && (
          <button type="button" role="tab" aria-selected={tab === "programs"} className={tab === "programs" ? "on" : ""} onClick={() => setTab("programs")}>
            Programas
          </button>
        )}
        <button type="button" role="tab" aria-selected={tab === "actions"} className={tab === "actions" ? "on" : ""} onClick={() => setTab("actions")}>
          Acciones
        </button>
        <button type="button" role="tab" aria-selected={tab === "mixer"} className={tab === "mixer" ? "on" : ""} onClick={() => setTab("mixer")}>
          Consola
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "prompter"}
          className={tab === "prompter" ? "on" : ""}
          onClick={() => setTab("prompter")}
          title="Prompter: aviso, texto o guion en el monitor de locutorio"
        >
          Prompter
        </button>
        {IS_TOUCH ? <TouchWindowButtons /> : <FullscreenButton />}
      </div>
  );
  return (
    <MandoTabsCtx.Provider value={tabsNode}>
    <div className="mando">
      {IS_TOUCH && <TouchKit />}
      {conn !== "on" && <div className="mando-conn">{conn === "off" ? "Sin conexión con Studio: reintentando…" : "Conectando con Studio…"}</div>}
      <div className="mando-pane" hidden={tab === "mixer" || tab === "prompter"}>
        <MandoLive onOpenMixer={() => setTab("mixer")} view={tab === "programs" || tab === "actions" || tab === "playlist" ? tab : "live"} />
      </div>
      {tab === "prompter" && (
        <div className="mando-pane mando-prompter">
          {tabsNode}
          <MandoPrompter />
        </div>
      )}
      {/* La consola sigue montada: la escucha no se corta al cambiar de pestaña. */}
      <div className="mando-pane" hidden={tab !== "mixer"}>
        <MixerWindow />
      </div>
    </div>
    </MandoTabsCtx.Provider>
  );
}

/** Prompter desde el mando: el estado vive en Studio; aquí solo se manda y se ve. */
function MandoPrompter() {
  const [st, setSt] = useState<(PrompterState & { now?: number }) | null>(null);
  useEffect(() => {
    void callMain<PrompterState & { now?: number }>("prompterGet")
      .then((v) => v && setSt({ ...PROMPTER_DEFAULT, ...v }))
      .catch(() => undefined);
    const off = listen<PrompterState & { now?: number }>("prompter://state", (e) => setSt({ ...PROMPTER_DEFAULT, ...e.payload }));
    return () => void off.then((f) => f());
  }, []);
  if (!st) return <div className="mando-empty">Conectando con Studio…</div>;
  return (
    <PrompterControl
      state={st}
      act={(a) =>
        void callMain<PrompterState & { now?: number }>("prompterDo", a)
          .then((v) => v && setSt({ ...PROMPTER_DEFAULT, ...v }))
          .catch((e) => window.alert(`No se pudo mandar: ${String(e)}`))
      }
    />
  );
}

function Login({ brand, onDone }: { brand: string; onDone: () => void }) {
  const [pin, setPin] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (p = pin) => {
    if (!p || busy) return;
    setBusy(true);
    setErr("");
    try {
      await login(p);
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setPin("");
    } finally {
      setBusy(false);
    }
  };
  const press = (k: string) => {
    if (busy) return;
    setErr("");
    if (k === "del") setPin((v) => v.slice(0, -1));
    else if (k === "ok") void go();
    else setPin((v) => (v.length < 12 ? v + k : v));
  };
  // Con teclado físico también vale.
  const pressRef = useRef(press);
  pressRef.current = press;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) pressRef.current(e.key);
      else if (e.key === "Backspace") pressRef.current("del");
      else if (e.key === "Enter") pressRef.current("ok");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "del", "0", "ok"];
  return (
    <div className="mando-login">
      <img src="/logo" alt="" />
      <h1>{brand}</h1>
      <p>PIN de Studio (Ajustes › Control remoto)</p>
      <div className={`mando-pin ${err ? "mando-pin-err" : ""}`} aria-label={`PIN, ${pin.length} cifras`}>
        {pin.length === 0 ? (
          <span className="mando-pin-empty">····</span>
        ) : (
          Array.from(pin).map((_, i) => <span key={i} className="mando-pin-dot" />)
        )}
      </div>
      <div className="mando-keypad" role="group" aria-label="Teclado numérico">
        {keys.map((k) => (
          <button
            key={k}
            type="button"
            className={`mando-key ${k === "ok" ? "mando-key-ok" : ""} ${k === "del" ? "mando-key-del" : ""}`}
            disabled={busy || (k === "ok" && !pin) || (k === "del" && !pin)}
            onClick={() => press(k)}
            aria-label={k === "del" ? "Borrar" : k === "ok" ? "Entrar" : k}
          >
            {k === "del" ? "⌫" : k === "ok" ? "Entrar" : k}
          </button>
        ))}
      </div>
      {err && <div className="mando-err">{err}</div>}
    </div>
  );
}

/** Ventana táctil: pantalla completa y que el ratón de Studio no entre en ella. */
function TouchWindowButtons() {
  const [st, setSt] = useState({ full: false, wall: false });
  useEffect(() => {
    type S = { touch?: { full: boolean; wall: boolean } };
    const take = (s: S | null) => s?.touch && setSt(s.touch);
    void callMain<S>("mandoLive").then(take).catch(() => undefined);
    const off = listen<S>("mando://live", (e) => take(e.payload));
    return () => void off.then((f) => f());
  }, []);
  const send = (what: string, on: boolean) => void callMain("mandoDo", what, [on]).catch((e) => window.alert(e instanceof Error ? e.message : String(e)));
  const full = st.full ? "Salir de pantalla completa" : "Pantalla completa en este monitor";
  const wall = st.wall ? "El ratón no entra en esta pantalla: toca para dejarlo pasar" : "Que el ratón no entre en esta pantalla";
  return (
    <span className="mando-win">
      <button type="button" aria-pressed={st.full} aria-label={full} title={full} onClick={() => send("touch-full", !st.full)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={st.full ? "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" : "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"} />
        </svg>
      </button>
      {st.full && (
        <button type="button" className={st.wall ? "on" : ""} aria-pressed={st.wall} aria-label={wall} title={wall} onClick={() => send("touch-wall", !st.wall)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="7" y="3" width="10" height="18" rx="5" />
            <path d="M12 7v3" />
            <path d="M3 3l18 18" />
          </svg>
        </button>
      )}
    </span>
  );
}

type FsDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };

/** Pantalla completa. En iPad funciona; en iPhone Safari no la permite: allí
 *  lo que sirve es «Compartir › Añadir a pantalla de inicio» (se abre sin barras). */
function FullscreenButton() {
  const doc = document as FsDoc;
  const el = document.documentElement as FsEl;
  const can = !!(el.requestFullscreen || el.webkitRequestFullscreen);
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const [on, setOn] = useState(() => !!(doc.fullscreenElement || doc.webkitFullscreenElement));
  useEffect(() => {
    const f = () => setOn(!!(doc.fullscreenElement || doc.webkitFullscreenElement));
    document.addEventListener("fullscreenchange", f);
    document.addEventListener("webkitfullscreenchange", f);
    return () => {
      document.removeEventListener("fullscreenchange", f);
      document.removeEventListener("webkitfullscreenchange", f);
    };
  }, [doc]);
  // En iPhone/iPad no hace falta: allí se instala en la pantalla de inicio.
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (standalone || ios) return null;
  const toggle = async () => {
    if (!can) {
      window.alert("Este navegador no deja usar pantalla completa. Para tenerla sin barras: Compartir › «Añadir a pantalla de inicio» y abre el mando desde ese icono.");
      return;
    }
    try {
      if (on) await (doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.());
      else await (el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen?.());
    } catch {
      /* cancelado */
    }
  };
  return (
    <button type="button" className="mando-fs" onClick={() => void toggle()} aria-pressed={on} aria-label={on ? "Salir de pantalla completa" : "Pantalla completa"} title={on ? "Salir de pantalla completa" : "Pantalla completa"}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {on ? (
          <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
        ) : (
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
        )}
      </svg>
    </button>
  );
}
