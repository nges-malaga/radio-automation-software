import { MULTIBAND_FACTORY } from "./fxPresets";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { IconList } from "./icons";
import { invoke } from "@tauri-apps/api/core";
import { WindowControls } from "./components/WindowControls";
import {
  ColorBar,
  GATE_DEFAULT,
  InsertControls,
  newId,
  nextColor,
  type Device,
  PluginPicker,
  setVstHidden,
} from "./components/MixerControls";
import { onMeterTick, setStyle } from "./meterClock";
import { IS_LINUX, NDI_LICENSE, confirmAsk, vstCopyState, vstEditor, vstLatencies } from "./api";
import { beginDrag, registerDropZone, type DragPayload } from "./dnd";
import { callMain, onMainState, toolKind } from "./bridge";
import { TalkButton } from "./components/TalkButton";
import { SceneBar } from "./components/SceneBar";
import { currentScene, scenesOf, talkReady } from "./talkScenes";
import { diffSettings } from "./settingsPatch";
import { MandoTabsCtx } from "./platform";
import { mandoPfl as mandoPfl_, useMandoPfl } from "./mandoPfl";
import { GatePanel, type LiveMeter } from "./components/GatePanel";
import { SyncPanel } from "./components/SyncPanel";
import { FxPresetContext, FxPresets } from "./components/FxPresets";
import { levelerOf } from "./leveler";
import { COMP_DEFAULT, CompressorPanel, LevelerPanel, MaximizerPanel, MultibandPanel, VoicePanel } from "./components/DynPanels";
import { nativeDeviceOptions, nativeDevices, nativeInputs } from "./nativeEngine";
import { IA_DEVICE as IA_SEND, MAX_GAIN_DB, MIN_GAIN_DB } from "./mixer";
import type { AvSyncSettings, FxPreset, MixerAgc, MixerBus, MixerChannel, MixerSend, PluginSlot, Settings } from "./types";
import { AVSYNC_DEFAULT, avSyncDelay, busOutputs, MAXIMIZER_DEFAULT, MULTIBAND_DEFAULT, NET_INPUT_PREFIX, VOICE_DEFAULT } from "./types";
import type { SharedState } from "./SettingsWindow";
import { Help } from "./components/Help";
import { MatchMics } from "./components/MatchMics";
import { IS_MANDO } from "./platform";
import { IS_TOUCH } from "./mando/touch";
import { MandoListen } from "./mando/Listen";
import { createPortal } from "react-dom";

/**
 * Consola en su propia ventana, al estilo Pro Tools: una tira
 * vertical por canal y por bus con inserts, envios, entrada/salida,
 * pan, solo/silencio, fader largo con medidor y nombre con color.
 */

// ------------------------------------------------------------ escala del fader

const TAPER: [number, number][] = [
  [0, MIN_GAIN_DB],
  [0.18, -40],
  [0.28, -30],
  [0.4, -20],
  [0.55, -10],
  [0.75, 0],
  [1, MAX_GAIN_DB],
];

function posToDb(pos: number): number {
  const p = Math.max(0, Math.min(1, pos));
  for (let i = 1; i < TAPER.length; i += 1) {
    const [p1, d1] = TAPER[i];
    const [p0, d0] = TAPER[i - 1];
    if (p <= p1) return d0 + ((p - p0) / (p1 - p0)) * (d1 - d0);
  }
  return MAX_GAIN_DB;
}

function dbToPos(db: number): number {
  const d = Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, db));
  for (let i = 1; i < TAPER.length; i += 1) {
    const [p1, d1] = TAPER[i];
    const [p0, d0] = TAPER[i - 1];
    if (d <= d1) return p0 + ((d - d0) / (d1 - d0)) * (p1 - p0);
  }
  return 1;
}

function fmtDb(db: number): string {
  if (db <= MIN_GAIN_DB) return "−∞";
  const r = Math.round(db * 10) / 10;
  return `${r > 0 ? "+" : ""}${r.toFixed(1)}`;
}

/** Latencia de plugins de una tira (muestras): solo los activos y cargados. */
function pluginLatency(plugins: PluginSlot[] | undefined, lat: Record<string, number>): number {
  return (plugins ?? []).filter((p) => p.enabled && !p.off).reduce((a, p) => a + (lat[p.id] ?? 0), 0);
}

const ms = (samples: number) => `${(samples / 48).toFixed(samples < 4800 ? 1 : 0).replace(".", ",")} ms`;

/** Dos canales con la misma fuente (misma entrada y mismo canal de la tarjeta). */
function sameSource(a: MixerChannel, b: MixerChannel): boolean {
  if (a.input.kind !== b.input.kind) return false;
  if (a.input.kind === "app") return a.input.app === b.input.app;
  return a.input.deviceId !== "none" && a.input.deviceId === b.input.deviceId && (a.input.channel ?? 0) === (b.input.channel ?? 0);
}

/**
 * Latencia de un canal y si debe ir sincronizado con los demás:
 * - «debe»: comparte fuente con otro canal de distinta latencia (sonaría a eco o a fase).
 * - «conviene»: va más de 20 ms por detrás de otros canales (se nota con vídeo o con varios micros).
 * - «libre»: diferencia imperceptible.
 */
function latencyAdvice(ch: MixerChannel, all: MixerChannel[], lat: Record<string, number>) {
  const own = pluginLatency(ch.plugins, lat);
  const others = all.filter((o) => o.id !== ch.id);
  const maxOther = others.reduce((m, o) => Math.max(m, pluginLatency(o.plugins, lat)), 0);
  const syncMax = all.filter((o) => o.sync).reduce((m, o) => Math.max(m, pluginLatency(o.plugins, lat)), 0);
  const twin = others.find((o) => sameSource(ch, o) && pluginLatency(o.plugins, lat) !== own);
  const diff = Math.max(Math.abs(own - maxOther), own);
  let level: "debe" | "conviene" | "libre" = "libre";
  let why = `${ms(own)} de latencia: imperceptible, puede ir por libre.`;
  if (twin) {
    level = "debe";
    why = `Comparte fuente con «${twin.name}» y tienen distinta latencia: sin sincronizar sonará a eco o a fase.`;
  } else if (diff > 960) {
    level = "conviene";
    why = `Diferencia de ${ms(diff)} con otros canales: si se emiten juntos (vídeo, varios micros), sincronízalo.`;
  }
  const wait = ch.sync ? Math.max(0, syncMax - own) : 0;
  return { own, level, why, wait, show: own > 0 || !!ch.sync || all.some((o) => o.sync) || !!twin };
}

/**
 * Plugins VST3 de un canal o bus, uno por casilla. Doble clic: abre su
 * ventana. Clic derecho: bypass, desactivar, mover o quitar. La casilla
 * «+ FX» del final añade otro.
 */
