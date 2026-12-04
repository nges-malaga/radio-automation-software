// Maximizador del motor web: el mismo algoritmo que el del motor nativo
// (src-tauri/src/engine/dsp.rs, Maximizer). Sube la señal tanto como baja el
// umbral y limita con anticipación para no pasar nunca del techo.
//
// Parámetros por processorOptions: thresholdDb, ceilingDb, releaseMs,
// autoRelease. Cada ~100 ms manda por el puerto {gr, in, out} (dB / pico).

const L = 64;

// Multibanda (como el L3): mismos cortes, perfiles y limitadores por banda
// que el motor nativo (MultiBand en dsp.rs).
const CROSS = [120, 500, 2000, 7000];
const PROFILES = {
  transparente: { gain: [0, 0, 0, 0, 0], offset: [4, 4, 4, 4, 4], ratio: 2.5 },
  radio: { gain: [1, 0, 0, 1, 1], offset: [0, 0, 0, 0, 0], ratio: 4 },
  urbano: { gain: [2.5, 0.5, 0, 1, 1.5], offset: [-2, -1, -1, -1, -1], ratio: 5 },
  hablado: { gain: [-2, 0, 1, 2, 0], offset: [0, -1, -2, -2, 0], ratio: 4 },
};

function biquad(kind, f0, q) {
  const w = (2 * Math.PI * f0) / sampleRate;
  const sn = Math.sin(w);
  const cs = Math.cos(w);
  const alpha = sn / (2 * q);
  const a0 = 1 + alpha;
  let b;
  if (kind === "lp") b = [(1 - cs) / 2 / a0, (1 - cs) / a0, (1 - cs) / 2 / a0];
  else if (kind === "hp") b = [(1 + cs) / 2 / a0, -(1 + cs) / a0, (1 + cs) / 2 / a0];
  else b = [(1 - alpha) / a0, (-2 * cs) / a0, (1 + alpha) / a0];
  return { b, a: [(-2 * cs) / a0, (1 - alpha) / a0], z: [new Float64Array(2), new Float64Array(2)] };
}

function tick(f, ch, x) {
  const z = f.z[ch];
  const y = f.b[0] * x + z[0];
  z[0] = f.b[1] * x - f.a[0] * y + z[1];
  z[1] = f.b[2] * x - f.a[1] * y;
  return y;
}

class MultiBand {
  constructor(o, ceilingDb) {
    const p = PROFILES[o.profile] || PROFILES.radio;
    const q = Math.SQRT1_2;
    this.lp = CROSS.map((f) => [biquad("lp", f, q), biquad("lp", f, q)]);
    this.hp = CROSS.map((f) => [biquad("hp", f, q), biquad("hp", f, q)]);
    this.ap = [0, 1, 2].map((i) => CROSS.slice(i + 1).map((f) => biquad("ap", f, q)));
    const att = [15, 8, 4, 2, 1];
    const rel = [400, 250, 150, 100, 80];
    const scale = o.autoRelease !== false ? 1 : Math.max(0.2, Math.min(5, Number(o.releaseMs ?? 100) / 100));
    const coef = (ms) => Math.exp(-1 / (Math.max(0.05, ms) * 0.001 * sampleRate));
    this.comp = [0, 1, 2, 3, 4].map((i) => ({
      thr: ceilingDb - 8 + p.offset[i],
      slope: 1 - 1 / p.ratio,
      att: coef(att[i]),
      rel: coef(rel[i] * scale),
      gain: Math.pow(10, p.gain[i] / 20),
      gr: 0,
      grMax: 0,
    }));
    this.bands = [0, 1, 2, 3, 4].map(() => [0, 0]);
  }

  tick(x0, x1) {
    const bands = this.bands;
    let r0 = x0;
    let r1 = x1;
    for (let i = 0; i < 4; i++) {
      const [la, lb] = this.lp[i];
      const [ha, hb] = this.hp[i];
      bands[i][0] = tick(lb, 0, tick(la, 0, r0));
      bands[i][1] = tick(lb, 1, tick(la, 1, r1));
      r0 = tick(hb, 0, tick(ha, 0, r0));
      r1 = tick(hb, 1, tick(ha, 1, r1));
    }
    bands[4][0] = r0;
    bands[4][1] = r1;
    for (let i = 0; i < 3; i++) {
      for (const ap of this.ap[i]) {
        bands[i][0] = tick(ap, 0, bands[i][0]);
        bands[i][1] = tick(ap, 1, bands[i][1]);
      }
    }
    let y0 = 0;
    let y1 = 0;
    for (let i = 0; i < 5; i++) {
      const c = this.comp[i];
      const l = bands[i][0] * c.gain;
      const r = bands[i][1] * c.gain;
      const pk = Math.max(Math.abs(l), Math.abs(r), 1e-9);
      const over = 20 * Math.log10(pk) - c.thr;
      let want = 0;
      if (over >= 3) want = -c.slope * over;
      else if (over > -3) {
        const k = over + 3;
        want = (-c.slope * k * k) / 12;
      }
      const co = want < c.gr ? c.att : c.rel;
      c.gr = want + co * (c.gr - want);
      if (c.gr < c.grMax) c.grMax = c.gr;
      const g = Math.pow(10, c.gr / 20);
      y0 += l * g;
      y1 += r * g;
    }
    return [y0, y1];
  }

