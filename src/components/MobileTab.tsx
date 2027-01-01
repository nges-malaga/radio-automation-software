import { Advanced } from "./Advanced";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { MobileSettings, Settings, TouchSettings } from "../types";
import { availableMonitors } from "@tauri-apps/api/window";
import { monitorKey } from "../touchWindow";
import { Help } from "./Help";

export interface MobileStatus {
  running: boolean;
  port: number;
  urls: string[];
  error: string | null;
}

interface Props {
  settings: Settings;
  onChange: (s: Settings) => void;
}

const DEFAULTS: MobileSettings = { enabled: false, port: 8080, pin: "" };

/** El mando en un monitor táctil de este equipo, para un segundo técnico. */
function TouchCard({ settings, onChange }: Props) {
  const t: TouchSettings = { open: false, monitor: "", full: false, cursorWall: false, ...settings.touch };
  const set = (p: Partial<TouchSettings>) => onChange({ ...settings, touch: { ...t, ...p } });
  const [mons, setMons] = useState<{ key: string; name: string }[]>([]);
  useEffect(() => {
    void availableMonitors()
      .then((ms) => setMons(ms.map((m, i) => ({ key: monitorKey(m), name: `${i + 1}: ${(m.name ?? "Pantalla").replace(/^[\\.]+/, "")} (${m.size.width}×${m.size.height})` }))))
      .catch(() => undefined);
  }, []);
  const on = !!settings.mobile?.enabled;
  return (
    <fieldset className="fieldset">
      <legend>Mando táctil</legend>
      <Help>
        {[
          "Abre el mando en su propia ventana, para que un segundo técnico trabaje en un monitor táctil de este equipo mientras el otro usa el ratón. También se abre con el botón que hay junto al de la consola.",
          "La ventana no coge el teclado: para escribir trae el suyo en pantalla.",
        ]}
      </Help>
      <label className="check-field">
        <input type="checkbox" checked={t.open} disabled={!on} onChange={(e) => set({ open: e.target.checked })} />
        Mando táctil abierto <Help>Necesita el control remoto activado, porque usa el mismo mando que el iPad. Si lo dejas abierto, vuelve a abrirse al arrancar Studio.</Help>
      </label>
      {!on && <span className="hint">Activa antes el control remoto, aquí arriba.</span>}
      <label className="field">
        <span className="field-label">
          Pantalla <Help>En qué monitor se pone. También puedes arrastrar la ventana hasta él y tocar el botón de pantalla completa: se queda guardado.</Help>
        </span>
        <select value={mons.some((m) => m.key === t.monitor) ? t.monitor : ""} onChange={(e) => set({ monitor: e.target.value })}>
          <option value="">Donde esté la ventana</option>
          {mons.map((m) => (
            <option key={m.key} value={m.key}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <label className="check-field">
        <input type="checkbox" checked={t.full} onChange={(e) => set({ full: e.target.checked })} />
        Pantalla completa
      </label>
      <label className="check-field">
        <input type="checkbox" checked={t.cursorWall} onChange={(e) => set({ cursorWall: e.target.checked })} />
        El ratón no entra en la pantalla táctil{" "}
        <Help>Con el mando a pantalla completa, el ratón se queda en la pantalla de Studio. Para pasar un momento a otra, mantén pulsadas Ctrl y Mayús.</Help>
      </label>
      <span className="hint">Por dónde se oye su PFL se elige en la propia pantalla táctil, arriba en Consola: la misma escucha que Studio o una salida propia.</span>
    </fieldset>
  );
}

/** Ajustes › Control desde el móvil: activar, PIN, puerto y la dirección a abrir. */
export function MobileTab({ settings, onChange }: Props) {
  const m = { ...DEFAULTS, ...(settings.mobile ?? {}) };
  const [st, setSt] = useState<MobileStatus | null>(null);
  const [pin, setPin] = useState(m.pin);
  const set = (patch: Partial<MobileSettings>) => onChange({ ...settings, mobile: { ...m, ...patch } });

  useEffect(() => setPin(m.pin), [m.pin]);
  useEffect(() => {
    const load = () => void invoke<MobileStatus>("mobile_status").then(setSt).catch(() => undefined);
    load();
    const t = window.setInterval(load, 2000);
    return () => window.clearInterval(t);
  }, []);

  const pinOk = /^\d{4,8}$/.test(pin);
  return (
    <>
      <fieldset className="fieldset">
        <legend>Control desde el móvil</legend>
        <Help>
          Maneja el directo desde el navegador del móvil: playout, lista de emisión, encoders, la botonera de vídeo y los
          faders de la consola. Funciona en la red del estudio y desde fuera por WireGuard (no se abre nada a internet). Para
          entrar hace falta el PIN.
        </Help>
        <label className="field">
          <span className="field-label">
              PIN (4 a 8 cifras) <Help>La clave que se pide al entrar desde el móvil o el iPad. Sin PIN no se puede activar.</Help>
            </span>
          <input
            value={pin}
            inputMode="numeric"
            maxLength={8}
            placeholder="p. ej. 2580"
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
            onBlur={() => pinOk && pin !== m.pin && set({ pin })}
          />
        </label>
        <label className="check-field">
          <input
            type="checkbox"
            checked={m.enabled}
            disabled={!m.enabled && !pinOk}
            onChange={(e) => set({ enabled: e.target.checked, pin: pinOk ? pin : m.pin })}
          />
          Activar el control desde el móvil <Help>Permite manejar OmniCaster desde el navegador del móvil o el iPad, conectados a la misma red.</Help>
        </label>
        {!m.enabled && !pinOk && <p className="hint">Pon antes un PIN de 4 a 8 cifras.</p>}
        {st?.error && <p className="hint update-error">{st.error}</p>}
        {m.enabled && st?.running && (
          <div className="mobile-urls">
            <p className="hint">Abre en el navegador del móvil (y añádelo a la pantalla de inicio):</p>
            {st.urls.length === 0 ? (
              <p className="hint">http://IP-de-este-equipo:{st.port}</p>
            ) : (
              st.urls.map((u) => (
                <code key={u} className="mobile-url">
                  {u}
                </code>
              ))
            )}
            <p className="hint" style={{ marginTop: 10 }}>
              Mando para iPad o tableta (la consola de Studio, con sus plugins):{" "}
              <Help>
                La misma consola que en Studio, con los faders verticales y los plugins (puerta, voz, nivelador,
                compresor, maximizador), que se abren en el centro de la pantalla. Entra con el mismo PIN. En el iPad, ábrelo en
                Safari y pulsa Compartir › «Añadir a pantalla de inicio» para tenerlo a pantalla completa. Varios mandos a la vez
                funcionan; lo que se toca en uno se ve en los demás y en Studio.
              </Help>
            </p>
            {(st.urls.length === 0 ? [`http://IP-de-este-equipo:${st.port}`] : st.urls).map((u) => (
              <code key={`${u}/mando`} className="mobile-url">
                {u}/mando/
              </code>
            ))}
            <Help>
              Cambiar el PIN cierra la sesión en los móviles que ya entraron. Si Windows pregunta por el cortafuegos,
              permite el acceso en redes privadas.
            </Help>
          </div>
        )}
        <Advanced id="mobile" changed={m.port !== DEFAULTS.port}>
        <label className="field">
          <span className="field-label">
              Puerto <Help>El número que va detrás de los dos puntos en la dirección. Cámbialo solo si otro programa ya usa ese.</Help>
            </span>
          <input
            type="number"
            min={1024}
            max={65535}
            value={m.port}
            onChange={(e) => set({ port: Math.min(65535, Math.max(1024, Number(e.target.value) || 8080)) })}
          />
        </label>
        </Advanced>
      </fieldset>
      <TouchCard settings={settings} onChange={onChange} />
    </>
  );
}

