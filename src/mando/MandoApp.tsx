import { useEffect, useState } from "react";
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
  const go = async () => {
    setBusy(true);
    setErr("");
    try {
      await login(pin.trim());
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mando-login">
      <img src="/logo" alt="" />
      <h1>{brand}</h1>
      <p>Escribe el PIN que aparece en Studio, en Ajustes › Control remoto.</p>
      <input
        type="password"
        inputMode="numeric"
        autoFocus
        value={pin}
        onChange={(e) => setPin(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && void go()}
        placeholder="PIN"
      />
      <button type="button" className="btn btn-accent" disabled={busy || !pin.trim()} onClick={() => void go()}>
        Entrar
      </button>
      {err && <div className="mando-err">{err}</div>}
    </div>
  );
}
