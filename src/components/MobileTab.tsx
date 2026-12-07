import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { MobileSettings, Settings, TalkSettings } from "../types";
import { Help } from "./Help";

interface MobileStatus {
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
          Maneja el directo desde el navegador del móvil: lo que suena, la lista, la emisión, la botonera de vídeo y los
          faders de la consola. Funciona en la red del estudio y desde fuera por WireGuard (no se abre nada a internet). Para
          entrar hace falta el PIN.
        </Help>
        <label className="field">
          <span className="field-label">PIN (4 a 8 cifras)</span>
          <input
            value={pin}
            inputMode="numeric"
            maxLength={8}
            placeholder="p. ej. 2580"
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
            onBlur={() => pinOk && pin !== m.pin && set({ pin })}
          />
        </label>
        <label className="field">
          <span className="field-label">Puerto</span>
          <input
            type="number"
            min={1024}
            max={65535}
            value={m.port}
            onChange={(e) => set({ port: Math.min(65535, Math.max(1024, Number(e.target.value) || 8080)) })}
          />
        </label>
        <label className="check-field">
          <input
            type="checkbox"
            checked={m.enabled}
            disabled={!m.enabled && !pinOk}
            onChange={(e) => set({ enabled: e.target.checked, pin: pinOk ? pin : m.pin })}
          />
          Activar el control desde el móvil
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
      </fieldset>
      <TalkFields settings={settings} onChange={onChange} />
    </>
  );
}

const TALK_DEFAULTS: TalkSettings = { mics: [], music: [], duckDb: -18, fadeMs: 400 };

/** Botón HABLAR del mando: qué micros abre, qué música baja y cuánto. */
function TalkFields({ settings, onChange }: Props) {
  const t = { ...TALK_DEFAULTS, ...(settings.talk ?? {}) };
  const set = (patch: Partial<TalkSettings>) => onChange({ ...settings, talk: { ...t, ...patch } });
  const chans = settings.mixerChannels ?? [];
  const buses = settings.mixerBuses ?? [];
  const toggle = (list: string[], key: string) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
  const active = !!settings.talkActive;
  return (
    <fieldset className="fieldset">
      <legend>
        Botón HABLAR{" "}
        <Help>
          En el mando (iPad o móvil) aparece un botón grande HABLAR. Al pulsarlo se abren los micrófonos elegidos (se les quita
          el silencio) y la música baja con un fundido, como un «talkover». Al soltarlo (volver a pulsar), los micros vuelven a
          silencio y la música sube a donde estaba. Si Studio se cierra con HABLAR activo, al volver lo deja como estaba antes.
        </Help>
      </legend>
      {active && <p className="hint">HABLAR está activo ahora: los cambios se aplicarán la próxima vez.</p>}
      <div className="field">
        <span className="field-label">Micrófonos que se abren</span>
        <div className="talk-checks">
          {chans.length === 0 && <span className="hint">No hay canales en la consola.</span>}
          {chans.map((c) => (
            <label key={c.id} className="check-field">
              <input type="checkbox" checked={t.mics.includes(c.id)} onChange={() => set({ mics: toggle(t.mics, c.id) })} />
              {c.name || "Canal"}
            </label>
          ))}
        </div>
      </div>
      <div className="field">
        <span className="field-label">
          Música que baja{" "}
          <Help>Elige el canal de la música (el reproductor) o, si la música va por un bus, el bus.</Help>
        </span>
        <div className="talk-checks">
          {chans.map((c) => (
            <label key={c.id} className="check-field">
              <input type="checkbox" checked={t.music.includes(`ch:${c.id}`)} onChange={() => set({ music: toggle(t.music, `ch:${c.id}`) })} />
              {c.name || "Canal"}
            </label>
          ))}
          {buses.map((b) => (
            <label key={b.id} className="check-field">
              <input type="checkbox" checked={t.music.includes(`bus:${b.id}`)} onChange={() => set({ music: toggle(t.music, `bus:${b.id}`) })} />
              Bus {b.name}
            </label>
          ))}
        </div>
      </div>
      <label className="field">
        <span className="field-label">
          La música baja {Math.abs(t.duckDb)} dB{" "}
          <Help>Cuánto se reduce la música mientras se habla. 12 a 20 dB es lo habitual para hablar encima; 40 dB casi la quita.</Help>
        </span>
        <input type="range" min={-40} max={-6} step={1} value={t.duckDb} onChange={(e) => set({ duckDb: Number(e.target.value) })} />
      </label>
      <label className="field">
        <span className="field-label">
          Fundido {t.fadeMs} ms{" "}
          <Help>Lo que tarda la música en bajar y en volver a subir.</Help>
        </span>
        <input type="range" min={100} max={2000} step={50} value={t.fadeMs} onChange={(e) => set({ fadeMs: Number(e.target.value) })} />
      </label>
      {(t.mics.length === 0 || t.music.length === 0) && (
        <p className="hint">Elige al menos un micrófono y la música para que el botón aparezca en el mando.</p>
      )}
    </fieldset>
  );
}
