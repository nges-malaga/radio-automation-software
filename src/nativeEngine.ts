import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { Settings, Track, VUStereoLevel } from "./types";

/**
 * Puente con el motor de audio nativo (Rust). Ofrece la misma interfaz que
 * RadioPlayer para que la app no note la diferencia, mas el nivel del VU.
 */

type OutEvent =
  | { type: "tick"; pos: number; total: number }
  | { type: "index"; index: number }
  | { type: "ended" }
  | { type: "diag"; message: string }
  | { type: "cart"; id: string; state: "ready" | "start" | "mix" | "end" | "error"; message: string };

export interface EngineSnapshot {
  id: string;
  index: number;
  playing: boolean;
  paused: boolean;
}

interface StatePayload {
  events: OutEvent[];
  index: number;
  playing: boolean;
  paused: boolean;
  level: number;
  db: number;
  levelL?: number;
  levelR?: number;
  dbL?: number;
  dbR?: number;
  streamLevel?: number;
  streamDb?: number;
  streamLevelL?: number;
  streamLevelR?: number;
  streamDbL?: number;
  streamDbR?: number;
}

type MixerSlice = Pick<Settings, "mixerChannels" | "mixerBuses" | "monitorBusId" | "pflDeviceId" | "pflMaster"> & {
  /** Salida propia de la escucha del mando táctil ("" = la del estudio) */
  pflTouchDeviceId?: string;
};

/**
 * Arranque y parada del motor en orden estricto: al cambiar de motor (o al
 * remontar el componente) la parada del anterior no debe pisar el arranque.
 */
let lifecycle: Promise<unknown> = Promise.resolve();
function inOrder<T>(fn: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(fn, fn);
  lifecycle = run.catch(() => undefined);
  return run;
}

export function nativeDevices(): Promise<string[]> {
  return invoke<string[]>("engine_devices");
}

/** Entradas del equipo, por nombre (retorno de los inserts). */
export function nativeInputs(): Promise<string[]> {
  return invoke<string[]>("engine_inputs");
}

/** Drivers ASIO instalados en el equipo (vacío si no hay o fuera de Windows). */
export function asioDrivers(): Promise<string[]> {
  return invoke<string[]>("engine_asio_drivers");
}

/** Estado del relevo: escuchando, el estudio en antena, cortado, error, parado. */
export type RelayState = "waiting" | "on" | "off" | "error" | "stopped";

export class NativePlayer {
  onTick: ((current: number, total: number) => void) | null = null;
  onIndexChange: ((index: number) => void) | null = null;
  onEnded: (() => void) | null = null;
  onDiag: ((message: string) => void) | null = null;

  private state: StatePayload = { events: [], index: -1, playing: false, paused: false, level: 0, db: -60 };
  private waiters: Array<(s: StatePayload) => boolean> = [];
  private unlisten: UnlistenFn | null = null;
  private ready: Promise<void>;
  private disposed = false;
  private opts = { fadeSeconds: 6, loopPlaylist: false, silenceSkip: false, silenceThresholdDb: -55, fadeIn: false };
  private optsQueued = false;
  private playlist: Track[] = [];

  constructor(private readonly onError: (message: string) => void) {
    this.ready = (async () => {
      this.unlisten = await listen<StatePayload>("engine://state", (e) => this.receive(e.payload));
      this.unlistenLive = await listen<{ state: string; message: string }>("engine://live", (e) => {
        if (e.payload.state === "error") this.liveOn = false;
        this.onLive?.(e.payload.state, e.payload.message);
      });
      this.unlistenRelay = await listen<{ state: string; message: string }>("engine://relay", (e) => {
        this.onRelay?.(e.payload.state as RelayState, e.payload.message);
      });
      // Si el motor ya estaba en marcha es que el panel se ha recargado: se
      // engancha a lo que suena en vez de empezar de nuevo.
      const snap = await invoke<EngineSnapshot | null>("engine_snapshot").catch(() => null);
      if (snap?.id && (snap.playing || snap.paused)) this.adopting = this.boot = snap;
      await inOrder(() => invoke("engine_start"));
    })().catch((error) => {
      this.onError(`No se pudo arrancar el motor nativo: ${String(error)}`);
    });
  }

  // ------------------------------------------------------------ RadioPlayer

  get isPlaying(): boolean {
    return this.state.playing;
  }

  get isPaused(): boolean {
    return this.state.paused;
  }

  get currentIndex(): number {
    return this.state.index;
  }

  get current(): Track | undefined {
    return this.playlist[this.state.index];
  }

  set fadeSeconds(v: number) {
    this.setOpt({ fadeSeconds: v });
  }

  set fadeInNext(v: boolean) {
    this.setOpt({ fadeIn: v });
  }

  set loop(v: boolean) {
    this.setOpt({ loopPlaylist: v });
  }

  set silenceSkip(v: boolean) {
    this.setOpt({ silenceSkip: v });
  }

  set silenceThresholdDb(v: number) {
    this.setOpt({ silenceThresholdDb: v });
  }