  takeGr() {
    return this.comp.map((c) => {
      const v = c.grMax;
      c.grMax = 0;
      return v;
    });
  }
}

class MaximizerProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    const thr = Math.max(-30, Math.min(0, Number(o.thresholdDb ?? -6)));
    const ceil = Math.max(-12, Math.min(0, Number(o.ceilingDb ?? -1)));
    this.pre = Math.pow(10, -thr / 20);
    this.ceil = Math.pow(10, ceil / 20);
    this.releaseMs = Math.max(1, Math.min(2000, Number(o.releaseMs ?? 100)));
    this.auto = o.autoRelease !== false;
    this.multi = o.mode === "multi" ? new MultiBand(o, ceil) : null;
    this.delay = new Float32Array(L * 2);
    this.need = new Float32Array(L).fill(1);
    this.mins = new Float32Array(L).fill(1);
    this.minsSum = L;
    this.pos = 0;
    this.gain = 1;
    this.avgGr = 0;
    this.avgK = 1 - Math.exp(-1 / (0.5 * sampleRate));
    this.peakIn = 0;
    this.peakOut = 0;
    this.grMax = 0;
    this.untilReport = 0;
    this.alive = true;
    // La consola se rehace: este nodo deja de procesar.
    this.port.onmessage = (e) => {
      if (e.data === "stop") this.alive = false;
    };
  }

  process(inputs, outputs) {
    if (!this.alive) return false;
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const inL = input && input[0];
    const inR = input && (input[1] || input[0]);
    const outL = output[0];
    const outR = output[1] || output[0];
    const n = outL.length;
    for (let k = 0; k < n; k++) {
      const a = inL ? inL[k] : 0;
      const b = inR ? inR[k] : 0;
      this.peakIn = Math.max(this.peakIn, Math.abs(a), Math.abs(b));
      let x0 = a * this.pre;
      let x1 = b * this.pre;
      if (this.multi) [x0, x1] = this.multi.tick(x0, x1);
      const peak = Math.max(Math.abs(x0), Math.abs(x1));
      const need = peak > this.ceil ? this.ceil / peak : 1;
      const i = this.pos;
      this.need[i] = need;
      let m = 1;
      for (let j = 0; j < L; j++) if (this.need[j] < m) m = this.need[j];
      this.minsSum += m - this.mins[i];
      this.mins[i] = m;
      const target = this.minsSum / L;
      if (target < this.gain) {
        this.gain = target;
      } else {
        const rel = this.auto ? 30 + 570 * Math.max(0, Math.min(1, this.avgGr / 6)) : this.releaseMs;
        const c = 1 - Math.exp(-1 / (rel * 0.001 * sampleRate));
        this.gain += (target - this.gain) * c;
      }
      const rd = (i + 1) % L;
      let y0 = this.delay[rd * 2] * this.gain;
      let y1 = this.delay[rd * 2 + 1] * this.gain;
      this.delay[i * 2] = x0;
      this.delay[i * 2 + 1] = x1;
      this.pos = rd;
      y0 = Math.max(-this.ceil, Math.min(this.ceil, y0));
      y1 = Math.max(-this.ceil, Math.min(this.ceil, y1));
      outL[k] = y0;
      if (outR !== outL) outR[k] = y1;
      const grDb = 20 * Math.log10(Math.max(this.gain, 1e-6));
      this.avgGr += (-grDb - this.avgGr) * this.avgK;
      if (grDb < this.grMax) this.grMax = grDb;
      this.peakOut = Math.max(this.peakOut, Math.abs(y0), Math.abs(y1));
    }
    this.untilReport -= n;
    if (this.untilReport <= 0) {
      this.untilReport = Math.round(sampleRate / 10);
      this.port.postMessage({ gr: this.grMax, in: this.peakIn, out: this.peakOut, bands: this.multi ? this.multi.takeGr() : null });
      this.grMax = 0;
      this.peakIn = 0;
      this.peakOut = 0;
    }
    return true;
  }
}

registerProcessor("omnicaster-maximizer", MaximizerProcessor);
