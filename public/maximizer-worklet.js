// Maximizador del motor web: el mismo algoritmo que el del motor nativo
// (src-tauri/src/engine/dsp.rs, Maximizer). Sube la señal tanto como baja el
// umbral y limita con anticipación para no pasar nunca del techo.
//
// Parámetros por processorOptions: thresholdDb, ceilingDb, releaseMs,
// autoRelease. Cada ~100 ms manda por el puerto {gr, in, out} (dB / pico).

const L = 64;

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
      const x0 = a * this.pre;
      const x1 = b * this.pre;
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
      this.port.postMessage({ gr: this.grMax, in: this.peakIn, out: this.peakOut });
      this.grMax = 0;
      this.peakIn = 0;
      this.peakOut = 0;
    }
    return true;
  }
}

registerProcessor("omnicaster-maximizer", MaximizerProcessor);
