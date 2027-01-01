import { callMain } from "../bridge";
import { SceneManager } from "./SceneBar";
import { currentScene, scenesOf, talkSteps, withDuck } from "../talkScenes";
import { newStep, stepKinds } from "../actions";
import { hasVoiceGap, setVoiceGap } from "../fxPresets";
import { StepAdd, StepList } from "./Actions";
import { TalkTimelineView } from "./TalkTimelineView";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ActionStep, MobileSettings, Settings, TalkSettings, TouchSettings } from "../types";
import { availableMonitors } from "@tauri-apps/api/window";
import { monitorKey } from "../touchWindow";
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
      </fieldset>
      <TouchCard settings={settings} onChange={onChange} />
      <TalkFields settings={settings} onChange={onChange} base={st?.urls?.[0] ?? `http://IP-de-este-equipo:${m.port}`} />
    </>
  );
}

const TALK_DEFAULTS: TalkSettings = { mics: [], music: [], duckDb: -18, fadeMs: 400, lightOn: "", lightOff: "", lightMode: "talk" };

function CopyUrl({ url, label }: { url: string; label: string }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="talk-url">
      <span className="talk-url-label">{label}</span>
      <code>{url}</code>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(() => {
            setOk(true);
            window.setTimeout(() => setOk(false), 1500);
          });
        }}
      >
        {ok ? "Copiada" : "Copiar"}
      </button>
    </div>
  );
}

