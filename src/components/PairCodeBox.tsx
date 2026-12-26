import { useEffect, useRef, useState } from "react";
import { cloudPairPoll, cloudPairStart, type CloudJoin, type PairCode } from "../cloud";

/** Unir este equipo a la nube con un código, sin pasar archivos. */
export function PairCodeBox({ onJoined }: { onJoined: (j: CloudJoin) => void }) {
  const [api, setApi] = useState("cloud.ngradio.es");
  const [pair, setPair] = useState<PairCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cb = useRef(onJoined);
  cb.current = onJoined;

  useEffect(() => {
    if (!pair) return;
    let alive = true;
    let timer = 0;
    const end = Date.now() + pair.expiresIn * 1000;
    const stop = (msg: string) => {
      setPair(null);
      setError(msg);
    };
    const look = async () => {
      try {
        const r = await cloudPairPoll(pair);
        if (!alive) return;
        if (r.state === "approved" && r.join) return cb.current(r.join);
        if (r.state === "rejected") return stop("Lo han rechazado en el panel.");
        if (r.state === "expired") return stop("El código ha caducado: pide otro.");
      } catch {
        // un corte de red: se sigue preguntando hasta que caduque
      }
      if (!alive) return;
      if (Date.now() > end) return stop("El código ha caducado: pide otro.");
      timer = window.setTimeout(() => void look(), 3000);
    };
    timer = window.setTimeout(() => void look(), 3000);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [pair]);

  const start = async () => {
    setBusy(true);
    setError("");
    try {
      setPair(await cloudPairStart(api));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (pair) {
    return (
      <div className="pair-box" role="status">
        <span className="pair-code">{pair.code}</span>
        <p>
          En el panel <b>{pair.api.replace(/^https?:\/\//, "")}</b> › Nodos › «Conectar con código», escríbelo y acéptalo.
        </p>
        <div className="pair-row">
          <span className="hint">Esperando a que lo acepten…</span>
          <button type="button" className="ghost-btn" onClick={() => setPair(null)}>Cancelar</button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="pair-form"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <label className="field-label" htmlFor="pair-api">Dirección de la nube</label>
      <div className="pair-row">
        <input id="pair-api" type="text" value={api} spellCheck={false} autoCapitalize="none" onChange={(e) => setApi(e.target.value)} />
        <button type="submit" className="btn btn-accent" disabled={busy || !api.trim()}>{busy ? "Pidiendo…" : "Conectar con código"}</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
  );
}
