/**
 * Nivelador automatico de ganancia para un canal o un bus de la consola.
 *
 * Mide la sonoridad de los ultimos segundos de la senal que entra (con un
 * filtro tipo K simplificado) y mueve despacio una ganancia hacia el objetivo,
 * dentro de un rango maximo. Detras va un limitador de pico para no saturar.
 * Es "feed-forward": mide a la entrada, asi no puede oscilar.
 *
 * Por debajo de un umbral de silencio la ganancia se congela, para no subir
 * el ruido de fondo cuando nadie habla.
 */

export interface LevelerConfig {
  enabled: boolean;
  /** Sonoridad objetivo en LUFS */
  targetLufs: number;
  /** Maximo de subida en dB (y de bajada si no hay maxCutDb) */
  maxGainDb: number;
  maxCutDb?: number;
  /** Umbral del detector (LUFS corto plazo): por debajo no mide ni corrige */
  detectorDb: number;
  speed: "slow" | "fast";
  idle: "hold" | "return";
}

export const DEFAULT_LEVELER: LevelerConfig = { enabled: false, targetLufs: -16, maxGainDb: 9, detectorDb: -40, speed: "slow", idle: "hold" };

const STEP_MS = 50;
/** Ventana corta del detector */
const ST_S = 0.4;

export function levelerOf(x: { leveler?: Partial<LevelerConfig> } | undefined): LevelerConfig {
  const l = x?.leveler;
  return {
    enabled: !!l?.enabled,
    targetLufs: Number.isFinite(l?.targetLufs) ? (l!.targetLufs as number) : DEFAULT_LEVELER.targetLufs,
    maxGainDb: Number.isFinite(l?.maxGainDb) ? (l!.maxGainDb as number) : DEFAULT_LEVELER.maxGainDb,
    maxCutDb: Number.isFinite(l?.maxCutDb) ? (l!.maxCutDb as number) : undefined,
    detectorDb: Number.isFinite(l?.detectorDb) ? (l!.detectorDb as number) : DEFAULT_LEVELER.detectorDb,
    speed: l?.speed === "fast" ? "fast" : "slow",
    idle: l?.idle === "return" ? "return" : "hold",
  };
}

export class Leveler {
  /** Conectar aqui la senal */
  readonly input: GainNode;
  /** Salida con el limitador; conectar de aqui al siguiente nodo */
  readonly output: DynamicsCompressorNode;

  private readonly rider: GainNode;
  private readonly nodes: AudioNode[] = [];
  private readonly analyser: AnalyserNode;
  private readonly data: Float32Array<ArrayBuffer>;
  private cfg: LevelerConfig;
  private ms = 0;
  private st = 0;
  private active = false;
  private primed = false;
  private gainDb = 0;
  private timer: number | null = null;

  constructor(
    private readonly ctx: AudioContext,
    cfg: LevelerConfig,
  ) {
    this.cfg = cfg;
    this.input = ctx.createGain();
    this.rider = ctx.createGain();
    this.output = ctx.createDynamicsCompressor();
    // Limitador: umbral cerca de 0 dBFS, razon alta, ataque muy corto.
    this.output.threshold.value = -1;
    this.output.knee.value = 0;
    this.output.ratio.value = 20;
    this.output.attack.value = 0.002;
    this.output.release.value = 0.12;
    this.input.connect(this.rider);
    this.rider.connect(this.output);

    // Medida: paso alto + realce de agudos (aproximacion del filtro K).
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 38;
    hp.Q.value = 0.5;
    const shelf = ctx.createBiquadFilter();
    shelf.type = "highshelf";
    shelf.frequency.value = 1500;
    shelf.gain.value = 4;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.data = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
    const sink = ctx.createGain();
    sink.gain.value = 0;
    this.input.connect(hp);
    hp.connect(shelf);
    shelf.connect(this.analyser);
    this.analyser.connect(sink);
    sink.connect(ctx.destination);
    this.nodes.push(this.rider, hp, shelf, this.analyser, sink);

    this.timer = window.setInterval(() => this.step(), STEP_MS);
  }

  update(cfg: LevelerConfig) {
    this.cfg = cfg;
  }

  /** Ganancia que esta aplicando ahora mismo, en dB (para mostrarla). */
  get currentGainDb(): number {
    return this.gainDb;
  }

  dispose() {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.input.disconnect();
    this.output.disconnect();
    for (const node of this.nodes) node.disconnect();
  }

  private step() {
    this.analyser.getFloatTimeDomainData(this.data);
    let sum = 0;
    for (const sample of this.data) sum += sample * sample;
    const inst = sum / this.data.length;
    const dt = STEP_MS / 1000;
    const lufs = (ms: number) => -0.691 + 10 * Math.log10(Math.max(ms, 1e-12));
    this.st += (1 - Math.exp(-dt / ST_S)) * (inst - this.st);
    const thr = this.cfg.detectorDb;
    this.active = lufs(this.st) >= (this.active ? thr - 3 : thr);
    const fast = this.cfg.speed === "fast";
    if (!this.active) {
      // por debajo del detector: no se sube el ruido de sala
      if (this.cfg.idle !== "return") return;
      this.gainDb += Math.max(-1.5 * dt, Math.min(1.5 * dt, -this.gainDb));
    } else {
      if (!this.primed) {
        this.ms = this.st;
        this.primed = true;
      } else {
        this.ms += (1 - Math.exp(-dt / (fast ? 1 : 3))) * (inst - this.ms);
      }
      const up = Math.max(0, this.cfg.maxGainDb);
      const cut = Math.max(0, this.cfg.maxCutDb ?? up);
      const wanted = Math.max(-cut, Math.min(up, this.cfg.targetLufs - lufs(this.ms)));
      const delta = wanted - this.gainDb;
      this.gainDb += delta > 0 ? Math.min(delta, (fast ? 6 : 2) * dt) : Math.max(delta, -(fast ? 15 : 6) * dt);
    }
    this.rider.gain.setTargetAtTime(10 ** (this.gainDb / 20), this.ctx.currentTime, 0.05);
  }
}
