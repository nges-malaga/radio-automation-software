// Procesador de voz del motor web: el mismo que el del motor nativo
// (src-tauri/src/engine/dsp.rs, Voice). Filtro de graves, campanas de cuerpo,
// barro y presencia y de-esser de banda partida (Linkwitz-Riley a 6 kHz).
// Cada ~100 ms manda {ds} (reducción del de-esser, dB).

const Q = [0.9, 1.2, 0.8];
const DEESS_HZ = 6000;

function biquad(kind, f0, q, gainDb) {
  const w = (2 * Math.PI * f0) / sampleRate;
  const sn = Math.sin(w);
  const cs = Math.cos(w);
  const alpha = sn / (2 * q);
  let b;
  let a;
  if (kind === "peak") {
    const A = Math.pow(10, gainDb / 40);
    const a0 = 1 + alpha / A;
    b = [(1 + alpha * A) / a0, (-2 * cs) / a0, (1 - alpha * A) / a0];
    a = [(-2 * cs) / a0, (1 - alpha / A) / a0];
  } else {
    const a0 = 1 + alpha;
    b = kind === "lp" ? [(1 - cs) / 2 / a0, (1 - cs) / a0, (1 - cs) / 2 / a0] : [(1 + cs) / 2 / a0, -(1 + cs) / a0, (1 + cs) / 2 / a0];
    a = [(-2 * cs) / a0, (1 - alpha) / a0];
  }
  return { b, a, z: [new Float64Array(2), new Float64Array(2)] };
}

function tick(f, ch, x) {
  const z = f.z[ch];
  const y = f.b[0] * x + z[0];
  z[0] = f.b[1] * x - f.a[0] * y + z[1];
  z[1] = f.b[2] * x - f.a[1] * y;
  return y;
}

class VoiceProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    const q = Math.SQRT1_2;
    const hpf = Number(o.hpfHz ?? 90);
    this.hpf = hpf >= 20 ? [biquad("hp", Math.min(300, hpf), q), biquad("hp", Math.min(300, hpf), q)] : null;
    this.eq = [];
    const bands = [
      [o.bodyDb ?? 0, o.bodyHz ?? 180, Q[0]],
      [o.mudDb ?? -2, o.mudHz ?? 400, Q[1]],
      [o.presenceDb ?? 3, o.presenceHz ?? 4000, Q[2]],
    ];
    for (const [db, hz, qq] of bands) {
      const g = Math.max(-12, Math.min(12, Number(db)));
      if (Math.abs(g) >= 0.05) this.eq.push(biquad("peak", Math.max(40, Math.min(16000, Number(hz))), qq, g));
    }
    const amount = Math.max(0, Math.min(10, Number(o.deess ?? 4)));
    this.dsOn = amount > 0;
    this.lo = [biquad("lp", DEESS_HZ, q), biquad("lp", DEESS_HZ, q)];
    this.hi = [biquad("hp", DEESS_HZ, q), biquad("hp", DEESS_HZ, q)];
    this.thr = -12 - 2.5 * amount;
    const coef = (ms) => Math.exp(-1 / (ms * 0.001 * sampleRate));
    this.att = coef(1);
    this.rel = coef(60);
    this.env = 0;
    this.gr = 0;
    this.grMax = 0;
    this.untilReport = 0;
    this.alive = true;
    this.port.onmessage = (e) => {
      if (e.data === "stop") this.alive = false;
    };
  }

  chain(ch, x) {
    if (this.hpf) x = tick(this.hpf[1], ch, tick(this.hpf[0], ch, x));
    for (const e of this.eq) x = tick(e, ch, x);
    return x;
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
      const l = this.chain(0, inL ? inL[k] : 0);
      const r = this.chain(1, inR ? inR[k] : 0);
      if (!this.dsOn) {
        outL[k] = l;
        if (outR !== outL) outR[k] = r;
        continue;
      }
      const ll = tick(this.lo[1], 0, tick(this.lo[0], 0, l));
      const hl = tick(this.hi[1], 0, tick(this.hi[0], 0, l));
      const lr = tick(this.lo[1], 1, tick(this.lo[0], 1, r));
      const hr = tick(this.hi[1], 1, tick(this.hi[0], 1, r));
      const pk = Math.max(Math.abs(hl), Math.abs(hr));
      const co = pk > this.env ? this.att : this.rel;
      this.env = pk + co * (this.env - pk);
      const lvl = 20 * Math.log10(Math.max(this.env, 1e-9));
      const want = Math.max(-12, Math.min(0, -(lvl - this.thr) * 0.75));
      const c2 = want < this.gr ? this.att : this.rel;
      this.gr = want + c2 * (this.gr - want);
      if (this.gr < this.grMax) this.grMax = this.gr;
      const g = Math.pow(10, this.gr / 20);
      outL[k] = ll + g * hl;
      if (outR !== outL) outR[k] = lr + g * hr;
    }
    this.untilReport -= n;
    if (this.untilReport <= 0) {
      this.untilReport = Math.round(sampleRate / 10);
      this.port.postMessage({ ds: this.grMax });
      this.grMax = 0;
    }
    return true;
  }
}

registerProcessor("omnicaster-voice", VoiceProcessor);