/** Botón HABLAR del mando: qué micros abre, qué música baja, la luz ON AIR y el pulsador. */
function TalkFields({ settings, onChange, base }: Props & { base: string }) {
  const t = { ...TALK_DEFAULTS, ...(settings.talk ?? {}) };
  const set = (patch: Partial<TalkSettings>) => onChange({ ...settings, talk: { ...t, ...patch } });
  const chans = settings.mixerChannels ?? [];
  const buses = settings.mixerBuses ?? [];
  const toggle = (list: string[], key: string) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
  const active = !!settings.talkActive;
  const ready = t.mics.length > 0 && t.music.length > 0;
  const scene = currentScene(settings);
  const strips = [
    ...chans.map((c) => ({ key: `ch:${c.id}`, name: c.name || "Canal" })),
    ...buses.map((b) => ({ key: `bus:${b.id}`, name: `Bus ${b.name}` })),
  ];
  const base0 = [...t.mics.map((id) => `ch:${id}`), ...t.music];
  const pin = settings.mobile?.pin || "TU-PIN";
  const [test, setTest] = useState<Record<string, string>>({});
  const [shelly, setShelly] = useState("");
  const [shellyPass, setShellyPass] = useState("");
  const probe = (key: "on" | "off", url: string) => {
    setTest((m) => ({ ...m, [key]: "Probando…" }));
    void invoke<number>("http_ping", { url })
      .then(() => setTest((m) => ({ ...m, [key]: "✓ Responde" })))
      .catch((e) => setTest((m) => ({ ...m, [key]: `✗ ${String(e)}` })));
  };
  const fillShelly = (gen: 1 | 2 | 3) => {
    const host = shelly.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!host) return;
    // Con contraseña: va en la dirección (usuario «admin» en las Shelly).
    const ip = shellyPass ? `admin:${encodeURIComponent(shellyPass)}@${host}` : host;
    // Reguladores (Shelly Dimmer Gen3, Dimmer 2 PM…): son una «Light», no un «Switch».
    if (gen === 3) set({ lightOn: `http://${ip}/rpc/Light.Set?id=0&on=true`, lightOff: `http://${ip}/rpc/Light.Set?id=0&on=false` });
    else if (gen === 2) set({ lightOn: `http://${ip}/rpc/Switch.Set?id=0&on=true`, lightOff: `http://${ip}/rpc/Switch.Set?id=0&on=false` });
    else set({ lightOn: `http://${ip}/relay/0?turn=on`, lightOff: `http://${ip}/relay/0?turn=off` });
  };
  return (
    <fieldset className="fieldset talk">
      <legend>Botón HABLAR</legend>
      <p className="talk-intro">
        Abre los canales de micro y aplica ducking a la música, desde Studio o desde el mando (iPad y móvil).
        <span className={`talk-state ${active ? "on" : ready ? "ok" : ""}`}>{active ? "● Hablando ahora" : ready ? "Listo" : "Sin configurar"}</span>
      </p>

      <section className="talk-card">
        <h4>
          1 · Canales de micro{" "}
          <Help>Se les quita el silencio (MUTE) al pulsar HABLAR. Al cerrar vuelven a como estaban en la escena HABLAR OFF.</Help>
        </h4>
        <div className="talk-chips">
          {chans.length === 0 && <span className="hint">No hay canales en la consola.</span>}
          {chans.map((c) => (
            <button key={c.id} type="button" className={`talk-chip ${t.mics.includes(c.id) ? "on" : ""}`} aria-pressed={t.mics.includes(c.id)} onClick={() => set({ mics: toggle(t.mics, c.id) })}>
              {c.name || "Canal"}
            </button>
          ))}
        </div>
      </section>

      <section className="talk-card">
        <h4>
          2 · Ducking de la música{" "}
          <Help>El canal del reproductor o, si la música va por un bus, ese bus. Baja con el fundido y vuelve al nivel de la escena HABLAR OFF.</Help>
        </h4>
        <div className="talk-chips">
          {chans.map((c) => (
            <button key={c.id} type="button" className={`talk-chip ${t.music.includes(`ch:${c.id}`) ? "on" : ""}`} aria-pressed={t.music.includes(`ch:${c.id}`)} onClick={() => set({ music: toggle(t.music, `ch:${c.id}`) })}>
              {c.name || "Canal"}
            </button>
          ))}
          {buses.map((b) => (
            <button key={b.id} type="button" className={`talk-chip bus ${t.music.includes(`bus:${b.id}`) ? "on" : ""}`} aria-pressed={t.music.includes(`bus:${b.id}`)} onClick={() => set({ music: toggle(t.music, `bus:${b.id}`) })}>
              Bus {b.name}
            </button>
          ))}
        </div>
        <div className="talk-sliders">
          <label>
            <span>
              Atenuación <b>{t.duckDb} dB</b>{" "}
              <Help>Cuánto baja la música en la escena HABLAR ON. Habitual: de −12 a −20 dB. Si después mueves el fader con HABLAR abierto, se guarda ese nivel; al tocar este control se vuelve a calcular.</Help>
            </span>
            <input type="range" min={-40} max={-6} step={1} value={t.duckDb} onChange={(e) => onChange(withDuck({ ...settings, talk: t }, Number(e.target.value)))} />
          </label>
          <label>
            <span>
              Ataque / recuperación <b>{t.fadeMs} ms</b> <Help>Lo que tarda la música en bajar y en volver al cambiar de escena.</Help>
            </span>
            <input type="range" min={100} max={2000} step={50} value={t.fadeMs} onChange={(e) => set({ fadeMs: Number(e.target.value) })} />
          </label>
        </div>
      </section>

      <section className="talk-card">
        <h4>
          3 · Escenas{" "}
          <Help>
            {[
              "Como en una mesa digital: cada escena recuerda el volumen (fader) y el MUTE. Lo que muevas en la consola se guarda solo en la escena activa y vuelve la próxima vez.",
              "HABLAR OFF y HABLAR ON son las del botón: al pulsarlo se pasa de una a otra. MANUAL deshabilita el botón y deja la mezcla a mano. Las demás las creas tú, tantas como quieras, y se llaman con RECALL.",
              "Protegida: lo que muevas no se guarda, y al llamarla vuelve siempre a los mismos niveles. Útil para las que usan las acciones.",
              "Se llaman aquí, en la consola y desde una acción. En el panel, el interruptor junto a HABLAR lo habilita o deshabilita.",
            ]}
          </Help>
        </h4>
        {ready ? (
          <SceneManager scenes={scenesOf(t)} scene={scene} act={(what, ...a) => void callMain("mandoDo", what, a).catch(() => undefined)} />
        ) : (
          <span className="hint">Elige antes al menos un micro y un canal de música.</span>
        )}
        <p className="talk-sub">
          Recall Scope{" "}
          <Help>Qué más canales cambian con la escena. Los micros y la música de arriba van siempre; los que no estén marcados se quedan como los dejes, en cualquier escena.</Help>
        </p>
        <div className="talk-chips">
          {strips.map(({ key, name }) => {
            const fixed = base0.includes(key);
            const on = fixed || (t.scope ?? []).includes(key);
            return (
              <button
                key={key}
                type="button"
                className={`talk-chip ${on ? "on" : ""}`}
                aria-pressed={on}
                disabled={fixed}
                title={fixed ? "Siempre incluido: es micro o música de HABLAR" : undefined}
                onClick={() => set({ scope: toggle(t.scope ?? [], key) })}
              >
                {name}
              </button>
            );
          })}
        </div>
        {ready && (
          <button
            type="button"
            className="btn btn-sm"
            style={{ marginTop: 10 }}
            disabled={scene === "on" || !t.scenes?.on}
            title="HABLAR ON vuelve a la atenuación del paso 2 y a los niveles actuales de los micros"
            onClick={() => set({ scenes: { ...t.scenes, on: undefined } })}
          >
            Restablecer HABLAR ON
          </button>
        )}
      </section>

      <section className="talk-card">
        <h4>
          4 · Secuencia del botón{" "}
          <Help>
            {[
              "HABLAR funciona como un botón de acción: al abrir y al cerrar hace estas órdenes de arriba abajo, cada una cuando termina la anterior.",
              "El dibujo muestra cuándo pasa cada cosa, con los tiempos reales. Arrastra el borde de una espera para alargarla o acortarla.",
              "Los niveles salen de las escenas HABLAR ON y HABLAR OFF, pero por partes: los micros por un lado y la música, con sus efectos, por otro.",
              "Luz ON AIR enciende o apaga la luz testigo en ese momento. Sin esa orden, la luz va sola con el tally, como hasta ahora.",
              "Si quitas la orden de los micros o de la música, Studio la aplica igualmente al terminar: nunca se quedan a medias. Si vuelves a pulsar antes de que acabe, corta y hace la otra secuencia desde donde iba.",
            ]}
          </Help>
        </h4>
        <div className="seq">
          {([true, false] as const).map((on) => {
            const steps = talkSteps(t, on);
            const key = on ? "onSteps" : "offSteps";
            const save = (next: ActionStep[] | undefined) => set({ [key]: next });
            return (
              <div key={key} className="seq-col">
                <h5>{on ? "Al abrir" : "Al cerrar"}</h5>
                <TalkTimelineView steps={steps} talk={t} on={on} voiceGap={hasVoiceGap(settings)} onWait={(i, secs) => save(steps.map((s, k) => (k === i && s.kind === "wait" ? { ...s, secs } : s)))} />
                <StepList talk steps={steps} settings={settings} onChange={save} />
                <div className="seq-foot">
                  <StepAdd
                    talk
                    kinds={stepKinds(true)}
                    onAdd={(k) => save([...steps, k === "scene" ? { kind: "scene", sceneId: on ? "on" : "off", part: "music" } : k === "light" ? { kind: "light", on } : k === "wait" ? { kind: "wait", secs: 0.3 } : newStep(k)])}
                  />
                  {t[key] && (
                    <button type="button" className="seq-reset" onClick={() => save(undefined)}>
                      Restablecer
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={hasVoiceGap(settings)}
            disabled={!t.music.length}
            onChange={(e) => onChange(setVoiceGap({ ...settings, talk: t }, e.target.checked, currentScene(settings)))}
          />
          <span>Hueco para la voz en la música</span>{" "}
          <Help>
            {[
              "Al bajar la música, pone en ella el compresor multibanda con el preset «Hueco para la voz»: aparta unos 9 dB la zona donde se entiende el habla y deja casi igual los graves y el brillo. Al cerrar, lo quita.",
              "Como la voz ya tiene sitio, puedes bajar menos el fader: prueba con la música a −12 dB en vez de −18.",
              "El preset se retoca en la consola, en el efecto «Multibanda» de ese canal o bus. Necesita el motor de audio nativo.",
            ]}
          </Help>
        </label>
      </section>

      <section className="talk-card">
        <h4>
          5 · Tally ON AIR{" "}
          <Help>Señalización de micros al aire: en el monitor de locutorio, en un rótulo a pantalla completa o con una luz testigo.</Help>
        </h4>
        <div className="talk-seg" role="radiogroup" aria-label="Disparo del tally">
          <button type="button" className={t.lightMode !== "mics" ? "on" : ""} onClick={() => set({ lightMode: "talk" })}>
            Con HABLAR
          </button>
          <button type="button" className={t.lightMode === "mics" ? "on" : ""} onClick={() => set({ lightMode: "mics" })}>
            Con los micros abiertos
          </button>
        </div>
        <p className="hint">
          {t.lightMode === "mics"
            ? "Se enciende siempre que alguno de los micrófonos del paso 1 esté abierto, también si se abre a mano desde la consola."
            : "Se enciende al pulsar HABLAR y se apaga al cerrarlo. En las escenas que no son del botón, con los micros abiertos."}
        </p>
        <label className="check-field">
          <input type="checkbox" checked={t.screenFrame !== false} onChange={(e) => set({ screenFrame: e.target.checked })} />
          Tally ON AIR en el monitor de locutorio <Help>Con los micros abiertos aparece un marco rojo y el letrero ON AIR en la pantalla de los locutores.</Help>
        </label>
        <div className="talk-sub">
          Rótulo ON AIR a pantalla completa{" "}
          <Help>
            Abre esta dirección en cualquier pantalla del estudio (una tableta vieja, una tele con navegador, otro ordenador): se ve «ON AIR»
            apagado y se ilumina en rojo cuando hay micros al aire. En una tableta, añádela a la pantalla de inicio para tenerla sin barras.
          </Help>
        </div>
        <CopyUrl label="Cartel" url={`${base}/onair?pin=${pin}`} />
        <div className="talk-sub">
          Luz testigo (Shelly o HTTP){" "}
          <Help>
            Studio llama a una dirección web para encender y otra para apagar: sirve una Shelly (pastilla o enchufe) o cualquier aparato de la
            red que se maneje así. La Shelly tiene que estar en la misma red y con IP fija (resérvala en el router).
          </Help>
        </div>
        <div className="talk-shelly">
          <input aria-label="IP de la Shelly" value={shelly} onChange={(e) => setShelly(e.target.value)} placeholder="IP de la Shelly, p. ej. 10.10.1.50" />
          <input
            aria-label="Contraseña de la Shelly"
            type="password"
            value={shellyPass}
            onChange={(e) => setShellyPass(e.target.value)}
            placeholder="Contraseña (si tiene)"
            title="Si la Shelly tiene contraseña (Ajustes › Autenticación), escríbela aquí antes de pulsar el botón de tu modelo. El usuario es «admin»."
            autoComplete="off"
          />
          <button type="button" className="btn btn-sm" disabled={!shelly.trim()} onClick={() => fillShelly(2)}>
            Shelly Plus / Mini / Gen2-3
          </button>
          <button type="button" className="btn btn-sm" disabled={!shelly.trim()} onClick={() => fillShelly(3)}>
            Shelly Dimmer
          </button>
          <button type="button" className="btn btn-sm" disabled={!shelly.trim()} onClick={() => fillShelly(1)}>
            Shelly Gen1
          </button>
        </div>
        {(["on", "off"] as const).map((k) => {
          const url = k === "on" ? t.lightOn ?? "" : t.lightOff ?? "";
          return (
            <label key={k} className="talk-light">
              <span>{k === "on" ? "Encender" : "Apagar"}</span>
              <input
                value={url}
                placeholder="http://…"
                onChange={(e) => set(k === "on" ? { lightOn: e.target.value } : { lightOff: e.target.value })}
              />
              <button type="button" className="btn btn-sm" disabled={!/^https?:\/\//.test(url)} onClick={() => probe(k, url)}>
                Probar
              </button>
              {test[k] && <span className={`talk-test ${test[k].startsWith("✓") ? "ok" : test[k].startsWith("✗") ? "bad" : ""}`}>{test[k]}</span>}
            </label>
          );
        })}
      </section>

      <section className="talk-card">
        <h4>
          6 · Pulsador externo (GPI) <span className="talk-opt">opcional</span>
        </h4>
        <p className="hint">Un pulsador o un interruptor conectado a la entrada de la Shelly (borne SW) también acciona HABLAR:</p>
        <ol className="talk-steps">
          <li>
            Abre la Shelly en el navegador (su IP) › <b>Entrada (Input)</b>: modo <b>Pulsador (Button)</b> o <b>Interruptor (Switch)</b>, y
            desacopla la salida (<b>Detached</b>) para que el pulsador no encienda la luz por su cuenta: la luz la maneja Studio.
          </li>
          <li>
            En <b>Acciones (Actions / Webhooks)</b>, añade una por evento y pega la dirección:
            <ul>
              <li>
                Pulsador, una pulsación abre y otra cierra: evento <b>single push</b> → «Alternar».
              </li>
              <li>
                Hablar mientras se mantiene apretado: <b>button down</b> → «Abrir» y <b>button up</b> → «Cerrar».
              </li>
              <li>
                Interruptor: <b>toggle on</b> → «Abrir» y <b>toggle off</b> → «Cerrar».
              </li>
            </ul>
          </li>
          <li>Pruébalo: la dirección también funciona pegada en el navegador de cualquier equipo de la red.</li>
        </ol>
        <CopyUrl label="Alternar" url={`${base}/api/talk?pin=${pin}&do=toggle`} />
        <CopyUrl label="Abrir" url={`${base}/api/talk?pin=${pin}&do=on`} />
        <CopyUrl label="Cerrar" url={`${base}/api/talk?pin=${pin}&do=off`} />
        {!settings.mobile?.enabled && <p className="hint update-error">Activa el control desde el móvil (arriba) para que estas direcciones funcionen.</p>}
        <p className="hint">Llevan el PIN del control remoto: si lo cambias, vuelve a copiarlas en la Shelly.</p>
      </section>
    </fieldset>
  );
}
