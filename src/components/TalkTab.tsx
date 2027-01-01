import { callMain } from "../bridge";
import { SceneManager } from "./SceneBar";
import { currentScene, scenesOf, talkSteps, withDuck } from "../talkScenes";
import { newStep, stepKinds } from "../actions";
import { hasVoiceGap, setVoiceGap } from "../fxPresets";
import { StepAdd, StepList } from "./Actions";
import { TalkTimelineView } from "./TalkTimelineView";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ActionStep, Settings, TalkSettings } from "../types";
import { Advanced } from "./Advanced";
import type { MobileStatus } from "./MobileTab";
import { Help } from "./Help";

interface Props {
  settings: Settings;
  onChange: (s: Settings) => void;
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

/** Ajustes › Botón HABLAR: a la vista, lo de siempre; las órdenes, las escenas y el pulsador, en la avanzada. */
export function TalkTab({ settings, onChange }: Props) {
  const [base, setBase] = useState(`http://IP-de-este-equipo:${settings.mobile?.port ?? 8080}`);
  useEffect(() => {
    void invoke<MobileStatus>("mobile_status")
      .then((st) => st?.urls?.[0] && setBase(st.urls[0]))
      .catch(() => undefined);
  }, []);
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
  const [gen, setGen] = useState<1 | 2 | 3>(2);
  const [last, setLast] = useState<"on" | "off" | null>(null);
  // Sin el usuario y la contraseña que puede llevar la dirección
  const lightHost = /^https?:\/\/(?:[^/@]*@)?([^/?#]+)/.exec(t.lightOn || t.lightOff || "")?.[1] ?? "";
  const probe = (key: "on" | "off", url: string) => {
    setLast(key);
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
  const seq = ([true, false] as const).map((on) => {
    const key = on ? ("onSteps" as const) : ("offSteps" as const);
    return { on, steps: talkSteps(t, on), own: !!t[key], title: on ? "Al abrir" : "Al cerrar", save: (next: ActionStep[] | undefined) => set({ [key]: next }) };
  });
  const changed =
    !!(t.onSteps || t.offSteps || t.scope?.length || t.protect?.length || t.sceneList?.some((x) => x.id !== "manual")) || t.lightMode === "mics";
  return (
    <div className="talk">
      <p className="talk-intro">
        Abre los canales de micro y aplica ducking a la música, desde Studio o desde el mando (iPad y móvil).
        <span className={`talk-state ${active ? "on" : ready ? "ok" : ""}`}>{active ? "● Hablando ahora" : ready ? "Listo" : "Sin configurar"}</span>
      </p>

      <section className="talk-card">
        <h4>
          Micros que se abren{" "}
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
          Música que baja{" "}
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
          Luz ON AIR{" "}
          <Help>
            {[
              "Una luz del estudio que se enciende con HABLAR: una Shelly (pastilla o enchufe) o cualquier aparato de la red que se maneje con una dirección web.",
              "La Shelly tiene que estar en la misma red y con IP fija (resérvala en el router). Para otros aparatos, pon sus direcciones en la configuración avanzada.",
            ]}
          </Help>
        </h4>
        <div className="talk-shelly">
          <input aria-label="IP de la Shelly" value={shelly} onChange={(e) => setShelly(e.target.value)} placeholder="IP de la Shelly, p. ej. 10.10.1.50" />
          <input
            aria-label="Contraseña de la Shelly"
            type="password"
            value={shellyPass}
            onChange={(e) => setShellyPass(e.target.value)}
            placeholder="Contraseña (si tiene)"
            title="Si la Shelly tiene contraseña (Ajustes › Autenticación), escríbela aquí antes de elegirla. El usuario es «admin»."
            autoComplete="off"
          />
          <select aria-label="Modelo de la Shelly" value={gen} onChange={(e) => setGen(Number(e.target.value) as 1 | 2 | 3)}>
            <option value={2}>Shelly Plus, Mini, Gen2 o Gen3</option>
            <option value={3}>Shelly Dimmer</option>
            <option value={1}>Shelly Gen1</option>
          </select>
          <button type="button" className="btn btn-sm" disabled={!shelly.trim()} onClick={() => fillShelly(gen)}>
            {lightHost ? "Cambiar" : "Usar esta"}
          </button>
        </div>
        {lightHost && (
          <div className="talk-luz">
            <span>
              Luz en <b>{lightHost}</b>
            </span>
            {(["on", "off"] as const).map((k) => (
              <button key={k} type="button" className="btn btn-sm" disabled={!/^https?:\/\//.test((k === "on" ? t.lightOn : t.lightOff) ?? "")} onClick={() => probe(k, (k === "on" ? t.lightOn : t.lightOff) ?? "")}>
                {k === "on" ? "Probar a encender" : "Probar a apagar"}
              </button>
            ))}
            <button type="button" className="seq-reset" onClick={() => set({ lightOn: "", lightOff: "" })}>
              Quitar la luz
            </button>
            {last && <span className={`talk-test ${test[last].startsWith("✓") ? "ok" : test[last].startsWith("✗") ? "bad" : ""}`}>{test[last]}</span>}
          </div>
        )}
        <label className="check-field">
          <input type="checkbox" checked={t.screenFrame !== false} onChange={(e) => set({ screenFrame: e.target.checked })} />
          Tally ON AIR en el monitor de locutorio <Help>Con los micros abiertos aparece un marco rojo y el letrero ON AIR en la pantalla de los locutores.</Help>
        </label>
      </section>

      <section className="talk-card">
        <h4>
          Qué hace el botón{" "}
          <Help>
            {[
              "Al abrir y al cerrar, HABLAR hace varias cosas en orden. Para cambiar las órdenes o añadir otras, abre la configuración avanzada.",
              "El dibujo muestra cuándo pasa cada cosa, con los tiempos reales. Arrastra el borde de una espera para alargarla o acortarla.",
              "Los niveles salen de las escenas HABLAR ON y HABLAR OFF, pero por partes: los micros por un lado y la música, con sus efectos, por otro.",
            ]}
          </Help>
        </h4>
        <div className="seq">
          {seq.map(({ on, steps, title, save }) => (
            <div key={title} className="seq-col">
              <h5>{title}</h5>
              <TalkTimelineView steps={steps} talk={t} on={on} voiceGap={hasVoiceGap(settings)} onWait={(i, secs) => save(steps.map((s, k) => (k === i && s.kind === "wait" ? { ...s, secs } : s)))} />
            </div>
          ))}
        </div>
      </section>

      <Advanced id="talk" changed={changed}>
      <section className="talk-card">
        <h4>
          Secuencia del botón{" "}
          <Help>
            {[
              "HABLAR funciona como un botón de acción: al abrir y al cerrar hace estas órdenes de arriba abajo, cada una cuando termina la anterior.",
              "Los niveles salen de las escenas HABLAR ON y HABLAR OFF, pero por partes: los micros por un lado y la música, con sus efectos, por otro.",
              "Luz ON AIR enciende o apaga la luz testigo en ese momento. Sin esa orden, la luz va sola con el tally, como hasta ahora.",
              "Si quitas la orden de los micros o de la música, Studio la aplica igualmente al terminar: nunca se quedan a medias. Si vuelves a pulsar antes de que acabe, corta y hace la otra secuencia desde donde iba.",
            ]}
          </Help>
        </h4>
        <div className="seq">
          {seq.map(({ on, steps, own, title, save }) => (
            <div key={title} className="seq-col">
              <h5>{title}</h5>
              <StepList talk steps={steps} settings={settings} onChange={save} />
              <div className="seq-foot">
                <StepAdd
                  talk
                  kinds={stepKinds(true)}
                  onAdd={(k) => save([...steps, k === "scene" ? { kind: "scene", sceneId: on ? "on" : "off", part: "music" } : k === "light" ? { kind: "light", on } : k === "wait" ? { kind: "wait", secs: 0.3 } : newStep(k)])}
                />
                {own && (
                  <button type="button" className="seq-reset" onClick={() => save(undefined)}>
                    Restablecer
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="talk-card">
        <h4>
          Escenas de HABLAR{" "}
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
          <span className="hint">Elige arriba al menos un micro y un canal de música.</span>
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
            title="HABLAR ON vuelve a la atenuación de «Música que baja» y a los niveles actuales de los micros"
            onClick={() => set({ scenes: { ...t.scenes, on: undefined } })}
          >
            Restablecer HABLAR ON
          </button>
        )}
      </section>

      <section className="talk-card">
        <h4>
          Cuándo se enciende el tally{" "}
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
            ? "Se enciende siempre que alguno de los micros elegidos esté abierto, también si se abre a mano desde la consola."
            : "Se enciende al pulsar HABLAR y se apaga al cerrarlo. En las escenas que no son del botón, con los micros abiertos."}
        </p>
        <div className="talk-sub">
          Rótulo ON AIR a pantalla completa{" "}
          <Help>
            Abre esta dirección en cualquier pantalla del estudio (una tableta vieja, una tele con navegador, otro ordenador): se ve «ON AIR»
            apagado y se ilumina en rojo cuando hay micros al aire. En una tableta, añádela a la pantalla de inicio para tenerla sin barras.
          </Help>
        </div>
        <CopyUrl label="Cartel" url={`${base}/onair?pin=${pin}`} />
        <div className="talk-sub">
          Direcciones de la luz{" "}
          <Help>
            Studio llama a una dirección web para encender y otra para apagar: sirve una Shelly (pastilla o enchufe) o cualquier aparato de la
            red que se maneje así. La Shelly tiene que estar en la misma red y con IP fija (resérvala en el router).
          </Help>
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
          Pulsador externo (GPI) <span className="talk-opt">opcional</span>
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
        {!settings.mobile?.enabled && <p className="hint update-error">Activa el control desde el móvil (Ajustes › Control remoto) para que estas direcciones funcionen.</p>}
        <p className="hint">Llevan el PIN del control remoto: si lo cambias, vuelve a copiarlas en la Shelly.</p>
      </section>
      </Advanced>
    </div>
  );
}