  /** Pista que ya sonaba al recargarse el panel, hasta que llega su lista. */
  private adopting: EngineSnapshot | null = null;

  /** Lo que ya sonaba al abrir el panel (null = arranque normal). */
  async running(): Promise<EngineSnapshot | null> {
    await this.ready;
    return this.boot;
  }
  private boot: EngineSnapshot | null = null;

  /** No se puede seguir con lo que sonaba (su lista ya no la tiene). */
  dropRunning() {
    this.adopting = null;
    this.boot = null;
    void this.cmd({ op: "setPlaylist", tracks: this.playlist });
  }

  setPlaylist(tracks: Track[]) {
    this.playlist = tracks;
    void this.ready.then(() => {
      if (this.adopting) {
        // Una lista vacía o a medio cargar haría perder el sitio a la que suena.
        if (!tracks.some((t) => t.id === this.adopting?.id)) return;
        this.adopting = null;
      }
      return this.cmd({ op: "setPlaylist", tracks });
    });
  }

  async playAt(index: number): Promise<void> {
    // Detrás de la lista que se acabe de mandar.
    await this.ready;
    await this.cmd({ op: "playAt", index });
    await this.until((s) => s.playing && s.index === index, 4000);
  }

  async prepare(index: number, positionSecs: number): Promise<void> {
    await this.cmd({ op: "prepare", index, pos: positionSecs });
    await this.until((s) => s.paused && s.index === index, 4000);
  }

  async restoreAt(index: number, positionSecs: number, autoplay: boolean): Promise<void> {
    await this.cmd({ op: "restoreAt", index, pos: positionSecs, autoplay });
    // Al arrancar el equipo va cargado (biblioteca, tarjetas, emisión): más margen.
    await this.until((s) => s.index === index && (autoplay ? s.playing : s.paused), 12000);
  }

  async toggle(): Promise<void> {
    const was = this.state.playing;
    await this.cmd({ op: "toggle" });
    await this.until((s) => s.playing !== was, 4000);
  }

  pause(): void {
    void this.cmd({ op: "pause" });
  }

  async next(): Promise<void> {
    await this.ready;
    const from = this.state.index;
    await this.cmd({ op: "next" });
    await this.until((s) => s.index !== from && s.playing, 4000);
  }

  async prev(): Promise<void> {
    const from = this.state.index;
    await this.cmd({ op: "prev" });
    await this.until((s) => s.index !== from && s.playing, 4000);
  }

  async seek(seconds: number): Promise<void> {
    await this.cmd({ op: "seek", secs: seconds });
  }

  setVolume(v: number) {
    void this.cmd({ op: "volume", value: v });
  }

  // ------------------------------------------------------------ directo (eventos)

  private unlistenLive: (() => void) | null = null;
  private liveOn = false;
  onLive: ((state: string, message: string) => void) | null = null;

  // ------------------------------------------------------------ cuñas de las acciones

  onCart: ((e: { id: string; state: "ready" | "start" | "mix" | "end" | "error"; message: string }) => void) | null = null;

  /** Carga una cuña para lanzarla después sin espera (`id` es de la acción, no de la pista). */
  cartLoad(id: string, track: Track) {
    void this.cmd({ op: "cartLoad", track: { ...track, id } });
  }

  cartPlay(id: string) {
    void this.cmd({ op: "cartPlay", id });
  }

  /** Corta las que suenen y suelta las cargadas. */
  cartStop(secs: number) {
    void this.cmd({ op: "cartStop", secs });
  }

  fadePause(secs: number) {
    void this.cmd({ op: "fadePause", secs });
  }

  async startLive(source: string, fadeIn: number): Promise<void> {
    this.liveOn = true;
    await this.cmd({ op: "liveStart", url: source, fadeIn });
  }

  stopLive(fadeOut: number) {
    this.liveOn = false;
    void this.cmd({ op: "liveStop", fadeOut });
  }

  get liveActive(): boolean {
    return this.liveOn;
  }

  // ------------------------------------------------------------ relevo (VPS)

  private unlistenRelay: (() => void) | null = null;
  onRelay: ((state: RelayState, message: string) => void) | null = null;

  /** Espera la llamada SRT del estudio y la pasa al aire cuando llega. */
  startRelay(cfg: { port: number; passphrase: string; latencyMs: number; holdSecs: number; fade: number }) {
    void this.cmd({ op: "relayStart", cfg });
  }

  /** Entradas de red disponibles como canales de la mesa. */
  setNetInputs(list: { id: string; name: string; mode: string; host: string; port: number; passphrase: string; latencyMs: number; url: string }[]) {
    void this.cmd({ op: "netInputs", list });
  }

  stopRelay() {
    void this.cmd({ op: "relayStop" });
  }

  dispose() {
    this.disposed = true;
    this.onTick = null;
    this.onIndexChange = null;
    this.onEnded = null;
    this.onDiag = null;
    this.unlisten?.();
    this.unlisten = null;
    this.unlistenLive?.();
    this.unlistenLive = null;
    this.unlistenRelay?.();
    this.unlistenRelay = null;
    this.onRelay = null;
    for (const w of this.waiters.splice(0)) w(this.state);
    void inOrder(() => invoke("engine_stop")).catch(() => undefined);
  }

