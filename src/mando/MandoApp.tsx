import { useEffect, useRef, useState } from "react";
import { MixerWindow } from "../MixerWindow";
import { callMain } from "../bridge";
import { applyAppearance } from "../appearance";
import type { Settings } from "../types";
import { connect, login, onConnection, token } from "./transport";
import { MandoLive } from "./Live";
import { MandoTabsCtx } from "../platform";

type Conn = "connecting" | "on" | "off";

/** Mando para el iPad: entra con el PIN de Studio y muestra su consola. */
export function MandoApp() {
  const [authed, setAuthed] = useState(() => !!token());
  const [conn, setConn] = useState<Conn>("connecting");
  const [brand, setBrand] = useState("OmniCaster Studio");
  const [tab, setTab] = useState<"live" | "mixer">(() => (localStorage.getItem("omnicaster.mando.tab") === "mixer" ? "mixer" : "live"));
  useEffect(() => {
    localStorage.setItem("omnicaster.mando.tab", tab);
  }, [tab]);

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

  if (!authed) return <Login brand={brand} onDone={() => setAuthed(true)} />;
  const tabsNode = (
    <div className="mando-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "live"} className={tab === "live" ? "on" : ""} onClick={() => setTab("live")}>
          Directo
        </button>
        <button type="button" role="tab" aria-selected={tab === "mixer"} className={tab === "mixer" ? "on" : ""} onClick={() => setTab("mixer")}>
          Consola
        </button>
      </div>
  );
  return (
    <MandoTabsCtx.Provider value={tabsNode}>
    <div className="mando">
      {conn !== "on" && <div className="mando-conn">{conn === "off" ? "Sin conexión con Studio: reintentando…" : "Conectando con Studio…"}</div>}
      <div className="mando-pane" hidden={tab !== "live"}>
        <MandoLive onOpenMixer={() => setTab("mixer")} />
      </div>
      {/* La consola sigue montada: la escucha no se corta al cambiar de pestaña. */}
      <div className="mando-pane" hidden={tab !== "mixer"}>
        <MixerWindow />
      </div>
    </div>
    </MandoTabsCtx.Provider>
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
