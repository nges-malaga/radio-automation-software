import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Settings } from "../types";
import { pickFolder } from "../api";
import { formatBytes } from "./cloudFmt";
import { activaDatos, cloudConfigDone, cloudConfigGet, conConfig } from "../unirse";
import { cloudGet, cloudJoinPick, cloudLeave, cloudMediaSet, cloudMediaStatus, cloudNode, cloudSyncSet, cloudSyncStatus, cloudLocalUsage, cloudFreeSpace, cloudSetMediaDir, cloudMediaDir, type CloudJoin, type CloudStatus, type MediaStatus, type SyncStatus } from "../cloud";
import { Help } from "./Help";
import { PairCodeBox } from "./PairCodeBox";
import { newSrtKey } from "./StreamingTab";
import type { IcecastStream, RelayOffer } from "../types";

const ROLE: Record<string, string> = {
  main: "Principal (emite)",
  backup: "Relevo",
  studio: "Estudio (edita, no emite)",
};

/** Ajustes › Maestro (nube): unir este equipo al maestro con su archivo de alta. */
export function CloudTab({
  showToast,
  settings,
  onChange,
}: {
  showToast: (m: string) => void;
  settings: Settings;
  onChange: (s: Settings) => void;
}) {
  const [st, setSt] = useState<CloudStatus>(cloudNode.status);
  const [busy, setBusy] = useState(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => cloudNode.subscribe(setSt), []);

  // Con código o con archivo, lo mismo: conecta, trae la configuración elegida en el panel y los datos.
  const joined = async (j: CloudJoin) => {
    cloudNode.start(j);
    let traida = "";
    try {
      const c = await cloudConfigGet();
      if (c) {
        if (window.confirm(`¿Traer a este equipo la configuración de «${c.de}»? Sustituye la mesa, el sonido, el streaming y el AutoDJ de aquí, y corta el sonido un momento si está sonando.`)) {
          onChange(conConfig(settingsRef.current, c));
          traida = c.de;
        }
        await cloudConfigDone();
      }
      await activaDatos(j, !!traida);
      showToast(`Unido a ${j.station.name} como «${j.node.name}»${traida ? `, con la configuración de «${traida}». Revisa las tarjetas de sonido antes de emitir` : ""}`);
    } catch (e) {
      showToast(`Unido a ${j.station.name}, pero falta traer la configuración: ${String(e)}. Se vuelve a intentar al abrir OmniCaster`);
    }
  };
  const join = async () => {
    setBusy(true);
    try {
      const j = await cloudJoinPick();
      if (j) await joined(j);
    } catch (e) {
      showToast(String(e));
    } finally {
      setBusy(false);
    }
  };
  const leave = async () => {
    if (!window.confirm("¿Dejar el maestro? Este equipo dejará de conectarse (podrás volver a unirlo con un código).")) return;
    await cloudLeave().catch(() => undefined);
    cloudNode.start(null);
    showToast("Este equipo ya no está unido al maestro");
  };
  useEffect(() => {
    // Por si la pestaña se abre antes de que arranque la conexión.
    if (!cloudNode.status.join) void cloudGet().then((j) => j && cloudNode.start(j)).catch(() => undefined);
  }, []);

  const j = st.join;
  const stateText =
    st.state === "online"
      ? `Conectado desde las ${new Date(st.since).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}`
      : st.state === "connecting"
        ? "Conectando…"
        : st.state === "retrying"
          ? `Reintentando: ${st.error}`
          : st.error || "Sin conectar";

  return (
    <div className="settings-section">
      <fieldset className="fieldset">
        <legend>Maestro (nube)</legend>
        <Help>
          El maestro reúne los datos de la emisora, avisa si un equipo se cae y permite manejarlo
          desde su panel web. Para unir este equipo, pide un código y acéptalo en el panel (Nodos ›
          Conectar con código): allí eliges si empieza con la configuración de otro estudio. El archivo de alta hace lo
          mismo, pero el código es más seguro.
        </Help>
        {!j ? (
          <>
            <PairCodeBox
              onJoined={(n) => void joined(n)}
            />
            <button type="button" className="ghost-btn welcome-file" disabled={busy} onClick={() => void join()}>
              Tengo un archivo de alta…
            </button>
          </>
        ) : (
          <>
            <div className="field-row">
              <div className="field">
                <span className="field-label">Emisora</span>
                <b>{j.station.name}</b>
              </div>
              <div className="field">
                <span className="field-label">Este equipo</span>
                <b>
                  {j.node.name} · {ROLE[j.node.role] ?? j.node.role}
                </b>
              </div>
            </div>
            <div className="field">
              <span className="field-label">
              Maestro <Help>El servidor en la nube que guarda la biblioteca y las listas, y las reparte a los equipos de la emisora.</Help>
            </span>
              <span>{j.api}</span>
            </div>
            <p className={st.state === "online" ? "hint" : "hint update-error"} style={st.state === "online" ? { color: "var(--ok, #3fb950)" } : undefined}>
              ● {stateText}
            </p>
            <div className="field-row">
              <button type="button" className="btn" disabled={busy} onClick={() => void join()}>
                Cambiar de archivo de alta…
              </button>
              <button type="button" className="btn" onClick={() => void leave()}>
                Dejar el maestro
              </button>
            </div>
          </>
        )}
        <StationMode settings={settings} onChange={onChange} />
        {j && j.node.role !== "receptor" && j.node.role !== "studio" && <SrtReceivers settings={settings} onChange={onChange} />}
        {j && j.node.role === "main" && <RelayLink settings={settings} onChange={onChange} />}
        {j && <DataSync role={j.node.role} showToast={showToast} />}
        {j && <LocalMusic settings={settings} onChange={onChange} showToast={showToast} />}
        {j && j.node.role !== "backup" && <MediaUpload showToast={showToast} />}
      </fieldset>
    </div>
  );
}