function FxSlots({
  owner,
  plugins,
  isNative,
  onChange,
}: {
  /** "ch:<id>" o "bus:<id>": para arrastrar plugins entre canales */
  owner: string;
  plugins: PluginSlot[];
  isNative: boolean;
  onChange: (plugins: PluginSlot[]) => void;
}) {
  const [menu, setMenu] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const closeMenu = useCallback(() => setMenu(null), []);
  const patch = (id: string, change: Partial<PluginSlot>) =>
    onChange(plugins.map((x) => (x.id === id ? { ...x, ...change } : x)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= plugins.length) return;
    const next = plugins.slice();
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  const open = (p: PluginSlot) => {
    setErr("");
    if (p.off) {
      setErr("Está desactivado: actívalo para abrirlo.");
      setMenu(p.id);
      return;
    }
    void vstEditor(p).catch((e) => {
      setErr(String(e));
      setMenu(p.id);
    });
  };
  return (
    <>
      {plugins.map((p, i) => {
        const state = p.off ? "desactivado" : !p.enabled ? "bypass" : "activo";
        return (
          <div key={p.id} className="mx-fx-cell" data-drop-zone="mixer-fx" data-owner={owner} data-index={i}>
            <button
              type="button"
              className={`mx-slot ${p.off ? "mx-fx-off" : !p.enabled ? "mx-fx-bypass" : "mx-slot-on"}`}
              title={`${p.name} (${state})\nDoble clic: abrir · Clic derecho: opciones\nArrastrar: mover a otro canal (con Ctrl o Alt: copiar)`}
              onPointerDown={(e) => beginDrag(e, { kind: "fx", owner, slotId: p.id, label: p.name || "Plugin" })}
              onDoubleClick={() => open(p)}
              onContextMenu={(e) => {
                e.preventDefault();
                setErr("");
                setMenu(menu === p.id ? null : p.id);
              }}
            >
              <span className="mx-slot-name">{p.name || "Plugin"}</span>
              {!p.off && !p.enabled && <span className="mx-slot-val">BYP</span>}
            </button>
            <Pop open={menu === p.id} onClose={closeMenu}>
              <div className="mx-menu">
                <div className="mx-pop-title">{p.name}</div>
                <button type="button" disabled={p.off} onClick={() => { setMenu(null); open(p); }}>
                  Abrir ventana
                </button>
                <button type="button" disabled={p.off} onClick={() => { patch(p.id, { enabled: !p.enabled }); setMenu(null); }}>
                  {p.enabled ? "Bypass (dejar pasar sin procesar)" : "Quitar bypass"}
                </button>
                <button type="button" onClick={() => { patch(p.id, { off: !p.off }); setMenu(null); }}>
                  {p.off ? "Activar" : "Desactivar (no se carga)"}
                </button>
                <button type="button" disabled={i === 0} onClick={() => { move(i, -1); setMenu(null); }}>
                  Subir
                </button>
                <button type="button" disabled={i === plugins.length - 1} onClick={() => { move(i, 1); setMenu(null); }}>
                  Bajar
                </button>
                <button type="button" className="mx-menu-danger" onClick={() => { onChange(plugins.filter((x) => x.id !== p.id)); setMenu(null); }}>
                  Quitar
                </button>
                {err && <p className="mixer-insert-hint">{err}</p>}
              </div>
            </Pop>
          </div>
        );
      })}
      <div className="mx-fx-cell" data-drop-zone="mixer-fx" data-owner={owner} data-index={plugins.length}>
        <button
          type="button"
          className="mx-slot mx-fx-add"
          title="Añadir un plugin VST3"
          onClick={() => setMenu(menu === "add" ? null : "add")}
        >
          + FX
        </button>
        <Pop open={menu === "add"} onClose={closeMenu}>
          <PluginPicker
            isNative={isNative}
            onPick={(path, name) => {
              const id = `vst${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
              onChange([...plugins, { id, path, name, enabled: true }]);
              setMenu(null);
            }}
          />
        </Pop>
      </div>
    </>
  );
}

/** Asa para arrastrar un canal o bus y cambiarlo de sitio. */
function Grip({ label, onPointerDown }: { label: string; onPointerDown: (e: React.PointerEvent) => void }) {
  return (
    <div className="mx-grip" title={`Arrastrar para mover «${label}»`} aria-label={`Mover ${label}`} onPointerDown={onPointerDown}>
      <span />
    </div>
  );
}

type MonoMode = "off" | "sum" | "left" | "right";
/** Nombre de un canal de la tarjeta: los impares son el lado izquierdo de su par. */
const sideOf = (k: number) => (k % 2 === 1 ? "izquierdo" : "derecho");

/**
 * Entrada de un canal de tarjeta en una sola lista: un par en estéreo o un
 * canal suelto en mono (sale por los dos lados). Valor: "s:P" (par P) o
 * "m:K" (canal K en mono; "m:0" = los dos lados del 1-2 mezclados).
 */
function inputSel(mode: MonoMode, channel: number): string {
  if (mode === "off") return `s:${Math.max(1, channel)}`;
  // Ajustes antiguos: «solo izquierdo/derecho» del par 1-2 = canal 1 o 2 en mono.
  if (channel === 0 && mode === "left") return "m:1";
  if (channel === 0 && mode === "right") return "m:2";
  return `m:${channel}`;
}

function fmtPan(pan: number): string {
  const v = Math.round(pan * 100);
  if (v === 0) return "centro";
  return v < 0 ? `${-v}% izquierda` : `${v}% derecha`;
}

const SCALE_MARKS = [12, 6, 0, -5, -10, -20, -30, -40, -60];

// ------------------------------------------------------------ medidores

type MeterMap = Map<string, LiveMeter>;

/** Medidor estereo que se pinta solo (sin re-render de React). */
function StereoMeter({ store, id, muted = false }: { store: React.MutableRefObject<MeterMap>; id: string; muted?: boolean }) {
  const lRef = useRef<HTMLDivElement | null>(null);
  const rRef = useRef<HTMLDivElement | null>(null);
  const hlRef = useRef<HTMLDivElement | null>(null);
  const hrRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const shown = { l: 0, r: 0, hl: 0, hr: 0 };
    // Misma escala que el fader: las marcas de al lado valen para los dos.
    const frac = (v: number) => {
      if (v <= 0.000001) return 0;
      return dbToPos(20 * Math.log10(v));
    };
    return onMeterTick((_, dt) => {
      const f = dt / 16.7;
      const keep = Math.pow(0.92, f);
      const m = store.current.get(id);
      const stale = !m || performance.now() - m.at > 400;
      const tl = stale ? 0 : frac(m.l);
      const tr = stale ? 0 : frac(m.r);
      // Subida inmediata, caida suave; pico retenido que cae despacio.
      shown.l = tl > shown.l ? tl : shown.l * keep + tl * (1 - keep);
      shown.r = tr > shown.r ? tr : shown.r * keep + tr * (1 - keep);
      shown.hl = Math.max(shown.l, shown.hl - 0.004 * f);
      shown.hr = Math.max(shown.r, shown.hr - 0.004 * f);
      const hold = (v: number) => (v < 0.005 ? "translateY(calc(100% - 2px))" : `translateY(${((1 - v) * 100).toFixed(1)}%)`);
      setStyle(lRef.current, "transform", `scaleY(${shown.l < 0.002 ? 0 : shown.l.toFixed(3)})`);
      setStyle(rRef.current, "transform", `scaleY(${shown.r < 0.002 ? 0 : shown.r.toFixed(3)})`);
      setStyle(hlRef.current, "transform", hold(shown.hl));
      setStyle(hrRef.current, "transform", hold(shown.hr));
    });
  }, [store, id]);
  return (
    <div className={`mx-meter ${muted ? "mx-meter-muted" : ""}`} aria-hidden="true">
      <div className="mx-meter-ch">
        <div className="mx-meter-fill" ref={lRef} />
        <div className="mx-meter-hold" ref={hlRef} />
      </div>
      <div className="mx-meter-ch">
        <div className="mx-meter-fill" ref={rRef} />
        <div className="mx-meter-hold" ref={hrRef} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------ controles

function Fader({
  db,
  label,
  onLive,
  onCommit,
}: {
  db: number;
  label: string;
  onLive: (db: number) => void;
  onCommit: (db: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const value = drag ?? db;
  // Mando: el dedo mueve el fader desde donde está (no salta) y solo cuando el
  // gesto es vertical; si es horizontal, la consola se desplaza.
  const touch = useRef<{ x: number; y: number; pos: number; locked: boolean } | null>(null);
  const fromEvent = (e: React.PointerEvent) => {
    const rect = trackRef.current!.getBoundingClientRect();
    const t = touch.current;
    if (t) return posToDb(Math.max(0, Math.min(1, t.pos - (e.clientY - t.y) / rect.height)));
    return posToDb(1 - (e.clientY - rect.top) / rect.height);
  };
  const snap = (v: number) => (Math.abs(v) < 0.4 ? 0 : Math.round(v * 2) / 2);
  return (
    <div
      className="mx-fader"
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={`Volumen de ${label}`}
      aria-valuemin={MIN_GAIN_DB}
      aria-valuemax={MAX_GAIN_DB}
      aria-valuenow={value}
      aria-valuetext={`${fmtDb(value)} dB`}
      title="Doble clic: 0 dB"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        if (IS_MANDO) {
          touch.current = { x: e.clientX, y: e.clientY, pos: dbToPos(db), locked: false };
          return;
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        const v = snap(fromEvent(e));
        setDrag(v);
        onLive(v);
      }}
      onPointerMove={(e) => {
        const t = touch.current;
        if (t && !t.locked) {
          const dx = Math.abs(e.clientX - t.x);
          const dy = Math.abs(e.clientY - t.y);
          if (dx > 8 && dx > dy) {
            touch.current = null;
            return;
          }
          if (dy < 6) return;
          t.locked = true;
          t.y = e.clientY;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag(db);
          return;
        }
        if (drag === null) return;
        const v = snap(fromEvent(e));
        setDrag(v);
        onLive(v);
      }}
      onPointerUp={(e) => {
        const wasTouch = touch.current;
        if (drag === null) {
          touch.current = null;
          return;
        }
        const v = snap(fromEvent(e));
        touch.current = null;
        setDrag(null);
        if (!wasTouch || wasTouch.locked) onCommit(v);
      }}
      onPointerCancel={() => {
        touch.current = null;
        if (drag !== null) onCommit(drag);
        setDrag(null);
      }}
      onDoubleClick={() => onCommit(0)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 3 : 0.5;
        if (e.key === "ArrowUp") onCommit(Math.min(MAX_GAIN_DB, value + step));
        else if (e.key === "ArrowDown") onCommit(Math.max(MIN_GAIN_DB, value - step));
        else return;
        e.preventDefault();
      }}
    >
      <div className="mx-fader-slot" />
      {SCALE_MARKS.map((m) => (
        <span key={m} className="mx-fader-mark" style={{ bottom: `${dbToPos(m) * 100}%` }}>
          {m > 0 ? `+${m}` : m}
        </span>
      ))}
      <div className="mx-fader-cap" style={{ bottom: `${dbToPos(value) * 100}%` }} />
    </div>
  );
}

function PanKnob({ pan, onCommit }: { pan: number; onCommit: (pan: number) => void }) {
  const [drag, setDrag] = useState<{ y: number; start: number; v: number } | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const value = drag?.v ?? pan;
  const angle = value * 135;
  return (
    <div className="mx-pan">
      <div
        className="mx-knob"
        role="slider"
        tabIndex={0}
        aria-label="Pan"
        aria-valuemin={-100}
        aria-valuemax={100}
        aria-valuenow={Math.round(value * 100)}
        title={`Pan ${fmtPan(value)} · arrastra arriba/abajo · doble clic: centro`}
        onPointerDown={(e) => {
          // Mando: solo un gesto vertical mueve el pan; el horizontal desplaza la consola.
          if (IS_MANDO) {
            touch.current = { x: e.clientX, y: e.clientY };
            return;
          }
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag({ y: e.clientY, start: pan, v: pan });
        }}
        onPointerMove={(e) => {
          const t = touch.current;
          if (t && !drag) {
            const dx = Math.abs(e.clientX - t.x);
            const dy = Math.abs(e.clientY - t.y);
            if (dx > 8 && dx > dy) {
              touch.current = null;
              return;
            }
            if (dy < 6) return;
            touch.current = null;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDrag({ y: e.clientY, start: pan, v: pan });
            return;
          }
          if (!drag) return;
          const v = Math.max(-1, Math.min(1, drag.start + (drag.y - e.clientY) / 120));
          setDrag({ ...drag, v: Math.abs(v) < 0.04 ? 0 : v });
        }}
        onPointerUp={() => {
          touch.current = null;
          if (!drag) return;
          onCommit(drag.v);
          setDrag(null);
        }}
        onPointerCancel={() => {
          touch.current = null;
          if (drag) onCommit(drag.v);
          setDrag(null);
        }}
        onDoubleClick={() => onCommit(0)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowUp") onCommit(Math.min(1, pan + 0.05));
          else if (e.key === "ArrowLeft" || e.key === "ArrowDown") onCommit(Math.max(-1, pan - 0.05));
        }}
      >
        <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
          <circle cx="16" cy="16" r="12" className="mx-knob-body" />
          <line
            x1="16"
            y1="16"
            x2="16"
            y2="6"
            className="mx-knob-line"
            transform={`rotate(${angle} 16 16)`}
          />
        </svg>
      </div>
    </div>
  );
}

/** Ventanita anclada a la tira (inserts, envios, entrada/salida). */
function Pop({ open, onClose, children, wide }: { open: boolean; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      // Las ayudas (i) se abren fuera del panel: no lo cierran.
      if (t.closest?.(".help-pop")) return;
      if (!ref.current?.contains(t)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    // Mando: cierra el toque sobre el fondo difuminado (y no llega a lo de debajo).
    const t = IS_MANDO ? 0 : window.setTimeout(() => document.addEventListener("mousedown", onDoc), 0);
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  // Se coloca en la pantalla (position: fixed) hacia el lado con sitio:
  // a la derecha de su tira o, si no cabe, a la izquierda; y hacia arriba
  // si no cabe por debajo. Asi no lo recorta el borde de la ventana.
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!open || IS_MANDO) {
      setPos(null);
      return;
    }
    const place = () => {
      const el = ref.current;
      const anchor = el?.parentElement;
      if (!el || !anchor) return;
      const a = anchor.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = Math.min(el.offsetWidth, vw - 16);
      const h = Math.min(el.scrollHeight, vh - 16);
      // Al lado de su tira, hacia donde haya sitio: derecha o izquierda.
      let left = a.right - 2 + w <= vw - 8 ? a.right - 2 : a.left + 2 - w;
      if (left < 8 || left + w > vw - 8) left = a.left + 4;
      left = Math.max(8, Math.min(left, vw - w - 8));
      // Abajo de donde se pulsó si cabe; si no, lo más arriba que haga falta.
      let top = a.top + 30;
      if (top + h > vh - 8) top = vh - h - 8;
      top = Math.max(8, top);
      setPos((p) => (p && Math.abs(p.left - left) < 1 && Math.abs(p.top - top) < 1 ? p : { left, top }));
    };
    place();
    // El contenido puede crecer tras abrirse (medidores, perfiles,
    // secciones que aparecen): se vuelve a colocar al cambiar de tamaño.
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => place()) : null;
    if (ref.current) ro?.observe(ref.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  if (!open) return null;
  // En el iPad (mando): en el centro de la pantalla, con el fondo difuminado.
  if (IS_MANDO) {
    return createPortal(
      <div
        className="mx-pop-overlay"
        onPointerDown={(e) => e.target === e.currentTarget && e.preventDefault()}
        onClick={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
      >
        <div className={wide ? "mx-pop mx-pop-wide mx-pop-center" : "mx-pop mx-pop-center"} ref={ref}>
          <button type="button" className="mx-pop-x" aria-label="Cerrar" title="Cerrar" onClick={onClose}>
            ×
          </button>
          {children}
        </div>
      </div>,
      document.body,
    );
  }
  return (
    <div
      className={wide ? "mx-pop mx-pop-wide" : "mx-pop"}
      ref={ref}
      style={pos ? { position: "fixed", left: pos.left, top: pos.top, right: "auto" } : { visibility: "hidden" }}
    >
      <button type="button" className="mx-pop-x" aria-label="Cerrar" title="Cerrar (Esc)" onClick={onClose}>
        ×
      </button>
      {children}
    </div>
  );
}

// ------------------------------------------------------------ dispositivos

/** Si los medidores llegan con un hueco largo, se apunta en rendimiento.log
 * (junto a la causa que anota el motor) para saber de dónde viene el parón. */
let lastMeterAt = 0;
let lastGapNote = 0;
function noteGap(now: number) {
  const gap = now - lastMeterAt;
  lastMeterAt = now;
  if (gap > 400 && gap < 60_000 && now - lastGapNote > 5000 && document.visibilityState === "visible") {
    lastGapNote = now;
    void invoke("perf_note", { text: `Ventana de la consola: medidores recibidos con un hueco de ${Math.round(gap)} ms` }).catch(() => undefined);
  }
}

export interface NdiState {
  checked: boolean;
  available: boolean;
  error: string;
  sources: string[];
}
const NDI = "ndi:";
const NDI_NEW = "__ndi_new__";
const isNdi = (id: string | undefined) => !!id && id.startsWith(NDI);
const ndiLabel = (id: string) => `NDI: ${id.slice(NDI.length)}`;

/** Salidas NDI que ya usa la consola (para elegirlas también en otras tiras). */
function ndiOutputsOf(s: Settings): string[] {
  const ids = new Set<string>();
  for (const c of s.mixerChannels ?? []) if (c.output.kind === "device" && isNdi(c.output.id)) ids.add(c.output.id);
  for (const b of s.mixerBuses ?? []) for (const id of [b.outputDeviceId, ...(b.extraOutputIds ?? [])]) if (isNdi(id)) ids.add(id!);
  return [...ids];
}

/** Entradas NDI: las fuentes de la red y las que ya usa algún canal (aunque ahora no se vean). */
function withNdiInputs(inputs: Device[], s: Settings, ndi: NdiState | undefined): Device[] {
  if (!ndi) return inputs;
  const ids = new Set(ndi.sources.map((x) => NDI + x));
  for (const c of s.mixerChannels ?? []) if (isNdi(c.input.deviceId)) ids.add(c.input.deviceId);
  return [
    ...inputs,
    ...[...ids].map((id) => ({
      id,
      label: ndi.sources.includes(id.slice(NDI.length)) ? ndiLabel(id) : `${ndiLabel(id)} (no está en la red)`,
      kind: "audioinput" as const,
      channels: 2,
    })),
  ];
}

/** Nombre con el que la salida aparece en la red NDI (se cambia al salir del campo). */
function NdiNameField({ id, onRename }: { id: string; onRename: (id: string) => void }) {
  const [v, setV] = useState(id.slice(NDI.length));
  useEffect(() => setV(id.slice(NDI.length)), [id]);
  const commitName = () => {
    const name = v.replace(/\s+/g, " ").trim();
    if (name && NDI + name !== id) onRename(NDI + name);
    else setV(id.slice(NDI.length));
  };
  return (
    <label className="mixer-field" title="Así aparece en la red NDI (vMix, OBS, Studio Monitor…). Dos tiras con el mismo nombre se suman en la misma salida.">
      <span>Nombre NDI</span>
      <input
        value={v}
        maxLength={60}
        onChange={(e) => setV(e.target.value)}
        onBlur={commitName}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </label>
  );
}

/** Añade las entradas de red (otros estudios) a las de la tarjeta. */
function withNet(inputs: Device[], s: Settings | undefined, isNative: boolean): Device[] {
  const list = isNative ? (s?.netInputs ?? []) : [];
  if (!list.length) return inputs;
  return [...inputs, ...list.map((n) => ({ id: NET_INPUT_PREFIX + n.id, label: `Red: ${n.name || n.id}`, kind: "audioinput" as const, channels: 2 }))];
}

function useDevices(isNative: boolean) {
  const [inputs, setInputs] = useState<Device[]>([]);
  const [outputs, setOutputs] = useState<Device[]>([]);
  const [insertInputs, setInsertInputs] = useState<Device[]>([]);
  const [webInputs, setWebInputs] = useState<Device[]>([]);
  const [chanMap, setChanMap] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem("mx-in-channels") || "{}") as Record<string, number>;
    } catch {
      return {};
    }
  });
  const chanRef = useRef(chanMap);
  chanRef.current = chanMap;
  const refresh = useCallback(async () => {
    try {
      const list = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
      const ins: Device[] = [];
      const outs: Device[] = [];
      for (const d of list) {
        if (!d.deviceId) continue;
        if (d.kind === "audioinput")
          ins.push({
            id: d.deviceId,
            label: d.label || `Entrada ${ins.length + 1}`,
            kind: "audioinput",
            channels: chanRef.current[d.deviceId],
          });
        if (d.kind === "audiooutput" && d.deviceId !== "default")
          outs.push({ id: d.deviceId, label: d.label || `Salida ${outs.length + 1}`, kind: "audiooutput" });
      }
      setWebInputs(ins);
      if (isNative) {
        const names = await nativeInputs().catch(() => [] as string[]);
        setInsertInputs(nativeDeviceOptions(names, "audioinput"));
        // Con el motor nativo, los canales capturan las tarjetas por su nombre
        // del sistema; el par/canal se elige aparte en el canal.
        const pairs = new Map<string, number>();
        for (const n of names) {
          const m = /^(.*)#(\d+)$/.exec(n);
          const base = m ? m[1] : n;
          pairs.set(base, Math.max(pairs.get(base) ?? 1, m ? Number(m[2]) : 1));
        }
        setInputs(Array.from(pairs, ([id, p]) => ({ id, label: id, kind: "audioinput" as const, channels: p * 2 })));
      } else {
        setInputs(ins);
        setInsertInputs(ins);
      }
      if (isNative) {
        const names = await nativeDevices().catch(() => [] as string[]);
        setOutputs(nativeDeviceOptions(names, "audiooutput"));
      } else {
        setOutputs(outs);
      }
    } catch {
      /* sin dispositivos */
    }
  }, [isNative]);
  useEffect(() => {
    void refresh();
    const media = navigator.mediaDevices;
    media?.addEventListener?.("devicechange", refresh);
    return () => media?.removeEventListener?.("devicechange", refresh);
  }, [refresh]);
  const detect = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices?.getUserMedia?.({ audio: true });
      stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* sin permiso */
    }
    // Canales de cada entrada: se abre un instante pidiendo muchos y se lee lo que da.
    try {
      const list = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
      const found: Record<string, number> = { ...chanRef.current };
      for (const d of list) {
        if (d.kind !== "audioinput" || !d.deviceId || d.deviceId === "default") continue;
        try {
          const st = await navigator.mediaDevices.getUserMedia({
            audio: {
              deviceId: { exact: d.deviceId },
              channelCount: { ideal: 64 },
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            },
          });
          const n = st.getAudioTracks()[0]?.getSettings().channelCount;
          st.getTracks().forEach((t) => t.stop());
          if (n && n > 0) found[d.deviceId] = n;
        } catch {
          /* entrada ocupada o sin permiso */
        }
      }
      chanRef.current = found;
      setChanMap(found);
      try {
        localStorage.setItem("mx-in-channels", JSON.stringify(found));
      } catch {
        /* sin almacenamiento */
      }
    } catch {
      /* sin dispositivos */
    }
    await refresh();
  }, [refresh]);
  // Fuentes NDI de la red (motor nativo): se buscan al abrir y con «Detectar entradas».
  const [ndi, setNdi] = useState<NdiState>({ checked: false, available: false, error: "", sources: [] });
  const findNdi = useCallback(async () => {
    if (!isNative) return;
    try {
      const r = await invoke<{ available: boolean; error?: string | null; sources: string[] }>("ndi_native");
      setNdi({ checked: true, available: !!r.available, error: r.error ?? "", sources: r.sources ?? [] });
    } catch (e) {
      setNdi({ checked: true, available: false, error: String(e), sources: [] });
    }
  }, [isNative]);
  useEffect(() => {
    void findNdi();
  }, [findNdi]);
  const detectAll = useCallback(async () => {
    await detect();
    await findNdi();
  }, [detect, findNdi]);
  return { inputs, webInputs, insertInputs, outputs, detect: detectAll, ndi, findNdi };
}

// ------------------------------------------------------------ volver al panel

/** Mismo sitio que el botón de la consola en el panel (abajo a la derecha):
 *  vuelve al panel principal y esconde la consola. */
function BackToPanel() {
  const go = async () => {
    try {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const main = await WebviewWindow.getByLabel("main");
      await main?.unminimize().catch(() => undefined);
      await main?.show().catch(() => undefined);
      await main?.setFocus().catch(() => undefined);
      const me = getCurrentWindow();
      if (await me.isFullscreen().catch(() => false)) await me.setFullscreen(false).catch(() => undefined);
      await me.hide().catch(() => undefined);
    } catch {
      /* fuera de Tauri */
    }
  };
  return (
    <button type="button" className="mx-to-panel" onClick={() => void go()} title="Volver al panel" aria-label="Volver al panel">
      <IconList size={24} />
    </button>
  );
}

/** HABLAR en la consola: abajo a la derecha, junto al botón de volver al panel (como en el panel). */
function ConsoleTalk({ on, disabled }: { on: boolean; disabled: boolean }) {
  return (
    <div className="mx-talk">
      <TalkButton
        on={on}
        disabled={disabled}
        onSettings={IS_MANDO ? undefined : () => void callMain("openSettings", "talk").catch(() => undefined)}
        onToggle={(v) => void callMain("mandoDo", "talk", [v]).catch((e) => window.alert(e instanceof Error ? e.message : String(e)))}
      />
    </div>
  );
}

// ------------------------------------------------------------ altura de los faders (mando)

/** Mando: arrastrando el asa se cambia la altura de la zona de faders de todas las tiras. */
const FaderHCtx = createContext<((e: React.PointerEvent) => void) | null>(null);

function ResizeGrip() {
  const start = useContext(FaderHCtx);
  if (!start) return null;
  return <div className="mx-fh-grip" role="separator" aria-label="Altura de los faders" title="Arrastra para cambiar la altura de los faders" onPointerDown={start} />;
}

// ------------------------------------------------------------ PFL

/** Pantalla táctil: por dónde se oye su PFL, la escucha de Studio o una propia. */
function TouchPflSelect({ s, outputs }: { s: Settings; outputs: { id: string; label: string }[] }) {
  const cur = s.touch?.pflDeviceId ?? "";
  const list = outputs.filter((d) => !["default", "streaming", "none", IA_SEND, s.pflDeviceId ?? ""].includes(d.id));
  const studio = outputs.find((d) => d.id === s.pflDeviceId)?.label;
  // La elegida no está conectada: se dice, en vez de aparentar «Como Studio».
  const lost = !!cur && cur !== s.pflDeviceId && !list.some((d) => d.id === cur);
  return (
    <label className="mando-pfl" title="Por dónde se oye el PFL de esta pantalla">
      PFL
      <select aria-label="Salida de escucha (PFL) de esta pantalla" value={lost || list.some((d) => d.id === cur) ? cur : ""} onChange={(e) => void callMain("mandoDo", "touch-pfl", [e.target.value]).catch(() => undefined)}>
        <option value="">Como Studio{studio ? ` (${studio})` : s.pflDeviceId ? "" : " (sin escucha elegida)"}</option>
        {lost && <option value={cur}>Salida no conectada</option>}
        {list.map((d) => (
          <option key={d.id} value={d.id}>
            {d.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Escucha PFL de este dispositivo (Studio o cada mando): qué tiras se oyen. */
type PflApi = { on: (key: string) => boolean; toggle: (key: string) => void; disabled?: string };
const PflCtx = createContext<PflApi | null>(null);

function PflButton({ k, label }: { k: string; label: string }) {
  const pfl = useContext(PflCtx);
  if (!pfl) return null;
  const on = pfl.on(k);
  return (
    <div className="mx-buttons">
      <button
        type="button"
        className={`mx-btn mx-pfl ${on ? "mx-on" : ""}`}
        aria-pressed={on}
        disabled={!!pfl.disabled && !on}
        title={pfl.disabled || `PFL: escucha de «${label}» pre-fader, sin afectar al aire`}
        onClick={() => pfl.toggle(k)}
      >
        PFL
      </button>
    </div>
  );
}

// ------------------------------------------------------------ ventana

/** Escucha de este mando (se mantiene al recargar la página). */
const MANDO_ID = (() => {
  if (!IS_MANDO) return "";
  try {
    let id = localStorage.getItem("omnicaster.mando.id");
    if (!id) {
      id = `mando-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem("omnicaster.mando.id", id);
    }
    return id;
  } catch {
    return `mando-${Math.random().toString(36).slice(2, 10)}`;
  }
})();

/** Quién pide los medidores (la ventana de la consola o cada mando). */
const METER_WHO = IS_MANDO ? MANDO_ID : "local";

export function MixerWindow() {
  const mandoTabs = useContext(MandoTabsCtx);
  const [shared, setShared] = useState<SharedState | null>(null);
  const lastLocalEdit = useRef(0);
  const resync = useRef(0);
  const meters = useRef<MeterMap>(new Map());
  const settingsRef = useRef<Settings | null>(null);
  settingsRef.current = shared?.settings ?? null;

  useEffect(() => {
    const offs: Array<Promise<() => void>> = [];
    offs.push(
      onMainState<SharedState>((s) =>
        setShared((prev) =>
          prev && Date.now() - lastLocalEdit.current < 800 ? { ...s, settings: prev.settings } : s,
        ),
      ),
    );
    type M = (Omit<LiveMeter, "at"> & { key: string })[];
    const take = (list: M) => {
      const now = performance.now();
      noteGap(now);
      for (const { key, ...m } of list) meters.current.set(key, { ...m, at: now });
    };
    offs.push(listen<M>("engine://meters", (e) => take(e.payload)));
    offs.push(listen<M>("mixer://meters", (e) => take(e.payload)));
    void callMain<SharedState>("getState").then(setShared).catch(() => undefined);
    const ask = (on: boolean) => void callMain("meters", on, METER_WHO).catch(() => undefined);
    ask(!document.hidden || IS_MANDO);
    // Consola escondida («Volver al panel»): el motor deja de mandar medidores.
    const seen = () => ask(!document.hidden || IS_MANDO);
    document.addEventListener("visibilitychange", seen);
    // El mando repite la petición: si se cierra sin avisar, Studio deja de
    // mandar medidores al poco.
    const beat = IS_MANDO ? window.setInterval(() => void callMain("meters", true, METER_WHO).catch(() => undefined), 8000) : 0;
    const off = () => void callMain("meters", false, METER_WHO).catch(() => undefined);
    window.addEventListener("beforeunload", off);
    return () => {
      window.clearInterval(beat);
      off();
      window.removeEventListener("beforeunload", off);
      document.removeEventListener("visibilitychange", seen);
      for (const o of offs) void o.then((fn) => fn());
    };
  }, []);

  const commit = useCallback((next: Settings) => {
    lastLocalEdit.current = Date.now();
    const prev = settingsRef.current;
    settingsRef.current = next;
    setShared((cur) => (cur ? { ...cur, settings: next } : cur));
    // Solo lo que ha cambiado: el resto puede haberlo tocado ya otra ventana.
    void (prev ? callMain("patchSettings", diffSettings(prev, next)) : callMain("updateSettings", next)).catch(() => undefined);
    // Lo que llegara mientras se movía un control no se aplicó: se pide después.
    window.clearTimeout(resync.current);
    resync.current = window.setTimeout(() => void callMain<SharedState>("getState").then(setShared).catch(() => undefined), 900);
  }, []);

  const s = shared?.settings;
  const isNative = s?.audioEngine === "native";
  const { inputs, webInputs, insertInputs, outputs, detect, ndi, findNdi } = useDevices(!!isNative);

  // PFL: en Studio, el del estudio (lo guarda la ventana principal); en el
  // mando, el suyo propio, que solo suena en este dispositivo al escuchar.
  const mp = useMandoPfl();
  const mandoPfl = mp.keys;
  const listening = mp.listening;
  const setMandoPfl = mandoPfl_.setKeys;
  const setListening = mandoPfl_.setListening;
  const studioPfl = shared?.pfl ?? [];
  const pflKeys = IS_TOUCH ? shared?.touchPfl ?? [] : IS_MANDO ? mandoPfl : studioPfl;
  useEffect(() => {
    if (!IS_MANDO || !listening) return;
    void invoke("engine_pfl", { id: MANDO_ID, keys: mandoPfl, master: true }).catch(() => undefined);
  }, [mandoPfl, listening]);
  const pflApi: PflApi = {
    on: (k) => pflKeys.includes(k),
    toggle: (k) => {
      const next = pflKeys.includes(k) ? pflKeys.filter((x) => x !== k) : [...pflKeys, k];
      if (IS_TOUCH) {
        setShared((prev) => (prev ? { ...prev, touchPfl: next } : prev));
        void callMain("touchPfl", next).catch(() => undefined);
      } else if (IS_MANDO) setMandoPfl(next);
      else {
        setShared((prev) => (prev ? { ...prev, pfl: next } : prev));
        void callMain("pfl", next).catch(() => undefined);
      }
    },
    disabled: IS_TOUCH
      ? s?.pflDeviceId || s?.touch?.pflDeviceId ? undefined : "Elige arriba por dónde se oye el PFL"
      : IS_MANDO
      ? listening ? undefined : "Pulsa «Escuchar» (arriba) para oír el PFL en este dispositivo"
      : s?.pflDeviceId ? undefined : "Elige arriba la salida de escucha (cascos) para usar el PFL",
  };

  if (!s) {
    return (
      <div className="tool-window">
        <MixerTitle />
        <div className="tool-loading">Conectando con OmniCaster…</div>
      </div>
    );
  }

  return (
    <PflCtx.Provider value={isNative ? pflApi : null}>
      <div className="tool-window mx-window">
        {!IS_MANDO && <MixerTitle />}
        {!IS_MANDO && <BackToPanel />}
        {!IS_MANDO && toolKind() === "mixer" && <ConsoleTalk on={!!shared?.settings?.talkActive} disabled={currentScene(shared?.settings) === "manual"} />}
        <MixerBoard
          lead={IS_MANDO ? <>{mandoTabs}{isNative && (IS_TOUCH ? <TouchPflSelect s={s} outputs={outputs} /> : <MandoListen listening={listening} onToggle={setListening} />)}</> : undefined}
          s={s}
          commit={commit}
          meters={meters}
          isNative={!!isNative}
          inputs={withNdiInputs(withNet(inputs, s, !!isNative), s, isNative ? ndi : undefined)}
          webInputs={webInputs}
          insertInputs={insertInputs}
          outputs={outputs}
          onDetect={detect}
          ndi={isNative ? ndi : undefined}
          onNdiInstalled={findNdi}
        />
      </div>
    </PflCtx.Provider>
  );
}

/** La misma consola, dentro de Ajustes → Sonido. */
export function MixerEmbedded({ settings, onChange }: { settings: Settings; onChange: (next: Settings) => void }) {
  const meters = useRef<MeterMap>(new Map());
  const isNative = settings.audioEngine === "native";
  const { inputs, webInputs, insertInputs, outputs, detect, ndi, findNdi } = useDevices(isNative);
  useEffect(() => {
    const offs: Array<Promise<() => void>> = [];
    type M = (Omit<LiveMeter, "at"> & { key: string })[];
    const take = (list: M) => {
      const now = performance.now();
      noteGap(now);
      for (const { key, ...m } of list) meters.current.set(key, { ...m, at: now });
    };
    offs.push(listen<M>("engine://meters", (e) => take(e.payload)));
    offs.push(listen<M>("mixer://meters", (e) => take(e.payload)));
    void callMain("meters", true).catch(() => undefined);
    return () => {
      void callMain("meters", false).catch(() => undefined);
      for (const o of offs) void o.then((fn) => fn());
    };
  }, []);
  return (
    <div className="mx-embedded mx-window">
      <MixerBoard
        s={settings}
        commit={onChange}
        meters={meters}
        isNative={isNative}
        inputs={withNdiInputs(withNet(inputs, settings, isNative), settings, isNative ? ndi : undefined)}
        webInputs={webInputs}
        insertInputs={insertInputs}
        outputs={outputs}
        onDetect={detect}
        ndi={isNative ? ndi : undefined}
        onNdiInstalled={findNdi}
      />
    </div>
  );
}

const APP_NAMES = { music: "Música", preview: "Cue", call: "Llamadas" } as const;

function MixerBoard({
  s,
  commit,
  meters,
  isNative,
  inputs,
  webInputs,
  insertInputs,
  outputs: outputsRaw,
  onDetect,
  lead,
  ndi,
  onNdiInstalled,
}: {
  lead?: ReactNode;
  ndi?: NdiState;
  onNdiInstalled?: () => void;
  s: Settings;
  commit: (next: Settings) => void;
  meters: React.MutableRefObject<MeterMap>;
  isNative: boolean;
  inputs: Device[];
  webInputs: Device[];
  insertInputs: Device[];
  outputs: Device[];
  onDetect: () => void;
}) {
  const channels = s.mixerChannels ?? [];
  // Salidas NDI en uso: se ofrecen en todas las tiras junto a las tarjetas.
  const outputs = useMemo(
    () => (ndi ? [...outputsRaw, ...ndiOutputsOf(s).map((id) => ({ id, label: ndiLabel(id), kind: "audiooutput" as const }))] : outputsRaw),
    [outputsRaw, s, ndi],
  );
  const [ndiBusy, setNdiBusy] = useState("");
  const installNdi = async () => {
    if (IS_LINUX && !(await confirmAsk(NDI_LICENSE, "Aceptar e instalar"))) return;
    setNdiBusy("Descargando NDI…");
    try {
      const msg = await invoke<string>("ndi_install_runtime");
      setNdiBusy(msg);
      onNdiInstalled?.();
    } catch (e) {
      setNdiBusy(String(e));
    }
  };
  const buses = s.mixerBuses ?? [];
  setVstHidden(s.vst?.hidden);
  const fxCtx = {
    presets: s.fxPresets ?? [],
    onPresets: (fxPresets: FxPreset[]) => commit({ ...s, fxPresets }),
    scenes: talkReady(s) ? scenesOf(s.talk) : [],
    scene: currentScene(s),
    sceneFx: s.talk?.sceneFx,
    // Lo escribe la ventana principal: las escenas guardan ahí sus niveles a la vez.
    onSceneFx: (...a: [string, string, string, string]) =>
      void callMain("mandoDo", "scene-fx", a).catch((e) => window.alert(e instanceof Error ? e.message : String(e))),
  };
  // Latencia de los plugins (motor nativo): se mira cada 2 s.
  const [matching, setMatching] = useState(false);
  // Mando: efectos recogidos (solo los activos) y herramientas en la rueda.
  const [fxOpen, setFxOpen] = useState(() => IS_MANDO && localStorage.getItem("omnicaster.mando.fx") === "1");
  const [toolsOpen, setToolsOpen] = useState(false);
  const [faderH, setFaderH] = useState(() => {
    const v = Number(localStorage.getItem("omnicaster.mando.faderH"));
    return Number.isFinite(v) && v > 0 ? v : 300;
  });
  useEffect(() => {
    if (IS_MANDO) localStorage.setItem("omnicaster.mando.faderH", String(Math.round(faderH)));
  }, [faderH]);
  const startResize = useMemo(
    () =>
      IS_MANDO
        ? (e: React.PointerEvent) => {
            e.preventDefault();
            const y0 = e.clientY;
            const h0 = faderH;
            // Todo el alto menos los botones, el nombre y la cifra.
            const maxH = Math.max(120, (stripsRef.current?.clientHeight ?? 600) - 150);
            const move = (ev: PointerEvent) => setFaderH(Math.max(0, Math.min(maxH, h0 - (ev.clientY - y0))));
            const up = () => {
              window.removeEventListener("pointermove", move);
              window.removeEventListener("pointerup", up);
              window.removeEventListener("pointercancel", up);
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
            window.addEventListener("pointercancel", up);
          }
        : null,
    [faderH],
  );
  useEffect(() => {
    if (IS_MANDO) localStorage.setItem("omnicaster.mando.fx", fxOpen ? "1" : "0");
  }, [fxOpen]);
  const [lat, setLat] = useState<Record<string, number>>({});
  const anyPlugins = channels.some((c) => (c.plugins ?? []).length > 0) || buses.some((b) => (b.plugins ?? []).length > 0);
  useEffect(() => {
    if (!isNative || !anyPlugins) {
      setLat({});
      return;
    }
    const tick = () => void vstLatencies().then(setLat).catch(() => undefined);
    tick();
    const t = window.setInterval(tick, 2000);
    return () => window.clearInterval(t);
  }, [isNative, anyPlugins]);
  // Todas las tiras con la cabecera igual de alta: los faders quedan alineados
  // aunque una tira tenga mas envios, plugins o ranuras que otra.
  const stripsRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const root = stripsRef.current;
    if (!root) return;
    const tops = Array.from(root.querySelectorAll<HTMLElement>(".mx-top"));
    for (const t of tops) t.style.minHeight = "";
    const max = Math.max(0, ...tops.map((t) => t.offsetHeight));
    for (const t of tops) t.style.minHeight = `${max}px`;
  });
  // Motor nativo: las entradas guardadas con el id del WebView se pasan al
  // nombre de la tarjeta en el sistema (mismo nombre que ve Windows).
  useEffect(() => {
    if (!isNative || inputs.length === 0 || webInputs.length === 0) return;
    const names = new Set(inputs.map((d) => d.id));
    const clean = (l: string) => l.replace(/^(Predeterminado|Default|Comunicaciones|Communications)\s*-\s*/i, "").trim();
    let changed = false;
    const next = channels.map((c) => {
      if (c.input.kind !== "device") return c;
      const id = c.input.deviceId;
      if (!id || id === "none" || id === "default" || names.has(id)) return c;
      const web = webInputs.find((d) => d.id === id);
      const label = web ? clean(web.label) : "";
      if (!label || !names.has(label)) return c;
      changed = true;
      return { ...c, input: { ...c.input, deviceId: label } };
    });
    if (changed) commit({ ...s, mixerChannels: next });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNative, inputs, webInputs]);
  const patchChannel = (id: string, patch: Partial<MixerChannel>) =>
    commit({ ...s, mixerChannels: channels.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  const patchBus = (id: string, patch: Partial<MixerBus>) =>
    commit({ ...s, mixerBuses: buses.map((b) => (b.id === id ? { ...b, ...patch } : b)) });

  const addChannel = (app: "music" | "preview" | "call" = "music", named = false) =>
    commit({
      ...s,
      mixerChannels: [
        ...channels,
        {
          id: newId(),
          name: named ? APP_NAMES[app] : `Canal ${channels.length + 1}`,
          color: nextColor(channels.length),
          // Un canal nuevo no tiene entrada ni salida hasta que se elijan;
          // los de aplicacion (musica, cue, llamadas) salen ya conectados.
          input: named ? { kind: "app", app, deviceId: "" } : { kind: "device", app: "", deviceId: "none" },
          output: !named
            ? { kind: "device", id: "none" }
            : buses[0]
              ? { kind: "bus", id: buses[0].id }
              : { kind: "device", id: "default" },
          gainDb: 0,
          muted: false,
        },
      ],
    });
  const addBus = () =>
    commit({
      ...s,
      mixerBuses: [
        ...buses,
        {
          id: newId(),
          name: `Bus ${buses.length + 1}`,
          color: nextColor(channels.length + buses.length + 1),
          outputDeviceId: "default",
          gainDb: 0,
          muted: false,
        },
      ],
    });
  const removeChannel = (id: string) => commit({ ...s, mixerChannels: channels.filter((c) => c.id !== id) });

  // Arrastrar: canales y buses para ordenarlos; plugins entre canales/buses
  // (mover, o copiar con Ctrl/Alt: la copia lleva los mismos ajustes).
  const dndRef = useRef({ s, channels, buses, commit });
  dndRef.current = { s, channels, buses, commit };
  useEffect(() => {
    const strips = registerDropZone("mixer-strip", {
      accepts: (p: DragPayload, el) => p.kind === "strip" && p.group === el.dataset.group && p.id !== el.dataset.stripId,
      drop: (p, el, pos) => {
        if (p.kind !== "strip") return;
        const { s, channels, buses, commit } = dndRef.current;
        const r = el.getBoundingClientRect();
        const after = pos.x > r.left + r.width / 2;
        const reorder = <T extends { id: string }>(list: T[]): T[] => {
          const from = list.findIndex((x) => x.id === p.id);
          if (from < 0) return list;
          const copy = list.slice();
          const [item] = copy.splice(from, 1);
          let to = copy.findIndex((x) => x.id === el.dataset.stripId);
          if (to < 0) return list;
          if (after) to += 1;
          copy.splice(to, 0, item);
          return copy;
        };
        if (p.group === "chan") commit({ ...s, mixerChannels: reorder(channels) });
        else commit({ ...s, mixerBuses: reorder(buses) });
      },
    });
    const fx = registerDropZone("mixer-fx", {
      accepts: (p: DragPayload) => p.kind === "fx",
      drop: (p, el, pos) => {
        if (p.kind !== "fx") return;
        const { s, channels, buses, commit } = dndRef.current;
        const target = el.dataset.owner ?? "";
        let at = Number(el.dataset.index ?? 0);
        const listOf = (owner: string): PluginSlot[] => {
          const [kind, id] = [owner.slice(0, owner.indexOf(":")), owner.slice(owner.indexOf(":") + 1)];
          return ((kind === "ch" ? channels.find((c) => c.id === id) : buses.find((b) => b.id === id))?.plugins ?? []).slice();
        };
        const src = listOf(p.owner);
        const from = src.findIndex((x) => x.id === p.slotId);
        if (from < 0) return;
        const slot = src[from];
        const lists = new Map<string, PluginSlot[]>();
        let copied: Promise<void> = Promise.resolve();
        if (pos.copy) {
          const id = `vst${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
          // Los ajustes se copian antes de que la consola cargue la copia.
          copied = vstCopyState(slot.id, id).catch(() => undefined);
          const dst = target === p.owner ? src : listOf(target);
          dst.splice(Math.min(at, dst.length), 0, { ...slot, id });
          lists.set(target, dst);
        } else if (target === p.owner) {
          if (at === from || at === from + 1) return;
          src.splice(from, 1);
          if (at > from) at -= 1;
          src.splice(at, 0, slot);
          lists.set(target, src);
        } else {
          src.splice(from, 1);
          const dst = listOf(target);
          dst.splice(Math.min(at, dst.length), 0, slot);
          lists.set(p.owner, src);
          lists.set(target, dst);
        }
        const forOwner = (kind: string, id: string) => lists.get(`${kind}:${id}`);
        void copied.then(() =>
          commit({
            ...s,
            mixerChannels: channels.map((c) => (forOwner("ch", c.id) ? { ...c, plugins: forOwner("ch", c.id) } : c)),
            mixerBuses: buses.map((b) => (forOwner("bus", b.id) ? { ...b, plugins: forOwner("bus", b.id) } : b)),
          }),
        );
      },
    });
    return () => {
      strips();
      fx();
    };
  }, []);
  const removeBus = (id: string) =>
    commit({
      ...s,
      mixerBuses: buses.filter((b) => b.id !== id),
      mixerChannels: channels.map((c) => ({
        ...c,
        output: c.output.kind === "bus" && c.output.id === id ? { kind: "device", id: "default" } : c.output,
        sends: (c.sends ?? []).filter((x) => x.busId !== id),
      })),
      monitorBusId: s.monitorBusId === id ? "" : s.monitorBusId,
    });

  const usedApps = new Set(
    channels.filter((c) => c.input.kind === "app").map((c) => (c.input.app || "music") as string),
  );
  const missingApps = (["music", "preview", "call"] as const).filter((a) => !usedApps.has(a));
  const toStream = (id: string) => (id || "").trim().toLowerCase() === "streaming";
  const streamFeeds = [
    ...channels.filter((c) => c.output.kind === "device" && toStream(c.output.id)).map((c) => `canal ${c.name}`),
    ...buses.filter((b) => busOutputs(b).some(toStream)).map((b) => `bus ${b.name}`),
  ];
  const masterDb = s.masterVolume <= 0.001 ? MIN_GAIN_DB : 20 * Math.log10(s.masterVolume);

  const desk = !IS_MANDO && toolKind() === "mixer";
  const toolButtons = (
    <>
      <button type="button" className="btn btn-sm" onClick={() => addChannel()}>
        + Canal
      </button>
      <button type="button" className="btn btn-sm" onClick={addBus}>
        + Bus
      </button>
      <button type="button" className="btn btn-sm" title="Pide permiso para ver los nombres de las entradas y vuelve a buscar tarjetas" onClick={onDetect}>
        Detectar entradas
      </button>
      {isNative && (
        <button type="button" className="btn btn-sm" title="Mide la voz de cada locutor y deja todos los micros al mismo nivel y con el mismo color" onClick={() => setMatching(true)}>
          Igualar micros
        </button>
      )}
      {ndi?.checked && !ndi.available && !IS_MANDO && (
        <button
          type="button"
          className="btn btn-sm"
          title="Para usar NDI (entradas y salidas de audio por la red) hace falta el NDI Runtime gratuito de NDI. Se descarga de la web de NDI; en Windows pedirá permiso para instalarlo."
          disabled={!!ndiBusy && ndiBusy.endsWith("…")}
          onClick={() => void installNdi()}
        >
          Instalar NDI
        </button>
      )}
    </>
  );
  const engineSel = !IS_MANDO && (
    <label className="mx-engine" title="Nativo: todo el audio (música, entradas, cue, llamadas) se mezcla en OmniCaster y va a las tarjetas por su nombre del sistema. Web: el motor de la ventana (solo estéreo por tarjeta).">
      Motor{" "}
      <select
        value={isNative ? "native" : "web"}
        aria-label="Motor de audio"
        onChange={(e) => {
          const next = e.target.value === "native" ? "native" : "web";
          void confirmAsk("Cambiar de motor detiene la reproducción. ¿Continuar? (No lo cambies en pleno directo.)", "Cambiar").then((ok) => {
            if (ok) commit({ ...s, audioEngine: next });
          });
        }}
      >
        <option value="native">Nativo</option>
        <option value="web">Web</option>
      </select>
    </label>
  );
  const pflSel = isNative && !IS_MANDO && (
    <label
      className="mx-engine"
      title="Escucha (PFL) del estudio: por dónde se oyen las tiras con PFL pulsado, antes del fader y sin tocar el aire. Sin ningún PFL pulsado lleva el Master. Normalmente, los cascos o la tarjeta de preescucha."
    >
      Escucha (PFL){" "}
      <select value={s.pflDeviceId ?? ""} onChange={(e) => commit({ ...s, pflDeviceId: e.target.value })}>
        <option value="">Sin escucha</option>
        {outputs
          .filter((d) => d.id !== "default" && d.id !== "streaming" && d.id !== "none" && d.id !== IA_SEND)
          .map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
      </select>
    </label>
  );
  return (
    <FxPresetContext.Provider value={fxCtx}>
    <FaderHCtx.Provider value={startResize}>
    <div
      className={`mx-board ${IS_MANDO && !fxOpen ? "mx-compact" : ""} ${IS_MANDO && faderH < 40 ? "mx-nofader" : ""} ${desk ? "mx-desk" : ""}`}
      style={IS_MANDO ? ({ "--mx-fh": `${faderH}px` } as React.CSSProperties) : undefined}
    >
      {matching && <MatchMics s={s} commit={commit} onClose={() => setMatching(false)} />}
      <div className="mx-bar">
        {lead}
        {talkReady(s) && (
          <SceneBar
            scenes={scenesOf(s.talk)}
            scene={currentScene(s)}
            onNew={(n) => void callMain("mandoDo", "scene-new", [n]).catch((e) => window.alert(e instanceof Error ? e.message : String(e)))}
            onRecall={(k) => void callMain("mandoDo", "scene", [k]).catch((e) => window.alert(e instanceof Error ? e.message : String(e)))}
          />
        )}
        {IS_MANDO && (
          <>
            <span className="mx-bar-fill" />
            <button
              type="button"
              className={`btn btn-sm ${fxOpen ? "btn-accent" : ""}`}
              title="Muestra todas las ranuras de proceso (insert, FX y envíos). Recogido solo se ven las activas."
              onClick={() => setFxOpen((v) => !v)}
            >
              FX {fxOpen ? "▴" : "▾"}
            </button>
          </>
        )}
        {IS_MANDO || desk ? (
          // Mando y consola de Studio: las herramientas y ajustes, en la rueda.
          <span className="mx-gear-wrap">
            <button
              type="button"
              className={`btn btn-sm mx-gear ${toolsOpen ? "btn-accent" : ""}`}
              aria-label="Herramientas y ajustes de la consola"
              title="Herramientas y ajustes de la consola"
              onClick={() => setToolsOpen((v) => !v)}
            >
              ⚙
            </button>
            {toolsOpen && (
              <>
                <div className="mx-gear-shade" onClick={() => setToolsOpen(false)} />
                <div className={`mx-gear-menu ${desk ? "mx-gear-up" : ""}`}>
                  <div className="mx-gear-acts" onClick={() => setToolsOpen(false)}>
                    {toolButtons}
                  </div>
                  {desk && (
                    <>
                      {engineSel}
                      {pflSel}
                    </>
                  )}
                </div>
              </>
            )}
          </span>
        ) : (
          // Ajustes › Consola: todo a la vista.
          <>
            {toolButtons}
            {engineSel}
            {pflSel}
          </>
        )}
      </div>
      <div className="mx-notes">
        {ndi?.checked && !ndi.available && !IS_MANDO && (ndiBusy || ndiOutputsOf(s).length > 0 || channels.some((c) => isNdi(c.input.deviceId))) && (
          <div className="mx-note mx-note-warn">
            <span>
              {ndiBusy ||
                "NDI: falta el NDI Runtime (gratuito, de NDI). Sin él no suenan las entradas ni las salidas NDI."}
            </span>
            {!ndiBusy.endsWith("…") && (
              <button type="button" className="btn btn-sm" onClick={() => void installNdi()}>
                Instalar NDI
              </button>
            )}
          </div>
        )}
        {missingApps.map((app) => (
          <div key={app} className={`mx-note ${app === "music" ? "mx-note-warn" : ""}`}>
            <span>
              {app === "music"
                ? "La música no tiene canal: no suena por ninguna salida y el detector de silencio no actúa."
                : app === "preview"
                  ? "El cue no tiene canal: no se oirá."
                  : "Las llamadas no tienen canal: no se oirá a los oyentes."}
            </span>
            <button type="button" className="btn btn-sm" onClick={() => addChannel(app, true)}>
              Crear canal «{APP_NAMES[app]}»
            </button>
          </div>
        ))}
        {!IS_MANDO && <div className="mx-note">
          <span>
            <strong>Streaming recibe:</strong>{" "}
            {streamFeeds.length > 0
              ? streamFeeds.join(", ")
              : "nada enrutado; los encoders reciben una copia de la salida predeterminada"}
            . El detector de silencio mide esta señal.
          </span>
        </div>}
      </div>
      <div className="mx-strips" ref={stripsRef}>
        {channels.length === 0 && buses.length === 0 && (
          <div className="mx-empty">
            Sin canales. La música sale por la salida predeterminada. Crea un canal para empezar.
          </div>
        )}
        {channels.map((ch) => (
          <ChannelStrip
            key={ch.id}
            ch={ch}
            buses={buses}
            inputs={inputs}
            insertInputs={insertInputs}
            outputs={outputs}
            meters={meters}
            isNative={isNative}
            latency={latencyAdvice(ch, channels, lat)}
            onPatch={(patch) => patchChannel(ch.id, patch)}
            onRemove={() => removeChannel(ch.id)}
          />
        ))}
        {buses.length > 0 && <div className="mx-sep" />}
        {buses.map((bus) => (
          <BusStrip
            key={bus.id}
            bus={bus}
            outputs={outputs}
            inputs={insertInputs}
            meters={meters}
            isMonitor={s.monitorBusId === bus.id}
            isNative={isNative}
            latency={pluginLatency(bus.plugins, lat)}
            avSync={s.avSync}
            onAvSync={(p) => commit({ ...s, avSync: { ...AVSYNC_DEFAULT, ...(s.avSync ?? {}), ...p } })}
            onPatch={(patch) => patchBus(bus.id, patch)}
            onRemove={() => removeBus(bus.id)}
          />
        ))}
        <div className="mx-sep" />
        <section className="mx-strip mx-master" aria-label="Master">
          <div className="mx-top">
          <div className="mx-section mx-grow-top">
            <span className="mx-label">MASTER · SALIDAS</span>
            <span className="mx-hint">Volumen de las salidas de tarjeta. No afecta al streaming.</span>
          </div>
          </div>
          {IS_MANDO && (
            <div className="mx-ctrl">
              <ResizeGrip />
            </div>
          )}
          <div className="mx-fader-row">
            <Fader
              db={masterDb}
              label="Master"
              onLive={(db) => void callMain("liveVolume", db <= MIN_GAIN_DB ? 0 : Math.min(1, 10 ** (db / 20)))}
              onCommit={(db) => commit({ ...s, masterVolume: db <= MIN_GAIN_DB ? 0 : Math.min(1, 10 ** (Math.min(0, db) / 20)) })}
            />
            <StereoMeter store={meters} id="master" />
          </div>
          <div className="mx-db">{fmtDb(Math.min(0, masterDb))}</div>
          <div className="mx-name mx-name-master">Master</div>
        </section>
      </div>
    </div>
    </FaderHCtx.Provider>
    </FxPresetContext.Provider>
  );
}


function MixerTitle({ children }: { children?: ReactNode }) {
  return (
    <header className="tool-titlebar" data-tauri-drag-region>
      <span className="tool-title" data-tauri-drag-region>
        Mixer
      </span>
      <div className="mx-tools">{children}</div>
      <div className="top-drag" data-tauri-drag-region />
      <WindowControls />
    </header>
  );
}

function NameField({ name, onRename, onRemove }: { name: string; onRename: (n: string) => void; onRemove: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  if (editing) {
    return (
      <input
        aria-label="Nombre del canal"
        className="mx-name-input"
        value={draft}
        autoFocus
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (draft.trim()) onRename(draft.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setDraft(name);
            setEditing(false);
          }
        }}
      />
    );
  }
  return (
    <div
      className="mx-name"
      title={`${name} · doble clic: renombrar · clic derecho: eliminar`}
      onDoubleClick={() => {
        setDraft(name);
        setEditing(true);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        void confirmAsk(`¿Eliminar «${name}»?`, "Eliminar").then((ok) => ok && onRemove());
      }}
    >
      {name}
    </div>
  );
}

/** Nombre legible de una entrada guardada que ya no está. */
function missingName(id: string): string {
  return /^[0-9a-f]{32,}$/i.test(id) ? "Otra tarjeta" : id;
}

interface InputStatus {
  card: string;
  open: boolean;
  error: string;
  rate: number;
  channels: number;
  peaks: number[];
}

/** Si llega sonido a la tarjeta elegida y por qué canales (antes de la puerta, el fader y el MUTE). */
function InputSignal({ id }: { id: string }) {
  const [st, setSt] = useState<InputStatus | null>(null);
  useEffect(() => {
    let live = true;
    setSt(null);
    const tick = () =>
      void invoke<InputStatus>("engine_input_status", { id })
        .then((s) => live && setSt(s))
        .catch(() => undefined);
    tick();
    const t = window.setInterval(tick, 250);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [id]);
  if (!st) return null;
  const card = id === "default" && st.card !== "default" ? `${st.card}: ` : "";
  if (!st.open)
    return (
      <div className={`mx-insig ${st.error ? "bad" : ""}`} role="status">
        {card}
        {st.error ? `no se puede abrir, ${st.error}.` : "abriendo la tarjeta…"}
      </div>
    );
  const db = st.peaks.map((p) => (p > 0.00001 ? 20 * Math.log10(p) : -100));
  const best = db.length ? Math.max(...db) : -100;
  return (
    <div className="mx-insig" role="status">
      <span>
        {card}
        {best > -60 ? `${card ? "llega" : "Llega"} señal (${Math.round(best)} dB)` : `${card ? "abierta" : "Abierta"}, pero no llega sonido`}
      </span>
      <div className="mx-insig-bars">
        {db.map((v, k) => (
          <span key={k} title={`Canal ${k + 1}: ${v > -100 ? `${Math.round(v)} dB` : "sin señal"}`}>
            <i style={{ height: `${Math.max(0, Math.min(100, ((v + 60) / 60) * 100))}%` }} />
            <b>{k + 1}</b>
          </span>
        ))}
      </div>
    </div>
  );
}

function ChannelStrip({
  ch,
  buses,
  inputs,
  insertInputs,
  outputs,
  meters,
  isNative,
  latency,
  onPatch,
  onRemove,
}: {
  latency: ReturnType<typeof latencyAdvice>;
  ch: MixerChannel;
  buses: MixerBus[];
  inputs: Device[];
  insertInputs: Device[];
  outputs: Device[];
  meters: React.MutableRefObject<MeterMap>;
  isNative: boolean;
  onPatch: (patch: Partial<MixerChannel>) => void;
  onRemove: () => void;
}) {
  const [pop, setPop] = useState<"" | "insert" | "gate" | "voice" | "leveler" | "comp" | "mband" | "max" | "vst" | "in" | "gain" | "out" | "send:new" | `send:${number}`>("");
  const close = useCallback(() => setPop(""), []);
  const sends = ch.sends ?? [];
  const busName = (id: string) => (id === IA_SEND ? "IA" : buses.find((b) => b.id === id)?.name ?? "—");
  const monoMode: MonoMode = ch.monoMode === "sum" || ch.monoMode === "left" || ch.monoMode === "right" ? ch.monoMode : "off";
  const monoOn = monoMode !== "off";
  const agcMode: MixerAgc = ch.agc === "slow" || ch.agc === "fast" ? ch.agc : "off";
  // Tarjeta guardada que este equipo no tiene (p. ej. al traer la copia de otro PC).
  const deviceMissing =
    isNative &&
    ch.input.kind === "device" &&
    inputs.length > 0 &&
    !!ch.input.deviceId &&
    ch.input.deviceId !== "none" &&
    ch.input.deviceId !== "default" &&
    !inputs.some((d) => d.id === ch.input.deviceId);
  const inChannels = inputs.find((d) => d.id === ch.input.deviceId)?.channels ?? 2;
  const inputLabel =
    ch.input.kind === "app"
      ? ch.input.app === "preview"
        ? "Cue"
        : ch.input.app === "call"
          ? "Llamadas"
          : "Música"
      : ch.input.deviceId === "none"
        ? "Ninguna"
        : (inputs.find((d) => d.id === ch.input.deviceId)?.label ?? (deviceMissing ? "No conectada" : IS_LINUX ? "Automática" : "Predeterminada")) +
          (() => {
            const [kind, n] = inputSel(monoMode, ch.input.channel ?? 0).split(":");
            const k = Number(n);
            if (kind === "s") return k > 1 ? ` · ${k * 2 - 1}-${k * 2}` : "";
            return k > 0 ? ` · ${k} mono` : " · 1+2 mono";
          })();
  const outputLabel =
    ch.output.kind === "bus"
      ? busName(ch.output.id)
      : ch.output.id === "none"
        ? "Ninguna"
        : ch.output.id === "streaming"
        ? "Streaming"
        : ch.output.id === "whisper"
        ? "IA (Whisper)"
        : ch.output.id === "default" || !ch.output.id
          ? "Predeterminada"
          : isNdi(ch.output.id)
            ? ndiLabel(ch.output.id)
            : outputs.find((d) => d.id === ch.output.id)?.label ?? "Salida";
  const ownBus = ch.output.kind === "bus" ? ch.output.id : "";
  // Destinos libres para un envío: los buses y la escucha de la IA (Whisper).
  const iaFree = !sends.some((x) => x.busId === IA_SEND) && !(ch.output.kind !== "bus" && ch.output.id === IA_SEND);
  const freeDests: { id: string; label: string }[] = [
    ...buses.filter((b) => b.id !== ownBus && !sends.some((x) => x.busId === b.id)).map((b) => ({ id: b.id, label: `Bus ${b.name}` })),
    ...(iaFree ? [{ id: IA_SEND, label: "IA (Whisper, solo escucha)" }] : []),
  ];
  const freeBus = freeDests[0];
  const setSend = (i: number, patch: Partial<MixerSend> | null) => {
    const next = sends.slice();
    if (patch === null) next.splice(i, 1);
    else next[i] = { ...next[i], ...patch };
    onPatch({ sends: next });
  };
  const key = `ch:${ch.id}`;

  return (
    <section className="mx-strip" aria-label={ch.name} data-drop-zone="mixer-strip" data-strip-id={ch.id} data-group="chan">
      <Grip label={ch.name} onPointerDown={(e) => beginDrag(e, { kind: "strip", id: ch.id, group: "chan", label: ch.name })} />
      <div className="mx-top">
      <div className="mx-section">
        <span className="mx-label">ENTRADA</span>
        <button type="button" className="mx-slot" title={inputLabel} onClick={() => setPop(pop === "in" ? "" : "in")}>
          {inputLabel}
        </button>
        <Pop open={pop === "in"} onClose={close}>
          <label className="mixer-field">
            <span>Entrada</span>
            <select
              value={ch.input.kind === "app" ? `app:${ch.input.app || "music"}` : `device:${ch.input.deviceId || "default"}`}
              onChange={(e) => {
                const [kind, ...rest] = e.target.value.split(":");
                const v = rest.join(":");
                onPatch({
                  // Las fuentes de la app son estéreo; las tarjetas, según los canales que se elijan.
                  ...(kind === "app" ? { monoMode: "off" as const } : {}),
                  input:
                    kind === "app"
                      ? { kind: "app", app: v === "preview" ? "preview" : v === "call" ? "call" : "music", deviceId: "" }
                      : { kind: "device", app: "", deviceId: v },
                });
              }}
            >
              {deviceMissing && (
                <option value={`device:${ch.input.deviceId}`}>«{missingName(ch.input.deviceId)}» (no está en este equipo)</option>
              )}
              <optgroup label="Tarjetas de sonido y red">
                <option value="device:none">Ninguna</option>
                <option value="device:default">{IS_LINUX ? "Automática (la tarjeta conectada)" : "Predeterminada del sistema"}</option>
                {inputs.map((d) => (
                  <option key={d.id} value={`device:${d.id}`}>
                    {d.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Sonido de OmniCaster">
                <option value="app:music">Reproducción de música</option>
                <option value="app:preview">Cue</option>
                <option value="app:call">Llamadas de oyentes</option>
              </optgroup>
            </select>
          </label>
          {ch.input.kind === "device" && ch.input.deviceId !== "none" && (
            <label className="mixer-field">
              <span>Canales de la tarjeta</span>
              <select
                value={inputSel(monoMode, ch.input.channel ?? 0)}
                onChange={(e) => {
                  const [kind, n] = e.target.value.split(":");
                  onPatch({ monoMode: kind === "m" ? "sum" : "off", input: { ...ch.input, channel: Number(n) } });
                }}
              >
                <optgroup label="Estéreo (los dos lados)">
                  {Array.from({ length: Math.max(1, Math.ceil(inChannels / 2)) }, (_, k) => (
                    <option key={`s${k}`} value={`s:${k + 1}`}>
                      {k * 2 + 1}-{k * 2 + 2} estéreo ({k * 2 + 1} izquierdo, {k * 2 + 2} derecho)
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Mono (sale por los dos lados)">
                  {Array.from({ length: Math.max(2, inChannels) }, (_, k) => (
                    <option key={`m${k}`} value={`m:${k + 1}`}>
                      {k + 1} mono (el {sideOf(k + 1)}
                      {inChannels > 2 ? ` del ${k % 2 === 0 ? `${k + 1}-${k + 2}` : `${k}-${k + 1}`}` : ""})
                    </option>
                  ))}
                  <option value="m:0">1+2 mezclados en mono</option>
                </optgroup>
              </select>
              {isNative && !deviceMissing && !/^(net|ndi):/i.test(ch.input.deviceId) && pop === "in" && (
                <InputSignal id={ch.input.deviceId || "default"} />
              )}
              <small className="mx-hint">
                {deviceMissing
                  ? "Esta tarjeta no está en este equipo: elige otra arriba."
                  : inputs.find((d) => d.id === ch.input.deviceId)?.channels !== undefined
                  ? `La tarjeta ofrece ${inChannels} canales.`
                  : "Pulsa «Detectar entradas» para ver cuántos canales tiene la tarjeta."}
              </small>
            </label>
          )}
        </Pop>
        <button
          type="button"
          className={`mx-slot ${agcMode !== "off" ? "mx-slot-on" : ""}`}
          title="Trim / control automático de ganancia"
          onClick={() => setPop(pop === "gain" ? "" : "gain")}
        >
          {agcMode === "slow" ? "AGC lento" : agcMode === "fast" ? "AGC rápido" : `Gain ${fmtDb(ch.inputGainDb ?? 0)}`}
        </button>
        <Pop open={pop === "gain"} onClose={close}>
          <div className="mx-pop-title">Trim</div>
          <label className="mixer-field">
            <span>Control automático (AGC)</span>
            <select value={agcMode} onChange={(e) => onPatch({ agc: e.target.value as MixerAgc })}>
              <option value="off">Apagado (ganancia manual)</option>
              <option value="slow">Lento (voz, programa)</option>
              <option value="fast">Rápido</option>
            </select>
          </label>
          <label className="mixer-field">
            <span>Ganancia {fmtDb(ch.inputGainDb ?? 0)} dB</span>
            <input
              type="range"
              min={-24}
              max={24}
              step={0.5}
              disabled={agcMode !== "off"}
              value={ch.inputGainDb ?? 0}
              onDoubleClick={() => onPatch({ inputGainDb: 0 })}
              onChange={(e) => onPatch({ inputGainDb: Number(e.target.value) })}
            />
          </label>
          <Help>
            Antes de inserts y fader. El AGC lleva la señal a unos −18 dB (sube hasta +18 dB) y solo funciona con el motor nativo.
          </Help>
        </Pop>
      </div>

      <div className="mx-section mx-sec-insert">
        <span className="mx-label">INSERT</span>
        <button
          type="button"
          className={`mx-slot ${ch.insert?.enabled ? "mx-slot-on" : ""}`}
          onClick={() => setPop(pop === "insert" ? "" : "insert")}
        >
          {ch.insert?.enabled ? "Envío/Ret." : "—"}
        </button>
      </div>
      <div className="mx-section">
        <span className="mx-label">FX</span>
        <button
          type="button"
          className={`mx-slot ${ch.gate?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
          title="Puerta de ruido (clic para ajustar)"
          onClick={() => setPop(pop === "gate" ? "" : "gate")}
        >
          {ch.gate?.enabled ? `Puerta ${ch.gate.thresholdDb} dB` : "Puerta"}
        </button>
        <Pop open={pop === "gate"} onClose={close} wide>
          <FxPresets kind="gate" strip={`ch:${ch.id}`} value={{ ...GATE_DEFAULT, ...(ch.gate ?? {}) }} onApply={(gate) => onPatch({ gate })} />
          <GatePanel owner={ch} label={ch.name} store={meters} meterKey={`ch:${ch.id}`} isNative={isNative} onChange={(gate) => onPatch({ gate })} />
        </Pop>
        <button
          type="button"
          className={`mx-slot ${ch.voice?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
          title="Procesador de voz: filtro, ecualizador y de-esser (clic para ajustar)"
          onClick={() => setPop(pop === "voice" ? "" : "voice")}
        >
          {ch.voice?.enabled ? `Voz +${ch.voice.presenceDb} pres.` : "Voz"}
        </button>
        <Pop open={pop === "voice"} onClose={close} wide>
          <FxPresets kind="voice" strip={`ch:${ch.id}`} value={{ ...VOICE_DEFAULT, ...(ch.voice ?? {}) }} onApply={(voice) => onPatch({ voice })} />
          <VoicePanel owner={ch} label={ch.name} store={meters} meterKey={`ch:${ch.id}`} onChange={(voice) => onPatch({ voice })} />
        </Pop>
        <button
          type="button"
          className={`mx-slot ${ch.leveler?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
          title="Nivelador automático (clic para ajustar)"
          onClick={() => setPop(pop === "leveler" ? "" : "leveler")}
        >
          Nivelador
        </button>
        <button
          type="button"
          className={`mx-slot ${ch.compressor?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
          title="Compresor (clic para ajustar)"
          onClick={() => setPop(pop === "comp" ? "" : "comp")}
        >
          {ch.compressor?.enabled ? `Comp ${ch.compressor.ratio}:1` : "Compresor"}
        </button>
        <Pop open={pop === "comp"} onClose={close} wide>
          <FxPresets kind="compressor" strip={`ch:${ch.id}`} value={{ ...COMP_DEFAULT, ...(ch.compressor ?? {}) }} onApply={(compressor) => onPatch({ compressor })} />
          <CompressorPanel owner={ch} label={ch.name} store={meters} meterKey={`ch:${ch.id}`} isNative={isNative} onChange={(compressor) => onPatch({ compressor })} />
        </Pop>
        <button
          type="button"
          className={`mx-slot ${ch.multiband?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
          title="Compresor multibanda (clic para ajustar)"
          onClick={() => setPop(pop === "mband" ? "" : "mband")}
        >
          Multibanda
        </button>
        <Pop open={pop === "mband"} onClose={close} wide>
          <FxPresets kind="multiband" factory={MULTIBAND_FACTORY} strip={`ch:${ch.id}`} value={{ ...MULTIBAND_DEFAULT, ...(ch.multiband ?? {}) }} onApply={(multiband) => onPatch({ multiband })} />
          <MultibandPanel owner={ch} label={ch.name} store={meters} meterKey={`ch:${ch.id}`} isNative={isNative} onChange={(multiband) => onPatch({ multiband })} />
        </Pop>
        <FxSlots owner={`ch:${ch.id}`} plugins={ch.plugins ?? []} isNative={isNative} onChange={(plugins) => onPatch({ plugins })} />
        <button
          type="button"
          className={`mx-slot ${ch.maximizer?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
          title="Maximizador (clic para ajustar)"
          onClick={() => setPop(pop === "max" ? "" : "max")}
        >
          {ch.maximizer?.enabled ? `${ch.maximizer.mode === "multi" ? "Multi" : "Max"} ${ch.maximizer.thresholdDb}` : "Maximizador"}
        </button>
        <Pop open={pop === "max"} onClose={close} wide>
          <FxPresets kind="maximizer" strip={`ch:${ch.id}`} value={{ ...MAXIMIZER_DEFAULT, ...(ch.maximizer ?? {}) }} onApply={(maximizer) => onPatch({ maximizer })} />
          <MaximizerPanel owner={ch} label={ch.name} store={meters} meterKey={`ch:${ch.id}`} isNative={isNative} onChange={(maximizer) => onPatch({ maximizer })} />
        </Pop>
        {isNative && latency.show && (
          <div className={`mx-lat mx-lat-${latency.level}`} title={`${latency.why}${latency.wait > 0 ? `\nSincronizado: espera ${ms(latency.wait)} para ir a la par del más lento.` : ""}`}>
            <span className="mx-lat-val">
              {ms(latency.own)}
              {latency.wait > 0 && <small> +{ms(latency.wait)}</small>}
            </span>
            <button
              type="button"
              className={`mx-lat-sync ${ch.sync ? "mx-lat-sync-on" : ""}`}
              onClick={() => onPatch({ sync: !ch.sync })}
              title={ch.sync ? "En el grupo sincronizado (clic para sacarlo)" : "Meter en el grupo que se sincroniza"}
            >
              SYNC
            </button>
          </div>
        )}
        <Pop open={pop === "insert"} onClose={close}>
          <InsertControls
            owner={ch}
            label={ch.name}
            inputs={insertInputs}
            outputs={outputs}
            mono={monoOn}
            onChange={(insert) => onPatch({ insert })}
          />
        </Pop>
        <Pop open={pop === "leveler"} onClose={close} wide>
          <FxPresets kind="leveler" strip={`ch:${ch.id}`} value={levelerOf(ch)} onApply={(leveler) => onPatch({ leveler })} />
          <LevelerPanel owner={ch} label={ch.name} store={meters} meterKey={`ch:${ch.id}`} isNative={isNative} onChange={(leveler) => onPatch({ leveler })} />
        </Pop>
      </div>

      <div className="mx-section">
        <span className="mx-label">SENDS</span>
        {Array.from({ length: sends.length + (freeBus ? 1 : 0) }, (_, i) => i).map((i) => {
          const sd = sends[i];
          return (
            <button
              key={i}
              type="button"
              className={`mx-slot ${sd ? (sd.muted ? "mx-slot-muted" : "mx-slot-send") : "mx-send-add"}`}
              title={sd ? (sd.busId === IA_SEND ? "Envío a la escucha de la IA (Whisper)" : undefined) : "Añadir un envío a un bus o a la IA"}
              onClick={() => setPop(sd ? `send:${i}` : pop === "send:new" ? "" : "send:new")}
            >
              {sd ? (
                <>
                  <span className="mx-slot-name">{busName(sd.busId)}</span>
                  <span className="mx-slot-val">{sd.pre ? "pre" : fmtDb(sd.gainDb)}</span>
                </>
              ) : (
                "+"
              )}
            </button>
          );
        })}

        {/* «+»: primero se elige el destino; el envío se crea al elegirlo. */}
        <Pop open={pop === "send:new"} onClose={close}>
          <div className="mx-pop-title">Nuevo envío a…</div>
          {freeDests.map((d) => (
            <button
              key={d.id}
              type="button"
              className="ghost-btn mx-pick"
              onClick={() => {
                onPatch({ sends: [...sends, { busId: d.id, gainDb: 0, pre: false, muted: false }] });
                setPop(`send:${sends.length}`);
              }}
            >
              {d.label}
            </button>
          ))}
        </Pop>
        {sends.map((sd, i) => (
          <Pop key={i} open={pop === `send:${i}`} onClose={close}>
            <div className="mx-pop-title">Envío {i + 1}</div>
            <label className="mixer-field">
              <span>Destino</span>
              <select value={sd.busId} onChange={(e) => setSend(i, { busId: e.target.value })}>
                {buses
                  .filter((b) => b.id === sd.busId || (b.id !== ownBus && !sends.some((x) => x.busId === b.id)))
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      Bus {b.name}
                    </option>
                  ))}
                {(sd.busId === IA_SEND || iaFree) && <option value={IA_SEND}>IA (Whisper, solo escucha)</option>}
              </select>
            </label>
            <label className="mixer-field">
              <span>Nivel {fmtDb(sd.gainDb)} dB</span>
              <input
                type="range"
                min={MIN_GAIN_DB}
                max={MAX_GAIN_DB}
                step={0.5}
                value={sd.gainDb}
                onDoubleClick={() => setSend(i, { gainDb: 0 })}
                onChange={(e) => setSend(i, { gainDb: Number(e.target.value) })}
              />
            </label>
            <label className="check-row">
              <input type="checkbox" checked={sd.pre} onChange={(e) => setSend(i, { pre: e.target.checked })} />
              <span>Pre-fader (no le afecta el fader)</span>
            </label>
            <label className="check-row">
              <input type="checkbox" checked={sd.muted} onChange={(e) => setSend(i, { muted: e.target.checked })} />
              <span>Silenciado</span>
            </label>
            <button
              type="button"
              className="ghost-btn ghost-danger"
              onClick={() => {
                setSend(i, null);
                close();
              }}
            >
              Quitar envío
            </button>
          </Pop>
        ))}
      </div>

      <div className="mx-section">
        <span className="mx-label">SALIDA</span>
        <button type="button" className="mx-slot" title={outputLabel} onClick={() => setPop(pop === "out" ? "" : "out")}>
          {outputLabel}
        </button>
        <Pop open={pop === "out"} onClose={close}>
          <label className="mixer-field">
            <span>Salida</span>
            <select
              value={ch.output.kind === "bus" ? `bus:${ch.output.id}` : `device:${ch.output.id || "default"}`}
              onChange={(e) => {
                const [kind, ...rest] = e.target.value.split(":");
                const v = rest.join(":");
                const dev = v === NDI_NEW ? `${NDI}OmniCaster ${ch.name}` : v || "default";
                onPatch({
                  output: kind === "bus" ? { kind: "bus", id: v } : { kind: "device", id: dev },
                  // Un envio al mismo bus de salida se sumaria dos veces: se quita.
                  ...(kind === "bus" ? { sends: sends.filter((x) => x.busId !== v) } : {}),
                });
              }}
            >
              {buses.length > 0 && (
                <optgroup label="Buses">
                  {buses.map((b) => (
                    <option key={b.id} value={`bus:${b.id}`}>
                      {b.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Emisión">
                <option value="device:streaming">Streaming (encoders)</option>
                <option value="device:whisper">IA (Whisper, solo escucha)</option>
                <option value="device:none">Ninguna (solo envíos)</option>
              </optgroup>
              <optgroup label="Tarjetas">
                <option value="device:default">Salida predeterminada</option>
                {outputs.filter((d) => !isNdi(d.id)).map((d) => (
                  <option key={d.id} value={`device:${d.id}`}>
                    {d.label}
                  </option>
                ))}
              </optgroup>
              {isNative && (
                <optgroup label="NDI (red)">
                  {outputs.filter((d) => isNdi(d.id)).map((d) => (
                    <option key={d.id} value={`device:${d.id}`}>
                      {d.label}
                    </option>
                  ))}
                  <option value={`device:${NDI_NEW}`}>Nueva salida NDI…</option>
                </optgroup>
              )}
            </select>
          </label>
          {ch.output.kind === "device" && isNdi(ch.output.id) && (
            <NdiNameField id={ch.output.id} onRename={(id) => onPatch({ output: { kind: "device", id } })} />
          )}
        </Pop>
      </div>

      <PanKnob pan={ch.pan ?? 0} onCommit={(pan) => onPatch({ pan })} />
      </div>
      <div className="mx-ctrl">
        <ResizeGrip />
        <div className="mx-buttons">
          <button
            type="button"
            className={`mx-btn mx-mute ${ch.muted ? "mx-on" : ""}`}
            aria-pressed={ch.muted}
            title="Silencio del canal"
            onClick={() => onPatch({ muted: !ch.muted })}
          >
            MUTE
          </button>
        </div>
        <PflButton k={`ch:${ch.id}`} label={ch.name} />
      </div>
      <div className="mx-fader-row">
        <Fader
          db={ch.gainDb}
          label={ch.name}
          onLive={(db) => void callMain("liveGain", key, db)}
          onCommit={(db) => onPatch({ gainDb: db })}
        />
        <StereoMeter store={meters} id={key} muted={ch.muted} />
      </div>
      <div className="mx-db">{fmtDb(ch.gainDb)}</div>
      <NameField name={ch.name} onRename={(name) => onPatch({ name })} onRemove={onRemove} />
      <div className="mx-color">
        <ColorBar value={ch.color} label={ch.name} onChange={(color) => onPatch({ color })} />
      </div>
    </section>
  );
}

function BusStrip({
  bus,
  inputs,
  outputs,
  meters,
  isNative,
  latency,
  isMonitor,
  avSync,
  onAvSync,
  onPatch,
  onRemove,
}: {
  bus: MixerBus;
  inputs: Device[];
  outputs: Device[];
  meters: React.MutableRefObject<MeterMap>;
  isNative: boolean;
  /** Latencia de sus plugins (muestras) */
  latency: number;
  isMonitor: boolean;
  avSync?: AvSyncSettings | null;
  onAvSync: (patch: Partial<AvSyncSettings>) => void;
  onPatch: (patch: Partial<MixerBus>) => void;
  onRemove: () => void;
}) {
  const [pop, setPop] = useState<"" | "insert" | "leveler" | "comp" | "mband" | "max" | "vst" | "io" | "sync">("");
  const close = useCallback(() => setPop(""), []);
  const out = bus.outputDeviceId || "default";
  const extras = bus.extraOutputIds ?? [];
  const nameOf = (id: string) =>
    id === "none" ? "Ninguna" : id === "streaming" ? "Streaming" : id === "whisper" ? "IA (Whisper)" : id === "default" ? "Predeterminada" : isNdi(id) ? ndiLabel(id) : outputs.find((d) => d.id === id)?.label ?? "Salida";
  const allOuts = busOutputs(bus);
  const outputLabel = allOuts.length === 0 ? "Ninguna" : allOuts.length === 1 ? nameOf(allOuts[0]) : `${nameOf(allOuts[0])} +${allOuts.length - 1}`;
  const outputTitle = allOuts.length > 1 ? allOuts.map(nameOf).join(" · ") : outputLabel;
  const outOptions = (withNone: boolean) => (
    <>
      <option value="streaming">Streaming (encoders)</option>
      <option value="whisper">IA (Whisper, solo escucha)</option>
      {withNone && <option value="none">Ninguna (solo envíos)</option>}
      <option value="default">Salida predeterminada</option>
      {outputs.filter((d) => !isNdi(d.id)).map((d) => (
        <option key={d.id} value={d.id}>
          {d.label}
        </option>
      ))}
      {isNative && (
        <optgroup label="NDI (red)">
          {outputs.filter((d) => isNdi(d.id)).map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
          <option value={NDI_NEW}>Nueva salida NDI…</option>
        </optgroup>
      )}
    </>
  );
  const pickOut = (v: string) => (v === NDI_NEW ? `${NDI}OmniCaster ${bus.name}` : v);
  const setExtras = (list: string[]) => onPatch({ extraOutputIds: list });
  const key = `bus:${bus.id}`;
  return (
    <section className="mx-strip mx-bus" aria-label={bus.name} data-drop-zone="mixer-strip" data-strip-id={bus.id} data-group="bus">
      <Grip label={bus.name} onPointerDown={(e) => beginDrag(e, { kind: "strip", id: bus.id, group: "bus", label: bus.name })} />
      <div className="mx-top">
      <div className="mx-section">
        <span className="mx-label">ENTRADA{isMonitor ? " · VU" : ""}</span>
        <span className="mx-slot mx-slot-bus" title={`Lo que envían los canales al bus «${bus.name}»`}>
          Bus {bus.name}
        </span>
      </div>
      <div className="mx-section mx-sec-insert">
        <span className="mx-label">INSERT</span>
        <button
          type="button"
          className={`mx-slot ${bus.insert?.enabled ? "mx-slot-on" : ""}`}
          onClick={() => setPop(pop === "insert" ? "" : "insert")}
        >
          {bus.insert?.enabled ? "Envío/Ret." : "—"}
        </button>
      </div>
      <div className="mx-section">
        <span className="mx-label">FX</span>
        <button
          type="button"
          className={`mx-slot ${bus.leveler?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
          title="Nivelador automático (clic para ajustar)"
          onClick={() => setPop(pop === "leveler" ? "" : "leveler")}
        >
          Nivelador
        </button>
        <button
          type="button"
          className={`mx-slot ${bus.compressor?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
          title="Compresor (clic para ajustar)"
          onClick={() => setPop(pop === "comp" ? "" : "comp")}
        >
          {bus.compressor?.enabled ? `Comp ${bus.compressor.ratio}:1` : "Compresor"}
        </button>
        <Pop open={pop === "comp"} onClose={close} wide>
          <FxPresets kind="compressor" strip={`bus:${bus.id}`} value={{ ...COMP_DEFAULT, ...(bus.compressor ?? {}) }} onApply={(compressor) => onPatch({ compressor })} />
          <CompressorPanel owner={bus} label={bus.name} store={meters} meterKey={`bus:${bus.id}`} isNative={isNative} onChange={(compressor) => onPatch({ compressor })} />
        </Pop>
        <button
          type="button"
          className={`mx-slot ${bus.multiband?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
          title="Compresor multibanda (clic para ajustar)"
          onClick={() => setPop(pop === "mband" ? "" : "mband")}
        >
          Multibanda
        </button>
        <Pop open={pop === "mband"} onClose={close} wide>
          <FxPresets kind="multiband" factory={MULTIBAND_FACTORY} strip={`bus:${bus.id}`} value={{ ...MULTIBAND_DEFAULT, ...(bus.multiband ?? {}) }} onApply={(multiband) => onPatch({ multiband })} />
          <MultibandPanel owner={bus} label={bus.name} store={meters} meterKey={`bus:${bus.id}`} isNative={isNative} onChange={(multiband) => onPatch({ multiband })} />
        </Pop>
        <FxSlots owner={`bus:${bus.id}`} plugins={bus.plugins ?? []} isNative={isNative} onChange={(plugins) => onPatch({ plugins })} />
        <button
          type="button"
          className={`mx-slot ${bus.maximizer?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
          title="Maximizador (clic para ajustar)"
          onClick={() => setPop(pop === "max" ? "" : "max")}
        >
          {bus.maximizer?.enabled ? `${bus.maximizer.mode === "multi" ? "Multi" : "Max"} ${bus.maximizer.thresholdDb}` : "Maximizador"}
        </button>
        <Pop open={pop === "max"} onClose={close} wide>
          <FxPresets kind="maximizer" strip={`bus:${bus.id}`} value={{ ...MAXIMIZER_DEFAULT, ...(bus.maximizer ?? {}) }} onApply={(maximizer) => onPatch({ maximizer })} />
          <MaximizerPanel owner={bus} label={bus.name} store={meters} meterKey={`bus:${bus.id}`} isNative={isNative} onChange={(maximizer) => onPatch({ maximizer })} />
        </Pop>
        {isNative && allOuts.includes("streaming") && (
          <>
            <button
              type="button"
              className={`mx-slot ${avSync?.enabled ? "mx-slot-on" : "mx-fx-idle"}`}
              title="Sincronía webcam: retrasa la mezcla solo en las salidas de vídeo (clic para ajustar)"
              onClick={() => setPop(pop === "sync" ? "" : "sync")}
            >
              {avSync?.enabled ? `Webcam +${Math.round(avSyncDelay(avSync))} ms` : "Sinc. webcam"}
            </button>
            <Pop open={pop === "sync"} onClose={close} wide>
              <SyncPanel value={avSync} inputs={inputs} onChange={onAvSync} />
            </Pop>
          </>
        )}
        {isNative && latency > 0 && (
          <div className="mx-lat mx-lat-libre" title="Latencia de los plugins de este bus: retrasa por igual todo lo que pasa por él.">
            <span className="mx-lat-val">{ms(latency)}</span>
          </div>
        )}
        <Pop open={pop === "insert"} onClose={close}>
          <InsertControls owner={bus} label={bus.name} inputs={inputs} outputs={outputs} onChange={(insert) => onPatch({ insert })} />
        </Pop>
        <Pop open={pop === "leveler"} onClose={close} wide>
          <FxPresets kind="leveler" strip={`bus:${bus.id}`} value={levelerOf(bus)} onApply={(leveler) => onPatch({ leveler })} />
          <LevelerPanel owner={bus} label={bus.name} store={meters} meterKey={`bus:${bus.id}`} isNative={isNative} onChange={(leveler) => onPatch({ leveler })} />
        </Pop>
      </div>
      <div className="mx-section mx-grow-top">
        <span className="mx-label">SALIDA</span>
        <button type="button" className="mx-slot" title={outputTitle} onClick={() => setPop(pop === "io" ? "" : "io")}>
          {outputLabel}
        </button>
        <Pop open={pop === "io"} onClose={close}>
          <label className="mixer-field">
            <span>Salida</span>
            <select value={out} onChange={(e) => onPatch({ outputDeviceId: pickOut(e.target.value) })}>
              {outOptions(true)}
            </select>
          </label>
          {isNdi(out) && <NdiNameField id={out} onRename={(id) => onPatch({ outputDeviceId: id })} />}
          {extras.map((x, i) => (
            <div className="mixer-field mx-extra-out" key={i}>
              <span>Salida {i + 2}</span>
              <span className="mx-extra-row">
                <select aria-label="Salida adicional" value={x} onChange={(e) => setExtras(extras.map((y, j) => (j === i ? pickOut(e.target.value) : y)))}>
                  {outOptions(false)}
                </select>
                <button type="button" className="ghost-btn" title="Quitar esta salida" onClick={() => setExtras(extras.filter((_, j) => j !== i))}>
                  ✕
                </button>
              </span>
            </div>
          ))}
          {extras.length < 7 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setExtras([...extras, allOuts.includes("default") ? "streaming" : "default"])}
            >
              + Añadir otra salida
            </button>
          )}
          {extras.length > 0 && <p className="hint">El bus suena igual por todas sus salidas.</p>}
        </Pop>
      </div>
      <PanKnob pan={bus.pan ?? 0} onCommit={(pan) => onPatch({ pan })} />
      </div>
      <div className="mx-ctrl">
        <ResizeGrip />
        <div className="mx-buttons">
          <button
            type="button"
            className={`mx-btn mx-mute ${bus.muted ? "mx-on" : ""}`}
            aria-pressed={bus.muted}
            title="Silencio del bus"
            onClick={() => onPatch({ muted: !bus.muted })}
          >
            MUTE
          </button>
        </div>
        <PflButton k={`bus:${bus.id}`} label={bus.name} />
      </div>
      <div className="mx-fader-row">
        <Fader
          db={bus.gainDb}
          label={bus.name}
          onLive={(db) => void callMain("liveGain", key, db)}
          onCommit={(db) => onPatch({ gainDb: db })}
        />
        <StereoMeter store={meters} id={key} muted={bus.muted} />
      </div>
      <div className="mx-db">{fmtDb(bus.gainDb)}</div>
      <NameField name={bus.name} onRename={(name) => onPatch({ name })} onRemove={onRemove} />
      <div className="mx-color">
        <ColorBar value={bus.color} label={bus.name} onChange={(color) => onPatch({ color })} />
      </div>
    </section>
  );
}