  // ------------------------------------------------------------ consola y VU

  /** Envia la configuracion de la consola (canales, buses y VU). */
  applyMixer(cfg: MixerSlice) {
    void this.cmd({
      op: "mixer",
      config: {
        mixerChannels: cfg.mixerChannels ?? [],
        mixerBuses: cfg.mixerBuses ?? [],
        monitorBusId: cfg.monitorBusId ?? "",
        pflDeviceId: cfg.pflDeviceId ?? "",
        pflMaster: !!cfg.pflMaster,
        pflTouchDeviceId: cfg.pflTouchDeviceId ?? "",
      },
    });
  }

  /** Escucha PFL `id` (la del estudio, "studio", o la de un mando). */
  setPfl(id: string, keys: string[], master: boolean) {
    void invoke("engine_pfl", { id, keys, master }).catch(() => undefined);
  }

  /** Fader en vivo mientras se arrastra (sin rehacer la consola). */
  liveGain(key: string, db: number) {
    void this.cmd({ op: "liveGain", key, db });
  }

  /** Envio de medidores por tira (ventana Mixer abierta). */
  setMeters(on: boolean) {
    void this.cmd({ op: "meters", on });
  }

  getMonitorLevel(): VUStereoLevel {
    const s = this.state;
    return stereoLevel(
      s.level,
      s.db,
      s.levelL,
      s.dbL,
      s.levelR,
      s.dbR,
    );
  }

  /** Nivel de lo que va a los encoders de streaming. */
  getStreamLevel(): VUStereoLevel {
    const s = this.state;
    return stereoLevel(
      s.streamLevel ?? 0,
      s.streamDb ?? -60,
      s.streamLevelL,
      s.streamDbL,
      s.streamLevelR,
      s.streamDbR,
    );
  }

  // ------------------------------------------------------------ internals

  private setOpt(patch: Partial<NativePlayer["opts"]>) {
    this.opts = { ...this.opts, ...patch };
    if (this.optsQueued) return;
    this.optsQueued = true;
    queueMicrotask(() => {
      this.optsQueued = false;
      void this.cmd({ op: "options", ...this.opts });
    });
  }

  private async cmd(op: Record<string, unknown>): Promise<void> {
    await this.ready;
    if (this.disposed) return;
    try {
      await invoke("engine_cmd", { op });
    } catch (error) {
      this.onError(String(error));
    }
  }

  /** Espera a que el estado cumpla `ok` (o se agote el tiempo). */
  private until(ok: (s: StatePayload) => boolean, timeoutMs: number): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const timer = window.setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== check);
        finish();
      }, timeoutMs);
      const check = (s: StatePayload) => {
        if (!ok(s)) return false;
        window.clearTimeout(timer);
        finish();
        return true;
      };
      this.waiters.push(check);
    });
  }

  private receive(s: StatePayload) {
    if (this.disposed) return;
    const prevIndex = this.state.index;
    this.state = s;
    // Aún sin la lista: el número de pista no dice nada al panel.
    if (this.adopting) s = { ...s, events: s.events.filter((e) => e.type === "tick" || e.type === "diag" || e.type === "cart") };
    let indexReported = false;
    for (const e of s.events) {
      switch (e.type) {
        case "tick":
          this.onTick?.(e.pos, e.total);
          break;
        case "index":
          indexReported = true;
          this.onIndexChange?.(e.index);
          break;
        case "ended":
          this.onEnded?.();
          break;
        case "diag":
          this.onDiag?.(e.message);
          break;
        case "cart":
          this.onCart?.(e);
          break;
      }
    }
    if (!this.adopting && !indexReported && s.index !== prevIndex) this.onIndexChange?.(s.index);
    this.waiters = this.waiters.filter((w) => !w(s));
  }
}

function stereoLevel(
  level: number,
  db: number,
  levelL: number | undefined,
  dbL: number | undefined,
  levelR: number | undefined,
  dbR: number | undefined,
): VUStereoLevel {
  return {
    level,
    db,
    left: { level: levelL ?? level, db: dbL ?? db },
    right: { level: levelR ?? level, db: dbR ?? db },
  };
}

/**
 * Tarjetas del motor nativo como opciones de la consola. Las multicanal traen un
 * id `nombre#N` por cada par de canales (N=1 es el propio nombre).
 */
export function nativeDeviceOptions<K extends "audioinput" | "audiooutput">(
  names: string[],
  kind: K,
): Array<{ id: string; label: string; kind: K }> {
  const multi = new Set<string>();
  for (const n of names) {
    const m = /^(.*)#(\d+)$/.exec(n);
    if (m) multi.add(m[1]);
  }
  return names.map((n) => {
    const m = /^(.*)#(\d+)$/.exec(n);
    const base = m ? m[1] : n;
    const pair = m ? Number(m[2]) : 1;
    const label = multi.has(base) ? `${base} · canales ${pair * 2 - 1}-${pair * 2}` : n;
    return { id: n, label, kind };
  });
}
