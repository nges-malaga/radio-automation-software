import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { NetInput, Settings } from "../types";
import { IconPlus, IconTrash } from "../icons";
import { Help } from "./Help";
import { newSrtKey } from "./StreamingTab";

type NetState = { state: string; message: string };

const STATE_TEXT: Record<string, string> = {
  waiting: "Esperando señal",
  on: "Recibiendo",
  off: "Señal cortada, reintentando",
  error: "Error",
};

function newId(): string {
  return Math.random().toString(36).slice(2, 8);
}

/** Entradas de red: otro estudio (u otra emisión) como canal de la mesa. */
export function NetInputsFields({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const list = settings.netInputs ?? [];
  const native = settings.audioEngine === "native";
  const [status, setStatus] = useState<Record<string, NetState>>({});
  useEffect(() => {
    if (!native) return;
    invoke<({ id: string } & NetState)[]>("netin_status")
      .then((l) => setStatus(Object.fromEntries(l.map((e) => [e.id, { state: e.state, message: e.message }]))))
      .catch(() => undefined);
    const off = listen<{ id: string } & NetState>("engine://netin", (e) =>
      setStatus((prev) => ({ ...prev, [e.payload.id]: { state: e.payload.state, message: e.payload.message } })),
    );
    return () => void off.then((f) => f());
  }, [native]);

  const save = (next: NetInput[]) => onChange({ ...settings, netInputs: next });
  const set = (id: string, patch: Partial<NetInput>) => save(list.map((n) => (n.id === id ? { ...n, ...patch } : n)));
  const add = () =>
    save([
      ...list,
      {
        id: newId(),
        name: `Estudio ${list.length + 1}`,
        mode: "listen",
        host: "",
        port: 9730 + list.length,
        passphrase: newSrtKey(),
        latencyMs: 500,
        url: "",
      },
    ]);

  return (
    <fieldset className="fieldset">
      <legend>Contribución remota (SRT / URL)</legend>
      <Help>
        La señal de otro estudio entra en la consola como un canal más («Red: nombre»), con su fader,
        puerta, nivelador, compresor y envíos. El otro estudio la manda con una salida SRT de Emisión
        (códec PCM sin pérdida o AAC). «Esperar llamada»: este equipo escucha en el puerto y el otro
        estudio llama a tu IP pública (abre el puerto UDP en el router). «Llamar»: este equipo llama a
        la salida SRT del otro estudio en modo escucha. «URL»: cualquier emisión de internet (Icecast,
        HLS…), con más retardo. Para hablar con ellos, mándales tu mezcla con un envío (mix-minus) por
        su propia salida SRT. Solo con el motor nativo.
      </Help>
      {!native && <p className="hint">Necesita el motor de audio nativo (Ajustes › Sonido).</p>}
      {list.map((n) => {
        const st = status[n.id];
        const keyBad = n.mode !== "url" && n.passphrase !== "" && (n.passphrase.length < 10 || n.passphrase.length > 64);
        return (
          <div key={n.id} className="fieldset" style={{ marginBottom: 8 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
              <span
                title={st?.message || STATE_TEXT[st?.state ?? ""] || "Sin datos"}
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 5,
                  flex: "none",
                  background: st?.state === "on" ? "#2ecc71" : st?.state === "error" ? "#e74c3c" : st ? "#f1c40f" : "#777",
                }}
              />
              <input type="text" value={n.name} onChange={(e) => set(n.id, { name: e.target.value })} style={{ flex: 1 }} aria-label="Nombre" />
              <button aria-label="Quitar entrada" type="button" className="btn btn-sm" onClick={() => save(list.filter((x) => x.id !== n.id))} title="Quitar entrada">
                <IconTrash />
              </button>
            </div>
            <div className="grid2">
              <label className="field">
                <span className="field-label">
              Conexión <Help>SRT Listener: este equipo espera a que el otro llame. SRT Caller: este equipo llama al otro. Uno de los dos lados tiene que ser Listener. URL: escucha una emisión de internet.</Help>
            </span>
                <select value={n.mode} onChange={(e) => set(n.id, { mode: e.target.value as NetInput["mode"] })}>
                  <option value="listen">SRT Listener</option>
                  <option value="call">SRT Caller</option>
                  <option value="url">URL (Icecast, HLS…)</option>
                </select>
              </label>
              {n.mode === "url" ? (
                <label className="field">
                  <span className="field-label">
              Dirección <Help>La dirección web de la emisión que se quiere recibir.</Help>
            </span>
                  <input type="text" spellCheck={false} placeholder="https://…" value={n.url} onChange={(e) => set(n.id, { url: e.target.value.trim() })} />
                </label>
              ) : (
                <>
                  {n.mode === "call" && (
                    <label className="field">
                      <span className="field-label">
              Host remoto <Help>La IP pública o el dominio del estudio al que se llama.</Help>
            </span>
                      <input type="text" spellCheck={false} placeholder="estudio.ejemplo.com" value={n.host} onChange={(e) => set(n.id, { host: e.target.value.trim() })} />
                    </label>
                  )}
                  <label className="field">
                    <span className="field-label">
              Puerto SRT (UDP) <Help>El mismo en los dos lados. En el que espera la llamada tiene que estar abierto en el router.</Help>
            </span>
                    <input type="number" min={1024} max={65535} value={n.port} onChange={(e) => set(n.id, { port: Number(e.target.value) || 9730 })} />
                  </label>
                  <label className="field">
                    <span className="field-label">
                      Clave de cifrado <Help>La misma en los dos estudios (10–64 caracteres). Vacía = sin cifrar.</Help>
                    </span>
                    <span style={{ display: "flex", gap: 6 }}>
                      <input type="text" spellCheck={false} value={n.passphrase} onChange={(e) => set(n.id, { passphrase: e.target.value.trim() })} style={{ flex: 1 }} />
                      <button type="button" className="btn btn-sm" onClick={() => set(n.id, { passphrase: newSrtKey() })} title="Generar otra clave">
                        Otra
                      </button>
                    </span>
                    {keyBad && <span className="hint">La clave tiene que tener entre 10 y 64 caracteres.</span>}
                  </label>
                  <label className="field">
                    <span className="field-label">
                      Latencia SRT <Help>Margen para recuperar paquetes perdidos. Para conversar, lo más bajo que aguante la red: 120–300 ms con fibra.</Help>
                    </span>
                    <select value={n.latencyMs} onChange={(e) => set(n.id, { latencyMs: Number(e.target.value) })}>
                      {[120, 200, 300, 500, 800, 1000, 2000].map((v) => (
                        <option key={v} value={v}>
                          {v} ms
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
            </div>
            {st && (
              <span className="hint">
                {STATE_TEXT[st.state] ?? st.state}
                {st.message ? `: ${st.message}` : ""}
              </span>
            )}
          </div>
        );
      })}
      <button type="button" className="btn btn-sm" onClick={add}>
        <IconPlus /> Añadir contribución
      </button>
    </fieldset>
  );
}