const LIMITS = [25, 50, 100, 150, 300, 0];

function gb(b: number) {
  return b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`;
}

/** Subida de la música de la biblioteca a la nube, en segundo plano. */
function MediaUpload({ showToast }: { showToast: (m: string) => void }) {
  const [m, setM] = useState<MediaStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = () => void cloudMediaStatus().then((x) => alive && setM(x)).catch(() => undefined);
    tick();
    const t = window.setInterval(tick, 2000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);
  if (!m) return null;
  const set = (enabled: boolean, limit: number) =>
    void cloudMediaSet(enabled, limit).then(setM).catch((e) => showToast(String(e)));

  const left = Math.max(0, m.pendingBytes - m.uploadedBytes);
  const pct = m.pendingBytes > 0 ? Math.min(100, (m.uploadedBytes / m.pendingBytes) * 100) : m.phase === "done" ? 100 : 0;
  const eta = m.rateMbps > 0 && left > 0 ? Math.round((left * 8) / 1e6 / m.rateMbps / 60) : 0;
  const text: Record<MediaStatus["phase"], string> = {
    idle: "Sin empezar",
    hashing: `Preparando: huellas de ${m.hashed} de ${m.totalFiles} archivos (solo la primera vez)…`,
    checking: "Mirando qué falta en la nube…",
    uploading: `Subiendo ${m.uploadedFiles} de ${m.pendingFiles} · ${gb(m.uploadedBytes)} de ${gb(m.pendingBytes)}${m.rateMbps ? ` · ${m.rateMbps} Mb/s` : ""}${eta ? ` · quedan ~${eta >= 60 ? `${Math.floor(eta / 60)} h ${eta % 60} min` : `${eta} min`}` : ""}`,
    done: `Toda la música está en la nube (${m.totalFiles} archivos, ${gb(m.totalBytes)}). Lo nuevo se sube solo.`,
    paused: `En pausa${m.pendingFiles ? ` · subidos ${m.uploadedFiles} de ${m.pendingFiles}` : ""}`,
    error: `Error: ${m.error} (se reintenta solo)`,
    nomaster: "Este equipo no está unido al maestro",
  };
  return (
    <fieldset className="fieldset" style={{ marginTop: 12 }}>
      <legend>Música en la nube</legend>
      <Help>
        Sube la música de la biblioteca al maestro, en segundo plano y con la velocidad limitada para
        no quitarle ancho de banda a la emisión. Solo sube lo que falta, y si se pausa o se cierra el
        programa, sigue donde iba.
      </Help>
      <div className="field-row">
        <button type="button" className={m.enabled ? "btn" : "btn btn-accent"} onClick={() => set(!m.enabled, m.limitMbps)}>
          {m.enabled ? "Pausar" : m.uploadedFiles || m.hashed ? "Reanudar" : "Subir la música"}
        </button>
        <label className="field">
          <span className="field-label">
              Límite de ancho de banda <Help>Lo máximo que puede usar para subir y bajar música, para no quitarle internet a la emisión.</Help>
            </span>
          <select value={m.limitMbps} onChange={(e) => set(m.enabled, Number(e.target.value))}>
            {LIMITS.map((l) => (
              <option key={l} value={l}>
                {l ? `${l} Mb/s` : "Sin límite"}
              </option>
            ))}
          </select>
        </label>
      </div>
      {(m.enabled || m.phase !== "idle") && (
        <>
          <div style={{ height: 6, background: "var(--bg-2, #333)", borderRadius: 3, overflow: "hidden", margin: "8px 0 4px" }}>
            <div style={{ width: `${pct}%`, height: "100%", background: "var(--accent, #3fb950)", transition: "width .5s" }} />
          </div>
          <p className={m.phase === "error" ? "hint update-error" : "hint"}>{text[m.phase] ?? m.phase}</p>
          {m.phase === "uploading" && m.current && <p className="hint">↑ {m.current}</p>}
          {m.failed > 0 && <p className="hint update-error">{m.failed} archivos no se pudieron subir; se reintentarán en la próxima pasada.</p>}
        </>
      )}
    </fieldset>
  );
}

/** Sincronización de biblioteca, listas, programas, eventos y campañas. */
function DataSync({ role, showToast }: { role: string; showToast: (m: string) => void }) {
  const [x, setX] = useState<SyncStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = () => void cloudSyncStatus().then((v) => alive && setX(v)).catch(() => undefined);
    tick();
    const t = window.setInterval(tick, 2000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);
  if (!x) return null;
  const set = (enabled: boolean, download: SyncStatus["download"]) => {
    if (enabled && !x.enabled && role !== "main" && x.items === 0) {
      if (
        !window.confirm(
          "Este equipo no es el principal: la primera vez adopta los datos del maestro (biblioteca, listas, programas, eventos y campañas). Lo que tenga ahora se queda aquí, pero no se sube. ¿Seguir?",
        )
      )
        return;
    }
    void cloudSyncSet(enabled, download).then(setX).catch((e) => showToast(String(e)));
  };
  const when = x.lastAt ? new Date(x.lastAt * 1000).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  const text =
    x.phase === "off"
      ? "Desactivada"
      : x.phase === "syncing"
        ? "Sincronizando…"
        : x.phase === "ok"
          ? `Al día (${x.items} elementos) · última comprobación ${when}`
          : x.phase === "nomaster"
            ? "Este equipo no está unido al maestro"
            : `Error: ${x.error} (se reintenta solo)`;
  return (
    <fieldset className="fieldset" style={{ marginTop: 12 }}>
      <legend>Datos de la emisora</legend>
      <Help>
        Biblioteca, listas, programas, eventos y campañas, iguales en todos los equipos de la emisora.
        {role === "backup"
          ? " Este equipo es de relevo: recibe los cambios, pero no los manda."
          : " Lo que cambies aquí llega a los demás en segundos, y al revés."}{" "}
        La lista que está sonando en un equipo no se cambia desde otro.
      </Help>
      <div className="field-row">
        <button type="button" className={x.enabled ? "btn" : "btn btn-accent"} onClick={() => set(!x.enabled, x.download)}>
          {x.enabled ? "Detener la sincronización" : "Sincronizar con el maestro"}
        </button>
        <label className="field">
          <span className="field-label">
              Descarga de audio <Help>Qué canciones de la nube se copian en este equipo. Listas y eventos: solo lo que hace falta para emitir. Biblioteca completa: todo. Bajo demanda: cada canción cuando la abras.</Help>
            </span>
          <select value={x.download} onChange={(e) => set(x.enabled, e.target.value as SyncStatus["download"])}>
            <option value="needed">Listas y eventos</option>
            <option value="all">Biblioteca completa</option>
            <option value="none">Bajo demanda (cue y edición)</option>
          </select>
        </label>
      </div>
      <p className={x.phase === "error" ? "hint update-error" : "hint"}>{text}</p>
      {x.enabled && (x.sentTotal > 0 || x.receivedTotal > 0) && (
        <p className="hint">
          Desde que se abrió el programa: {x.sentTotal} cambios enviados, {x.receivedTotal} recibidos.
        </p>
      )}
      {x.dlPending > 0 && (
        <p className="hint">
          Bajando música: {x.dlDone} de {x.dlPending}
          {x.dlCurrent ? ` · ↓ ${x.dlCurrent}` : ""}
        </p>
      )}
      {x.dlError && <p className="hint update-error">{x.dlError}</p>}
    </fieldset>
  );
}

/** Qué es este equipo: emite o estación de trabajo. */
export function StationMode({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const ws = settings.stationMode === "workstation";
  return (
    <fieldset className="fieldset" style={{ marginTop: 12 }}>
      <legend>Este equipo</legend>
      <div className="field-row">
        <label className="field">
          <span className="field-label">
              Función <Help>Emite: el equipo suena, emite y lleva el AutoDJ y los eventos. Estación de trabajo: sirve para organizar y no saca nada al aire.</Help>
            </span>
          <select
            value={ws ? "workstation" : "broadcast"}
            onChange={(e) => onChange({ ...settings, stationMode: e.target.value as Settings["stationMode"] })}
          >
            <option value="broadcast">Emite (estudio o relevo)</option>
            <option value="workstation">Estación de trabajo (organiza, no emite)</option>
          </select>
        </label>
      </div>
      <p className="hint">
        {ws
          ? "Estación de trabajo: aquí se organizan la biblioteca, las playlists y los eventos, y se escucha lo que haga falta. No funcionan el AutoDJ, los eventos ni la emisión automática, para no cambiar las listas que suenan en el estudio."
          : "Este equipo emite: AutoDJ, eventos y emisión funcionan con normalidad."}
      </p>
    </fieldset>
  );
}

/** Carpeta de la música bajada de la nube, cuánto ocupa y liberar espacio. */
function LocalMusic({
  settings,
  onChange,
  showToast,
}: {
  settings: Settings;
  onChange: (s: Settings) => void;
  showToast: (m: string) => void;
}) {
  const [dir, setDir] = useState("");
  const [use, setUse] = useState<{ files: number; bytes: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => {
    void cloudMediaDir().then(setDir).catch(() => undefined);
    void cloudLocalUsage().then(setUse).catch(() => undefined);
  };
  useEffect(() => {
    refresh();
    const t = window.setInterval(refresh, 10000);
    return () => window.clearInterval(t);
  }, []);
  const change = async () => {
    const p = await pickFolder();
    if (!p) return;
    try {
      const d = await cloudSetMediaDir(p);
      onChange({ ...settings, cloudMediaDir: p });
      setDir(d);
      showToast("Carpeta cambiada. Lo ya bajado se mueve allí en segundo plano.");
    } catch (e) {
      showToast(String(e));
    }
  };
  const free = async () => {
    if (!window.confirm("¿Borrar de este equipo la música bajada de la nube? Tus archivos propios no se tocan. Lo que haga falta se vuelve a bajar solo.")) return;
    setBusy(true);
    try {
      const r = await cloudFreeSpace();
      showToast(`Liberados ${formatBytes(r.bytes)} (${r.files} archivos)`);
      refresh();
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className="fieldset" style={{ marginTop: 12 }}>
      <legend>Música bajada de la nube</legend>
      <Help>
        Las canciones que este equipo no tiene se bajan del maestro cuando hacen falta (al escucharlas, al editar sus
        cortes o al sonar) y se guardan aquí.
      </Help>
      <div className="field-row">
        <label className="field" style={{ flex: 1 }}>
          <span className="field-label">
              Carpeta <Help>Dónde se guardan las canciones bajadas de la nube.</Help>
            </span>
          <input type="text" readOnly value={dir} title={dir} />
        </label>
        <button type="button" className="btn" onClick={() => void change()}>
          Cambiar…
        </button>
      </div>
      <div className="field-row">
        <span className="hint">{use ? `Ocupa ${formatBytes(use.bytes)} (${use.files} archivos)` : "…"}</span>
        <button type="button" className="btn" disabled={busy || !use || use.files === 0} onClick={() => void free()}>
          Liberar espacio
        </button>
      </div>
    </fieldset>
  );
}

/** Emisión SRT que gestiona este apartado (una por equipo). */
const SRT_ID = "receptores-srt";

/**
 * Distribución a receptores SRT del maestro: un interruptor y listo. Crea (o
 * enciende) una emisión SRT en modo listener con clave automática; el maestro
 * se la pasa a los receptores dados de alta con su credencial.
 */
function SrtReceivers({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const streams = settings.streaming?.icecast ?? [];
  const cur = streams.find((x) => x.id === SRT_ID);
  const on = !!cur?.enabled;
  const save = (patch: Partial<IcecastStream>) => {
    const base: IcecastStream = cur ?? {
      id: SRT_ID,
      name: "Receptores SRT",
      protocol: "srt",
      srtMode: "listener",
      srtLatencyMs: 500,
      srtPassphrase: newSrtKey(),
      srtStreamId: "",
      srtPublicHost: "",
      srtBackupUrl: "",
      enabled: false,
      host: "",
      port: 9710,
      mount: "",
      username: "",
      password: "",
      tls: false,
      codec: "aac",
      bitrateKbps: 192,
      sampleRate: 48000,
      channels: 2,
      stationName: settings.radioName || "",
      description: "",
      genre: "",
      public: false,
    };
    const next = { ...base, ...patch };
    if (next.protocol !== "srt" || next.srtMode !== "listener") Object.assign(next, { protocol: "srt", srtMode: "listener" });
    if (!(next.srtPassphrase ?? "").trim()) next.srtPassphrase = newSrtKey();
    const list = cur ? streams.map((x) => (x.id === SRT_ID ? next : x)) : [...streams, next];
    onChange({ ...settings, streaming: { ...settings.streaming, icecast: list } });
  };
  const quality = cur ? `${cur.codec}:${cur.bitrateKbps}` : "aac:192";
  const auto = !!settings.streaming?.autoStart;
  return (
    <fieldset className="fieldset" style={{ marginTop: 12 }}>
      <legend>Distribución a receptores SRT</legend>
      <Help>
        Envía el programa por SRT a los equipos de tipo «Receptor SRT» del maestro (p. ej. el
        PC del centro emisor con OmniCaster Receptor). Al encenderlo se crea una emisión SRT en
        modo listener con clave de cifrado automática; el maestro les pasa la dirección, el
        puerto, la latencia y la clave, así que en el receptor solo hay que cargar su
        credencial (panel del maestro › Registrar un nodo › Papel «Receptor SRT»). Hay que abrir
        el puerto UDP en el router del estudio hacia este equipo. Sale con el resto de la
        emisión de audio («Emitir audio» o «Emitir al iniciar»). Un puerto atiende a un
        receptor: para varios, añade más emisiones SRT en Ajustes › Streaming.
      </Help>
      <label className="check-line" style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input type="checkbox" checked={on} onChange={(e) => save({ enabled: e.target.checked })} />
        Emitir a los receptores
      </label>
      {cur && (
        <div className="field-row" style={{ opacity: on ? 1 : 0.6 }}>
          <label className="field">
            <span className="field-label">
              Puerto UDP <Help>Puerto por el que se conectan los receptores. Tiene que estar abierto en el router del estudio.</Help>
            </span>
            <input
              type="number"
              min={1}
              max={65535}
              value={cur.port}
              onChange={(e) => save({ port: Math.max(1, Math.min(65535, Number(e.target.value) || 9710)) })}
            />
          </label>
          <label className="field">
            <span className="field-label">
              Dirección pública
              <Help>
                Tu dominio DDNS o IP fija (sin http:// ni puerto). Vacía: el maestro usa la IP
                pública desde la que le llega este equipo.
              </Help>
            </span>
            <input
              value={cur.srtPublicHost ?? ""}
              placeholder="La que vea el maestro"
              onChange={(e) => save({ srtPublicHost: e.target.value.trim() })}
            />
          </label>
          <label className="field">
            <span className="field-label">
              Calidad
              <Help>
                AAC 192 kbps suena casi igual que el original y va bien por cualquier conexión.
                MP2 256 kbps es el formato clásico de los enlaces a emisores. Cuanto más bitrate,
                más subida necesita el estudio.
              </Help>
            </span>
            <select
              value={quality}
              onChange={(e) => {
                const [codec, br] = e.target.value.split(":");
                save({ codec: codec as IcecastStream["codec"], bitrateKbps: Number(br) });
              }}
            >
              <option value="aac:128">AAC 128 kbps</option>
              <option value="aac:192">AAC 192 kbps</option>
              <option value="aac:256">AAC 256 kbps</option>
              <option value="mp2:256">MP2 256 kbps</option>
              <option value="mp2:384">MP2 384 kbps</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">
              Latencia
              <Help>
                Margen para recuperar paquetes perdidos por internet. 500 ms va bien casi
                siempre; súbela (1000–2000 ms) si el receptor tiene cortes.
              </Help>
            </span>
            <select value={cur.srtLatencyMs ?? 500} onChange={(e) => save({ srtLatencyMs: Number(e.target.value) })}>
              {[300, 500, 800, 1000, 1500, 2000].map((v) => (
                <option key={v} value={v}>{v} ms</option>
              ))}
            </select>
          </label>
        </div>
      )}
      {cur && (
          <label className="field" style={{ marginTop: 10, opacity: on ? 1 : 0.6, flexDirection: "column", alignItems: "stretch", gap: 4 }}>
            <span className="field-label">
              Backup de los receptores (failover)
              <Help>
                URL de un stream (Icecast, Shoutcast o HLS) que los receptores ponen si se corta
                la señal SRT; el maestro se la pasa a todos, sin tocar cada receptor. Mejor uno
                que no salga de este estudio (si cae la conexión del estudio, caerían los dos).
                Un receptor con su propio backup configurado usa el suyo.
              </Help>
            </span>
            <input
              value={cur.srtBackupUrl ?? ""}
              placeholder="http://servidor:8000/montaje (vacío: silencio)"
              onChange={(e) => save({ srtBackupUrl: e.target.value.trim() })}
            />
          </label>
      )}
      {on && (
        <p className="hint">
          Clave de cifrado automática (la reciben los receptores a través del maestro).{" "}
          {auto
            ? "Sale al arrancar OmniCaster, con «Emitir al iniciar»."
            : "Sale cuando pulses «Emitir audio»; para que salga siempre al arrancar, activa «Emitir al iniciar» en Ajustes › Streaming."}{" "}
          Si la emisión de audio ya estaba en marcha, reiníciala para incluirla.
        </p>
      )}
    </fieldset>
  );
}

/**
 * Estudio: si el maestro tiene un relevo (VPS) esperando, le manda la señal
 * solo. Aquí solo se ve el estado y se elige la calidad.
 */
function RelayLink({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const [offer, setOffer] = useState<RelayOffer | null>(null);
  useEffect(() => {
    let off: (() => void) | null = null;
    let alive = true;
    void invoke<RelayOffer | null>("relay_offer")
      .then((o) => alive && setOffer(o ?? null))
      .catch(() => undefined);
    void listen<RelayOffer | null>("relay://offer", (e) => setOffer(e.payload ?? null)).then((u) => {
      if (alive) off = u;
      else u();
    });
    return () => {
      alive = false;
      off?.();
    };
  }, []);
  const on = settings.relaySend !== false;
  return (
    <fieldset className="fieldset" style={{ marginTop: 12 }}>
      <legend>Relevo (VPS)</legend>
      <Help>
        Si un equipo de relevo unido al maestro (por ejemplo, un VPS) tiene activada «Relevo: señal del
        estudio», el maestro le dice a este estudio adónde llamar y con qué clave: la emisión SRT hacia
        el relevo se crea y se arranca sola, sin abrir puertos aquí. Mientras llega esta señal, el relevo
        la pone al aire; si se apaga este equipo o se corta la conexión, el relevo sigue con su
        programación.
      </Help>
      <label className="check-line" style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input type="checkbox" checked={on} onChange={(e) => onChange({ ...settings, relaySend: e.target.checked })} />
        Contribución automática al relevo
      </label>
      <p className="hint" role="status">
        {offer
          ? `Relevo: ${offer.name || "sin nombre"} (${offer.host}:${offer.port})${on ? " · la señal sale sola" : " · desactivado aquí"}`
          : "El maestro no tiene ningún relevo esperando señal."}
      </p>
      <label className="field">
        <span className="field-label">
          Códec de contribución
          <Help>PCM sin pérdida ocupa unos 1,5 Mbps de subida; AAC 256 kbps, si la conexión del estudio es justa.</Help>
        </span>
        <select value={settings.relayCodec ?? "pcm"} onChange={(e) => onChange({ ...settings, relayCodec: e.target.value === "aac" ? "aac" : "pcm" })}>
          <option value="pcm">PCM sin pérdida</option>
          <option value="aac">AAC 256 kbps</option>
        </select>
      </label>
    </fieldset>
  );
}
